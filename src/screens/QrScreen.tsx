import React, { useEffect, useRef, useState } from 'react';
import {
  View, Text, StyleSheet, SafeAreaView, TouchableOpacity,
  ActivityIndicator, Animated, PermissionsAndroid, Platform, Alert,
} from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';
import { RootStackParamList, AppState } from '../types';
import { FileServer, FsFile } from '../../modules/file-server';
import { saveTemplate, getSetting } from '../database';
import { T, shadow, common } from '../theme';
import StepBar from '../components/StepBar';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'QrUpload'>;
  route: RouteProp<RootStackParamList, 'QrUpload'>;
  appState: AppState;
  updateAppState: (updates: Partial<AppState>) => void;
};

const NAVY = '#1a2a6c';
const GOLD = '#f0b429';
const MUTED = '#6b7a99';
const PORT = 3000;

/** 8-char alphanumeric token — new every session */
function makeToken() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 8 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
}

type Phase = 'starting' | 'ready' | 'uploading' | 'done' | 'error';

export default function QrScreen({ navigation, route, appState, updateAppState }: Props) {
  const templateMode  = route?.params?.templateMode  ?? false;
  const photo2x2Mode  = route?.params?.photo2x2Mode  ?? false;
  const [phase, setPhase]       = useState<Phase>('starting');
  const [ssid, setSsid]         = useState('');
  const [password, setPassword] = useState('');
  const [ip, setIp]             = useState('');
  const [token, setToken]       = useState(makeToken);
  const [errorMsg, setErrorMsg] = useState('');
  const [uploadName, setUploadName] = useState('');
  const [uploadPct, setUploadPct]   = useState(0);

  const waveAnim = useRef(new Animated.Value(0)).current;
  const warnPulse = useRef(new Animated.Value(0)).current;
  const subsRef  = useRef<any[]>([]);

  // Indeterminate wave animation while waiting
  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(waveAnim, { toValue: 1, duration: 1600, useNativeDriver: false })
    );
    loop.start();
    return () => loop.stop();
  }, []);

  // Pulsing "turn off mobile data" reminder — phones with cellular data ON
  // often route the upload page's HTTP request over data instead of the
  // kiosk's own (no-internet) local hotspot, so it just times out even
  // though the phone shows connected to the right WiFi. This needs to be
  // impossible to miss, hence the animation rather than static text.
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(warnPulse, { toValue: 1, duration: 700, useNativeDriver: true }),
        Animated.timing(warnPulse, { toValue: 0, duration: 700, useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, []);

  useEffect(() => {
    startSession(token);
    return () => stopSession();
  }, []);

  const startSession = async (currentToken: string) => {
    setPhase('starting');
    try {
      // 1. Request hotspot permission (NEARBY_WIFI_DEVICES on Android 13+, FINE_LOCATION on 8-12)
      if (Platform.OS === 'android') {
        const sdkVersion = typeof Platform.Version === 'number'
          ? Platform.Version
          : parseInt(Platform.Version, 10);
        const permission = sdkVersion >= 33
          ? PermissionsAndroid.PERMISSIONS.NEARBY_WIFI_DEVICES
          : PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION;
        const result = await PermissionsAndroid.request(permission, {
          title: 'Nearby Devices Permission',
          message: 'EPrint needs this permission to create a local hotspot for file sharing.',
          buttonPositive: 'Allow',
          buttonNegative: 'Deny',
        });
        if (result !== PermissionsAndroid.RESULTS.GRANTED) {
          throw new Error('Permission denied. Please allow Nearby Devices in app Settings.');
        }
      }

      // 2. Start local-only hotspot (system generates random SSID + password)
      const info = await FileServer.startHotspot();
      setSsid(info.ssid);
      setPassword(info.password);
      setIp((info.ip && info.ip !== '0.0.0.0') ? info.ip : '192.168.49.1');

      // 3. Start HTTP server with session token
      await FileServer.start(PORT, currentToken);

      // 4. Listen for uploads
      subsRef.current.push(
        FileServer.onFileReceived(async (file: FsFile) => {
          setPhase('done');
          // Tear down the hotspot the instant the file is in — don't wait for
          // the screen to unmount (Back press or delayed auto-navigate below).
          // This gives WiFi the earliest possible head start to reconnect so
          // the ESP32 cash acceptor is reachable again by the time the user
          // reaches Payment.
          FileServer.stop().catch(() => {});
          FileServer.stopHotspot().catch(() => {});

          if (photo2x2Mode) {
            try {
              const ext = file.name.split('.').pop()?.toLowerCase();
              const mime = ext === 'png' ? 'image/png' : 'image/jpeg';
              updateAppState({ photo2x2Upload: { uri: file.uri, mimeType: mime } });
              setTimeout(() => navigation.navigate('Photo2x2'), 800);
            } catch (_) {
              Alert.alert('Error', 'Could not read uploaded photo.');
            }
          } else if (templateMode) {
            try {
              await saveTemplate(file.name, file.uri, file.size, file.type);
              const hoursStr = await getSetting('template_expiry_hours', '2');
              setTimeout(() => {
                Alert.alert(
                  'Template Saved',
                  `"${file.name}" has been saved as a template. It will be available for ${hoursStr} hours.`,
                  [{ text: 'OK', onPress: () => navigation.navigate('Templates') }],
                );
              }, 800);
            } catch (_) {
              Alert.alert('Error', 'Could not save template.');
            }
          } else {
            updateAppState({
              selectedFiles: [{ name: file.name, uri: file.uri, size: file.size, type: file.type }],
            });
            // Short delay so user sees "File received!" then navigate
            setTimeout(() => {
              navigation.navigate('PrintOptions');
            }, 1200);
          }
        })
      );

      subsRef.current.push(
        FileServer.onProgress(e => {
          setPhase('uploading');
          setUploadName(e.name);
          setUploadPct(e.total > 0 ? Math.round((e.received / e.total) * 100) : 0);
        })
      );

      subsRef.current.push(
        FileServer.onError(e => {
          setErrorMsg(e.message);
          setPhase('error');
        })
      );

      setPhase('ready');
    } catch (e: any) {
      setErrorMsg(e?.message ?? 'Failed to start hotspot');
      setPhase('error');
    }
  };

  const stopSession = async () => {
    subsRef.current.forEach(s => s?.remove?.());
    subsRef.current = [];
    await FileServer.stop().catch(() => {});
    await FileServer.stopHotspot().catch(() => {});
  };

  const handleStop = async () => {
    await stopSession();
    navigation.goBack();
  };

  // Fully fresh hotspot + token, in case the phone can't join the shown
  // network or the upload page stops responding.
  const handleRegenerate = async () => {
    await stopSession();
    const newToken = makeToken();
    setToken(newToken);
    await startSession(newToken);
  };

  const wifiQr  = `WIFI:T:WPA;S:${ssid};P:${password};;`;
  const uploadQr = `http://${ip}:${PORT}/?t=${token}`;

  // ── Starting / Error states ───────────────────────────────────────────────
  if (phase === 'starting') {
    return (
      <SafeAreaView style={styles.screen}>
        <View style={styles.center}>
          <ActivityIndicator size="large" color={NAVY} />
          <Text style={styles.startingText}>Generating QR…</Text>
        </View>
        <StepBar active={1} />
      </SafeAreaView>
    );
  }

  if (phase === 'error') {
    return (
      <SafeAreaView style={styles.screen}>
        <TouchableOpacity style={common.backBtn} onPress={() => navigation.goBack()}>
          <Text style={common.backBtnText}>← Back</Text>
        </TouchableOpacity>
        <View style={styles.center}>
          <Text style={styles.errorIcon}>⚠️</Text>
          <Text style={styles.errorTitle}>Hotspot Error</Text>
          <Text style={styles.errorMsg}>{errorMsg}</Text>
          <TouchableOpacity style={styles.retryBtn} onPress={() => startSession(token)}>
            <Text style={styles.retryText}>Try Again</Text>
          </TouchableOpacity>
        </View>
        <StepBar active={1} />
      </SafeAreaView>
    );
  }

  // ── Main QR screen ────────────────────────────────────────────────────────
  return (
    <SafeAreaView style={styles.screen}>
      <TouchableOpacity style={common.backBtn} onPress={handleStop}>
        <Text style={common.backBtnText}>← Back</Text>
      </TouchableOpacity>

      <View style={styles.main}>
        <Text style={styles.title}>Upload via QR Code</Text>
        <Text style={styles.subtitle}>Follow the two steps below to send your file wirelessly</Text>

        {/* ── Mobile data reminder ─────────────────────────────────────
            This kiosk's hotspot has no internet — a phone with mobile
            data still on will route the upload request over data instead
            of the WiFi it just joined, so it looks "connected" but the
            upload page never loads. */}
        <Animated.View
          style={[
            styles.dataWarnBanner,
            {
              transform: [{ scale: warnPulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.035] }) }],
              shadowOpacity: warnPulse.interpolate({ inputRange: [0, 1], outputRange: [0.15, 0.4] }),
            },
          ]}
        >
          <Text style={styles.dataWarnIcon}>📵</Text>
          <View style={{ flex: 1 }}>
            <Text style={styles.dataWarnTitle}>Turn OFF Mobile Data on your phone!</Text>
            <Text style={styles.dataWarnSub}>Keep only WiFi on — Mobile Data will block the upload from working.</Text>
          </View>
        </Animated.View>

        {/* ── Two QR panels ─────────────────────────────────────────── */}
        <View style={styles.mainCard}>

          {/* Step 1 — WiFi */}
          <View style={styles.panel}>
            <View style={styles.stepBadge}>
              <View style={styles.stepNum}><Text style={styles.stepNumText}>1</Text></View>
              <Text style={styles.stepLbl}>Connect to WiFi</Text>
              <View style={styles.activePill}>
                <View style={styles.activeDot} />
                <Text style={styles.activePillText}>ACTIVE</Text>
              </View>
            </View>

            <View style={styles.qrWrap}>
              {ssid ? (
                <QRCode value={wifiQr} size={148} color={NAVY} backgroundColor="#fff" />
              ) : (
                <ActivityIndicator color={NAVY} />
              )}
            </View>

            <View style={styles.infoBox}>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>NETWORK</Text>
                <Text style={styles.infoValue} numberOfLines={1}>{ssid || '…'}</Text>
              </View>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>PASSWORD</Text>
                <Text style={styles.infoValue}>{password || '…'}</Text>
              </View>
            </View>

            <Text style={styles.hint}>Scan with phone camera{'\n'}to join the kiosk WiFi</Text>
          </View>

          {/* Divider with arrow */}
          <View style={styles.divider}>
            <View style={styles.dividerLine} />
            <View style={styles.arrowCircle}>
              <Text style={styles.arrowText}>›</Text>
            </View>
            <View style={styles.dividerLine} />
          </View>

          {/* Step 2 — Upload URL */}
          <View style={styles.panel}>
            <View style={styles.stepBadge}>
              <View style={[styles.stepNum, styles.stepNumGold]}><Text style={[styles.stepNumText, { color: NAVY }]}>2</Text></View>
              <Text style={styles.stepLbl}>Open Upload Page</Text>
            </View>

            <View style={styles.qrWrap}>
              <QRCode value={uploadQr} size={148} color={NAVY} backgroundColor="#fff" />
            </View>

            <View style={styles.infoBox}>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>UPLOAD URL</Text>
                <Text style={styles.infoValue} numberOfLines={1}>{`${ip}:${PORT}`}</Text>
              </View>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>SUPPORTED</Text>
                <Text style={[styles.infoValue, { fontSize: 12 }]}>PDF · JPG · PNG · DOCX</Text>
              </View>
            </View>

            <Text style={styles.hint}>After joining WiFi,{'\n'}scan this to open upload page</Text>
          </View>
        </View>

        {/* ── Status bar ─────────────────────────────────────────────── */}
        <View style={styles.waitCard}>
          <View style={styles.waitLeft}>
            {phase === 'done' ? (
              <Text style={styles.doneIcon}>✅</Text>
            ) : (
              <View style={styles.waveRow}>
                {[0, 100, 200, 300, 400].map((delay, i) => (
                  <Animated.View
                    key={i}
                    style={[styles.waveBar, {
                      height: waveAnim.interpolate({
                        inputRange: [0, 0.5, 1],
                        outputRange: i % 2 === 0 ? [6, 22, 6] : [14, 6, 14],
                      }),
                    }]}
                  />
                ))}
              </View>
            )}
            <View>
              <Text style={styles.waitText}>
                {phase === 'uploading' ? `Receiving: ${uploadName} (${uploadPct}%)` :
                 phase === 'done'      ? 'File received! Opening print options…' :
                                         'Waiting for file upload…'}
              </Text>
              {phase === 'ready' && (
                <Text style={styles.waitSub}>Keep this screen open while uploading from your phone</Text>
              )}
              {phase === 'uploading' && (
                <View style={styles.progBar}>
                  <View style={[styles.progFill, { width: `${uploadPct}%` }]} />
                </View>
              )}
            </View>
          </View>
          {phase !== 'done' && (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <TouchableOpacity style={styles.regenBtn} onPress={handleRegenerate}>
                <Text style={styles.regenText}>↻ Generate QR Again</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.stopBtn} onPress={handleStop}>
                <Text style={styles.stopText}>✕ Stop</Text>
              </TouchableOpacity>
            </View>
          )}
        </View>
      </View>

      <StepBar active={1} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: T.bg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16, padding: 32 },
  main: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 48,
    paddingTop: 52,
    paddingBottom: 4,
    gap: 14,
  },

  title:    { fontSize: 24, fontWeight: '800', color: NAVY },
  subtitle: { fontSize: 13, color: MUTED },

  dataWarnBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    width: '100%',
    backgroundColor: '#fef2f2',
    borderWidth: 2,
    borderColor: '#ef4444',
    borderRadius: 16,
    paddingVertical: 12,
    paddingHorizontal: 18,
    shadowColor: '#ef4444',
    shadowOffset: { width: 0, height: 0 },
    shadowRadius: 10,
    elevation: 4,
  },
  dataWarnIcon:  { fontSize: 32 },
  dataWarnTitle: { fontSize: 16, fontWeight: '900', color: '#b91c1c' },
  dataWarnSub:   { fontSize: 12, fontWeight: '600', color: '#991b1b', marginTop: 2 },

  // ── Main card ──
  mainCard: {
    flexDirection: 'row',
    backgroundColor: '#fff',
    borderRadius: 28,
    padding: 28,
    width: '100%',
    alignItems: 'center',
    ...shadow,
  },
  panel: { flex: 1, alignItems: 'center', gap: 12 },

  stepBadge: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  stepNum:   { width: 26, height: 26, borderRadius: 13, backgroundColor: NAVY, alignItems: 'center', justifyContent: 'center' },
  stepNumGold: { backgroundColor: GOLD },
  stepNumText: { color: '#fff', fontSize: 12, fontWeight: '800' },
  stepLbl:   { fontSize: 14, fontWeight: '800', color: NAVY },

  activePill:     { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: 'rgba(34,197,94,0.1)', borderWidth: 1, borderColor: 'rgba(34,197,94,0.25)', borderRadius: 20, paddingHorizontal: 10, paddingVertical: 3 },
  activeDot:      { width: 6, height: 6, borderRadius: 3, backgroundColor: '#22c55e' },
  activePillText: { fontSize: 9, fontWeight: '700', color: '#166534' },

  qrWrap: { backgroundColor: '#fff', borderRadius: 14, padding: 12, elevation: 3, shadowColor: NAVY, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.1, shadowRadius: 8, borderWidth: 1, borderColor: 'rgba(26,42,108,0.08)' },

  infoBox: { width: '100%', backgroundColor: 'rgba(26,42,108,0.04)', borderRadius: 12, borderWidth: 1, borderColor: 'rgba(26,42,108,0.1)', padding: 12, gap: 6 },
  infoRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  infoLabel: { fontSize: 9, fontWeight: '700', color: MUTED, textTransform: 'uppercase', letterSpacing: 1 },
  infoValue: { fontSize: 13, fontWeight: '800', color: NAVY, flexShrink: 1, marginLeft: 8, textAlign: 'right' },

  hint: { fontSize: 11, color: MUTED, textAlign: 'center', lineHeight: 17 },

  divider:     { width: 32, alignItems: 'center', gap: 8, marginHorizontal: 8 },
  dividerLine: { flex: 1, width: 1, backgroundColor: 'rgba(26,42,108,0.12)', minHeight: 40 },
  arrowCircle: { width: 30, height: 30, borderRadius: 15, backgroundColor: NAVY, alignItems: 'center', justifyContent: 'center' },
  arrowText:   { color: '#fff', fontSize: 16, fontWeight: '800', marginLeft: 2 },

  // ── Wait bar ──
  waitCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#fff',
    borderRadius: 18,
    paddingVertical: 14,
    paddingHorizontal: 24,
    width: '100%',
    ...shadow,
  },
  waitLeft: { flexDirection: 'row', alignItems: 'center', gap: 14, flex: 1 },
  waveRow:  { flexDirection: 'row', alignItems: 'center', gap: 3, height: 28 },
  waveBar:  { width: 4, borderRadius: 2, backgroundColor: NAVY },
  doneIcon: { fontSize: 26 },
  waitText: { fontSize: 14, fontWeight: '700', color: NAVY },
  waitSub:  { fontSize: 11, color: MUTED, marginTop: 2 },

  progBar:  { height: 6, backgroundColor: 'rgba(26,42,108,0.1)', borderRadius: 3, overflow: 'hidden', marginTop: 6, width: 200 },
  progFill: { height: '100%', backgroundColor: NAVY, borderRadius: 3 },

  stopBtn:  { paddingVertical: 8, paddingHorizontal: 18, borderRadius: 10, borderWidth: 1.5, borderColor: 'rgba(239,68,68,0.3)', backgroundColor: 'rgba(239,68,68,0.06)' },
  stopText: { fontSize: 12, fontWeight: '700', color: '#b91c1c' },
  regenBtn:  { paddingVertical: 8, paddingHorizontal: 18, borderRadius: 10, borderWidth: 1.5, borderColor: 'rgba(26,42,108,0.2)', backgroundColor: 'rgba(26,42,108,0.05)' },
  regenText: { fontSize: 12, fontWeight: '700', color: NAVY },

  // ── Error / Starting ──
  startingText: { fontSize: 15, color: MUTED, fontWeight: '600', marginTop: 12 },
  errorIcon:    { fontSize: 48 },
  errorTitle:   { fontSize: 20, fontWeight: '800', color: '#dc2626' },
  errorMsg:     { fontSize: 13, color: MUTED, textAlign: 'center', lineHeight: 20 },
  retryBtn:     { backgroundColor: NAVY, borderRadius: 12, paddingVertical: 12, paddingHorizontal: 36, marginTop: 8 },
  retryText:    { color: '#fff', fontSize: 14, fontWeight: '700' },
});
