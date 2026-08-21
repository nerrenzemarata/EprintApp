import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, SafeAreaView,
  ActivityIndicator, Animated, Alert,
} from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';
import { RootStackParamList, AppState } from '../types';
import { BluetoothReceiver, BtFile } from '../../modules/bluetooth-receiver';
import { saveTemplate, getSetting } from '../database';
import { T, shadow, common } from '../theme';
import StepBar from '../components/StepBar';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'Bluetooth'>;
  route: RouteProp<RootStackParamList, 'Bluetooth'>;
  appState: AppState;
  updateAppState: (updates: Partial<AppState>) => void;
};

// 'storage_setup' = one-time: user must grant All Files Access (MANAGE_EXTERNAL_STORAGE)
// 'incoming'      = someone is trying to send → show Accept / Decline in app
// 'receiving'     = accepted, transfer in progress
type Stage = 'setup' | 'storage_setup' | 'waiting' | 'incoming' | 'receiving' | 'error';

export default function BluetoothScreen({ navigation, route, updateAppState }: Props) {
  const templateMode = route?.params?.templateMode  ?? false;
  const photo2x2Mode = route?.params?.photo2x2Mode  ?? false;
  const [stage, setStage]           = useState<Stage>('setup');
  const stageRef                    = useRef<Stage>('setup');
  const [deviceName, setDeviceName] = useState('EPrint Kiosk');
  const [errorMsg, setErrorMsg]     = useState('');
  const [incomingName, setIncomingName] = useState('');
  const [progress, setProgress]     = useState(0);
  const [totalBytes, setTotalBytes] = useState(0);
  // null = not checked yet. Android requires a human tap on its own "Make
  // this device visible?" popup before the adapter actually becomes
  // discoverable — requestDiscoverable() only *asks*, it doesn't confirm.
  // Without this check the kiosk would show "Waiting for file..." even when
  // no one ever answered that popup, silently unreachable from a fresh scan.
  const [visible, setVisible] = useState<boolean | null>(null);
  const progressAnim = useRef(new Animated.Value(0)).current;
  const pulseAnim    = useRef(new Animated.Value(1)).current;
  const dotAnim      = useRef(new Animated.Value(0)).current;

  // Keep stageRef in sync so event listeners (registered once) can read current stage
  const setStageSync = useCallback((s: Stage) => {
    stageRef.current = s;
    setStage(s);
  }, []);

  // Pulse for waiting
  useEffect(() => {
    const anim = Animated.loop(Animated.sequence([
      Animated.timing(pulseAnim, { toValue: 1.08, duration: 900, useNativeDriver: true }),
      Animated.timing(pulseAnim, { toValue: 1,    duration: 900, useNativeDriver: true }),
    ]));
    if (stage === 'waiting') anim.start();
    else { anim.stop(); pulseAnim.setValue(1); }
    return () => anim.stop();
  }, [stage]);

  // Dot animation for receiving
  useEffect(() => {
    const anim = Animated.loop(Animated.sequence([
      Animated.timing(dotAnim, { toValue: 1, duration: 600, useNativeDriver: true }),
      Animated.timing(dotAnim, { toValue: 0, duration: 600, useNativeDriver: true }),
    ]));
    if (stage === 'receiving') anim.start();
    else { anim.stop(); dotAnim.setValue(0); }
    return () => anim.stop();
  }, [stage]);

  const subsRef = useRef<{ remove: () => void }[]>([]);
  const visiblePollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const checkVisibility = useCallback(async () => {
    try {
      setVisible(await BluetoothReceiver.isDiscoverable());
    } catch (_) {
      // leave last known value — a transient query failure isn't proof it dropped
    }
  }, []);

  // Keep re-checking while waiting for a file — the only way to catch the
  // consent popup never having been answered, or the adapter later dropping
  // out of discoverable mode on its own.
  useEffect(() => {
    if (stage !== 'waiting') {
      if (visiblePollRef.current) { clearInterval(visiblePollRef.current); visiblePollRef.current = null; }
      return;
    }
    visiblePollRef.current = setInterval(checkVisibility, 4000);
    return () => {
      if (visiblePollRef.current) { clearInterval(visiblePollRef.current); visiblePollRef.current = null; }
    };
  }, [stage, checkVisibility]);

  const makeVisible = async () => {
    await BluetoothReceiver.requestDiscoverable(0);
    setTimeout(checkVisibility, 1200);
  };

  const init = useCallback(async () => {
    setStageSync('setup');
    setErrorMsg('');
    subsRef.current.forEach(s => s.remove());
    subsRef.current = [];

    try {
      // Check / request BT permissions (Android 12+)
      const hasPerm = await BluetoothReceiver.checkBtPermissions();
      if (!hasPerm) {
        await BluetoothReceiver.requestBtPermissions();
        const granted = await BluetoothReceiver.checkBtPermissions();
        if (!granted) throw new Error(
          'Bluetooth permissions required.\nGo to Settings → Apps → EPrint → Permissions → Nearby devices, allow all, then Try Again.'
        );
      }

      let enabled = await BluetoothReceiver.isEnabled();
      if (!enabled) {
        // Kiosk has no one around to open Settings manually — try to turn it
        // on ourselves (silent enable, falling back to a one-tap system dialog).
        enabled = await BluetoothReceiver.enableBluetooth();
      }
      if (!enabled) throw new Error('Could not turn on Bluetooth automatically. Turn it on in Android Settings, then Try Again.');

      // Check All Files Access — needed so Bluetooth-received files can be copied to app cache
      const hasStorage = await BluetoothReceiver.isStorageManagerEnabled();
      if (!hasStorage) {
        setStageSync('storage_setup');
        return;
      }

      // Notification access (lets BluetoothAcceptService forward the system's
      // own Accept/Decline for nicer progress reporting) is opportunistic only —
      // no setup screen or gate for it. If it was already granted previously it
      // just works silently; if not, the kiosk still proceeds and relies on the
      // OBEX server + folder watcher.
      await proceedToWatching();
    } catch (e: any) {
      setErrorMsg(e?.message ?? 'Bluetooth setup failed.');
      setStageSync('error');
    }
  }, [setStageSync]);

  const proceedToWatching = useCallback(async () => {
    try {
      // ── Event listeners ───────────────────────────────────────────────────

      // OBEX path: someone is trying to push — show Accept / Decline in app
      subsRef.current.push(BluetoothReceiver.onIncomingTransfer(e => {
        setIncomingName(e.name);
        setTotalBytes(e.totalBytes);
        setProgress(0);
        updateAppState({ btProgress: 0 });
        progressAnim.setValue(0);
        setStageSync('incoming');
      }));

      // OBEX accepted OR FileObserver CREATE — transition to receiving UI.
      // Only update totalBytes if the event carries a real value; otherwise keep
      // whatever was already set from onIncomingTransfer (notification path).
      subsRef.current.push(BluetoothReceiver.onFileDetected(e => {
        setIncomingName(prev => e.name || prev);
        if (e.totalBytes > 0) {
          setTotalBytes(e.totalBytes);
          setProgress(0);
          progressAnim.setValue(0);
        }
        setStageSync('receiving');
      }));

      // Progress from OBEX server — also published to shared appState since
      // PrintOptions (not this screen) is what's actually visible once a
      // customer taps Accept; it reads btProgress to show a real bar instead
      // of a generic "receiving" spinner.
      subsRef.current.push(BluetoothReceiver.onFileProgress(e => {
        setProgress(e.progress);
        updateAppState({ btProgress: e.progress });
        Animated.timing(progressAnim, {
          toValue: e.progress,
          duration: 200,
          useNativeDriver: false,
        }).start();
      }));

      // File fully received — update appState with the real URI and clear btReceiving.
      // PrintOptions is already showing (we navigate on Accept); it will auto-refresh
      // the preview when btReceiving flips to false and file.uri is populated.
      subsRef.current.push(BluetoothReceiver.onFileReceived(async (file: BtFile) => {
        if (stageRef.current !== 'receiving') return;
        progressAnim.setValue(1);
        if (photo2x2Mode) {
          try {
            const ext = file.name.split('.').pop()?.toLowerCase();
            const mime = ext === 'png' ? 'image/png' : 'image/jpeg';
            updateAppState({ photo2x2Upload: { uri: file.uri, mimeType: mime } });
            setTimeout(() => navigation.navigate('Photo2x2'), 800);
          } catch (_) {
            Alert.alert('Error', 'Could not read received photo.');
          }
        } else if (templateMode) {
          try {
            await saveTemplate(file.name, file.uri, file.size, file.type);
            const hoursStr = await getSetting('template_expiry_hours', '2');
            Alert.alert(
              'Template Saved',
              `"${file.name}" has been saved as a template. It will be available for ${hoursStr} hours.`,
              [{ text: 'OK', onPress: () => navigation.navigate('Templates') }],
            );
          } catch (_) {
            Alert.alert('Error', 'Could not save template.');
          }
        } else {
          updateAppState({
            btReceiving: false,
            selectedFiles: [{
              name: file.name,
              uri:  file.uri,
              size: file.size,
              type: file.type,
            }],
          });
        }
      }));

      subsRef.current.push(BluetoothReceiver.onError(e => {
        setErrorMsg(e.message);
        setStageSync('error');
      }));

      await BluetoothReceiver.startWatching();
      // Read the device name back only now — startWatching() is what renames
      // the adapter to "EPrint Bluetooth". Reading it earlier (before that
      // rename applies) picks up the OS default name instead, e.g. right
      // after Bluetooth was power-cycled back on, some devices reset the
      // adapter's friendly name to the phone model until renamed again.
      const name = await BluetoothReceiver.getDeviceName();
      setDeviceName(name);
      // Only prompt for visibility once — if a prior visit already made the
      // adapter discoverable (requested with an indefinite duration and the
      // radio left on), skip re-showing the OS consent dialog.
      const alreadyDiscoverable = await BluetoothReceiver.isDiscoverable();
      if (!alreadyDiscoverable) {
        await BluetoothReceiver.requestDiscoverable(0);
      }
      setStageSync('waiting');
      // requestDiscoverable() only shows Android's own consent popup — it
      // doesn't confirm the tap happened. Verify for real, and keep polling
      // while on this screen so we notice if it was never answered (or is
      // dismissed later), instead of just trusting the OS call succeeded.
      checkVisibility();

    } catch (e: any) {
      setErrorMsg(e?.message ?? 'Bluetooth setup failed.');
      setStageSync('error');
    }
  }, [setStageSync, checkVisibility]);

  useEffect(() => {
    init();
    return () => {
      subsRef.current.forEach(s => s.remove());
      // Stop the app's own file-accept service on exit — actual file
      // transfers still require walking through this screen's Accept UI.
      // The radio itself is left on/discoverable (by user choice) so the
      // OS "make visible" consent dialog only has to be granted once
      // instead of every time this screen is reopened.
      BluetoothReceiver.stopWatching().catch(() => {});
    };
  }, [init]);

  const handleAccept = async () => {
    setStageSync('receiving');
    await BluetoothReceiver.acceptTransfer();
    if (photo2x2Mode) {
      // Stay on screen; onFileReceived will read as base64 and navigate to Photo2x2
    } else if (!templateMode) {
      // Navigate immediately — PrintOptions will show a "Receiving…" overlay
      // and refresh the preview only once the full file arrives via onFileReceived.
      const mime = incomingName.endsWith('.pdf') ? 'application/pdf'
                 : incomingName.endsWith('.png') ? 'image/png'
                 : incomingName.match(/\.jpe?g$/i) ? 'image/jpeg'
                 : incomingName.endsWith('.docx') ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
                 : incomingName.endsWith('.doc')  ? 'application/msword'
                 : 'application/octet-stream';
      updateAppState({
        btReceiving: true,
        btProgress: 0,
        selectedFiles: [{ name: incomingName, uri: '', size: totalBytes, type: mime }],
      });
      navigation.navigate('PrintOptions');
    }
    // In templateMode, stay on screen; onFileReceived will save and navigate to Templates
  };

  const handleDecline = async () => {
    await BluetoothReceiver.declineTransfer();
    setIncomingName('');
    setStageSync('waiting');
  };

  return (
    <SafeAreaView style={styles.screen}>
      <TouchableOpacity
        style={common.backBtn}
        onPress={() => navigation.goBack()}
        disabled={stage === 'receiving' || stage === 'incoming' || stage === 'setup'}
      >
        <Text style={common.backBtnText}>← Back</Text>
      </TouchableOpacity>

      <View style={styles.main}>
        <Text style={styles.title}>Bluetooth File Transfer</Text>

        <View style={styles.body}>

          {/* ── LEFT: Status card ── */}
          <View style={styles.statusCard}>

            {/* ── Setup ── */}
            {stage === 'setup' && (
              <>
                <ActivityIndicator size="large" color={T.navy} />
                <Text style={styles.statusTitle}>Setting up...</Text>
                <Text style={styles.statusSub}>Enabling Bluetooth.</Text>
              </>
            )}

            {/* ── One-time storage access setup ── */}
            {stage === 'storage_setup' && (
              <>
                <View style={styles.errCircle}>
                  <Text style={styles.errIcon}>📂</Text>
                </View>
                <Text style={styles.statusTitle}>One-time setup needed</Text>
                <Text style={[styles.statusSub, { textAlign: 'center', paddingHorizontal: 8 }]}>
                  EPrint needs <Text style={{ fontWeight: '800', color: T.navy }}>All Files Access</Text> to
                  copy Bluetooth-received files so they can be previewed and printed.
                </Text>
                <View style={styles.infoBox}>
                  <Text style={styles.infoText}>
                    1. Tap the button below{'\n'}
                    2. Find <Text style={{ fontWeight: '800' }}>EPrint</Text> in the list{'\n'}
                    3. Toggle <Text style={{ fontWeight: '800' }}>Allow access to manage all files</Text> ON{'\n'}
                    4. Come back here and tap Try Again
                  </Text>
                </View>
                <TouchableOpacity
                  style={styles.acceptBtn}
                  onPress={async () => { await BluetoothReceiver.openStorageSettings(); }}
                >
                  <Text style={styles.acceptBtnText}>Open Storage Settings</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.secondaryBtn} onPress={init}>
                  <Text style={styles.secondaryBtnText}>Try Again</Text>
                </TouchableOpacity>
              </>
            )}


            {/* ── Waiting ── */}
            {stage === 'waiting' && (
              <>
                <Animated.View style={[styles.btCircle, { transform: [{ scale: pulseAnim }] }]}>
                  <BtIcon size={56} color={T.navy} />
                </Animated.View>
                <Text style={styles.statusTitle}>Waiting for file...</Text>

                {visible === false ? (
                  <>
                    <Text style={[styles.statusSub, { fontWeight: '800', color: T.danger }]}>
                      Not visible to nearby devices yet
                    </Text>
                    <View style={[styles.infoBox, { borderColor: 'rgba(239,68,68,0.35)', backgroundColor: 'rgba(239,68,68,0.06)' }]}>
                      <Text style={styles.infoText}>
                        Android needs someone to tap <Text style={{ fontWeight: '800' }}>Allow</Text> on
                        its own "Make this device visible?" popup before other devices can find it in a scan.
                        Already-paired devices can still connect — new ones (like a laptop scanning for
                        the first time) can't see it until that's granted.
                      </Text>
                    </View>
                    <TouchableOpacity style={styles.acceptBtn} onPress={makeVisible}>
                      <Text style={styles.acceptBtnText}>Make Visible</Text>
                    </TouchableOpacity>
                  </>
                ) : (
                  <>
                    <Text style={styles.statusSub}>This device is visible as:</Text>
                    <View style={styles.nameBadge}>
                      <Text style={styles.nameBadgeText}>{deviceName}</Text>
                    </View>
                    <View style={styles.infoBox}>
                      <Text style={styles.infoText}>
                        📡  Send a file to <Text style={{ fontWeight: '800' }}>{deviceName}</Text> and an Accept prompt will appear here.
                        {'  '}First time pairing with a phone? A one-time "Pair with..." prompt may appear on this screen — just tap Pair. Not needed again for that phone.
                      </Text>
                    </View>
                  </>
                )}
              </>
            )}

            {/* ── Incoming: Accept / Decline inside the app ── */}
            {stage === 'incoming' && (
              <>
                <View style={[styles.btCircle, styles.btCircleGold]}>
                  <BtIcon size={56} color={T.gold} />
                </View>
                <Text style={styles.statusTitle}>Incoming file</Text>
                <Text style={styles.statusSub} numberOfLines={2}>{incomingName}</Text>
                {totalBytes > 0 && (
                  <Text style={styles.statusSub}>{(totalBytes / 1024).toFixed(0)} KB</Text>
                )}

                <View style={styles.incomingBtnRow}>
                  <TouchableOpacity style={styles.declineBtn} onPress={handleDecline}>
                    <Text style={styles.declineBtnText}>✕  Decline</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.acceptBtn} onPress={handleAccept}>
                    <Text style={styles.acceptBtnText}>✓  Accept File</Text>
                  </TouchableOpacity>
                </View>
              </>
            )}

            {/* ── Receiving ── */}
            {stage === 'receiving' && (
              <>
                <View style={[styles.btCircle, styles.btCircleGold]}>
                  <BtIcon size={56} color={T.gold} />
                </View>
                <Text style={styles.statusTitle}>Receiving...</Text>
                {incomingName !== '' && (
                  <Text style={styles.statusSub} numberOfLines={1}>{incomingName}</Text>
                )}

                <View style={styles.progressTrack}>
                  {totalBytes > 0 ? (
                    <Animated.View style={[
                      styles.progressFill,
                      { width: progressAnim.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }) },
                    ]} />
                  ) : (
                    // Indeterminate — system BT doesn't give us size info
                    <IndeterminateBar />
                  )}
                </View>

                <Text style={styles.progressText}>
                  {totalBytes > 0
                    ? progress > 0
                      ? `${Math.round(progress * 100)}%  ·  ${(progress * totalBytes / 1024).toFixed(0)} / ${(totalBytes / 1024).toFixed(0)} KB`
                      : `File size: ${totalBytes >= 1048576 ? (totalBytes / 1048576).toFixed(1) + ' MB' : (totalBytes / 1024).toFixed(0) + ' KB'}`
                    : 'Please wait...'}
                </Text>

                <Animated.View style={[styles.receivingBar, {
                  opacity: dotAnim.interpolate({ inputRange: [0, 1], outputRange: [0.5, 1] }),
                }]}>
                  <ActivityIndicator color={T.navy} size="small" />
                  <Text style={styles.receivingText}>Do not move the device away.</Text>
                </Animated.View>
              </>
            )}

            {/* ── Error ── */}
            {stage === 'error' && (
              <>
                <View style={styles.errCircle}>
                  <Text style={styles.errIcon}>!</Text>
                </View>
                <Text style={styles.statusTitle}>Bluetooth Error</Text>
                <Text style={styles.errMsg}>{errorMsg}</Text>
                <TouchableOpacity style={styles.acceptBtn} onPress={init}>
                  <Text style={styles.acceptBtnText}>Try Again</Text>
                </TouchableOpacity>
              </>
            )}

          </View>

          {/* ── RIGHT: Instructions ── */}
          <View style={styles.howCard}>
            <Text style={styles.howTitle}>How to send a file</Text>

            {[
              { n: '1', title: 'Turn on Bluetooth', desc: 'On your phone, go to Settings → Bluetooth and make sure it is on.' },
              { n: '2', title: `Find "${deviceName}"`, desc: 'Scan for Bluetooth devices and select the kiosk.' },
              { n: '3', title: 'Pair if asked (first time only)', desc: 'Your phone may show a pairing code — just confirm it. Not needed again after that.' },
              { n: '4', title: 'Share the file', desc: 'Open the file → tap Share → Bluetooth → select this kiosk.' },
              { n: '5', title: 'Accept in this screen', desc: 'An Accept prompt will appear on this screen. Tap Accept File to start receiving.' },
              { n: '6', title: 'Auto-print', desc: 'After the file is received you will be taken directly to Print Options.' },
            ].map(step => (
              <View key={step.n} style={styles.howStep}>
                <View style={styles.howNum}>
                  <Text style={styles.howNumTxt}>{step.n}</Text>
                </View>
                <View style={styles.howStepContent}>
                  <Text style={styles.howStepTitle}>{step.title}</Text>
                  <Text style={styles.howStepDesc}>{step.desc}</Text>
                </View>
              </View>
            ))}

            <View style={styles.formatsBox}>
              <Text style={styles.formatsLbl}>SUPPORTED FORMATS</Text>
              <View style={styles.formatsRow}>
                {['PDF', 'JPG', 'PNG', 'DOC', 'DOCX'].map(f => (
                  <View key={f} style={styles.formatPill}>
                    <Text style={styles.formatPillText}>{f}</Text>
                  </View>
                ))}
              </View>
            </View>
          </View>

        </View>
      </View>

      <StepBar active={1} />
    </SafeAreaView>
  );
}

// ── Indeterminate progress bar (for system-BT path where size is unknown) ────
function IndeterminateBar() {
  const anim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.loop(
      Animated.timing(anim, { toValue: 1, duration: 1200, useNativeDriver: false })
    ).start();
  }, []);
  return (
    <Animated.View style={[
      styles.progressFill,
      {
        width: '40%',
        position: 'absolute',
        left: anim.interpolate({ inputRange: [0, 1], outputRange: ['-40%', '100%'] }),
      },
    ]} />
  );
}

// ── Bluetooth icon ─────────────────────────────────────────────────────────────
function BtIcon({ size, color }: { size: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M17.71 7.71L12 2h-1v7.59L6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 11 14.41V22h1l5.71-5.71-4.3-4.29 4.3-4.29zM13 5.83l1.88 1.88L13 9.59V5.83zm1.88 10.46L13 18.17v-3.76l1.88 1.88z"
        fill={color}
      />
    </Svg>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: T.bg },
  main: { flex: 1, paddingHorizontal: 20, paddingTop: 56, paddingBottom: 4, gap: 12 },
  title: { fontSize: 24, fontWeight: '800', color: T.navy },
  body: { flex: 1, flexDirection: 'row', gap: 14 },

  statusCard: {
    flex: 1, backgroundColor: T.card, borderRadius: 24,
    padding: 32, alignItems: 'center', justifyContent: 'center', gap: 16, ...shadow,
  },

  btCircle: {
    width: 110, height: 110, borderRadius: 55,
    backgroundColor: 'rgba(26,42,108,0.07)',
    borderWidth: 3, borderColor: T.navy,
    alignItems: 'center', justifyContent: 'center',
  },
  btCircleGold: { borderColor: T.gold, backgroundColor: 'rgba(240,180,41,0.08)' },

  statusTitle: { fontSize: 20, fontWeight: '800', color: T.navy, textAlign: 'center' },
  statusSub:   { fontSize: 13, color: T.muted,  textAlign: 'center' },

  nameBadge: {
    backgroundColor: T.navy, borderRadius: 12,
    paddingHorizontal: 22, paddingVertical: 10,
  },
  nameBadgeText: { color: '#fff', fontSize: 16, fontWeight: '800', letterSpacing: 1 },

  infoBox: {
    backgroundColor: 'rgba(240,180,41,0.10)',
    borderRadius: 12, borderWidth: 1.5, borderColor: 'rgba(240,180,41,0.35)',
    padding: 14, marginTop: 4,
  },
  infoText: { fontSize: 12, color: T.navy, lineHeight: 19 },

  // ── Incoming Accept/Decline ────────────────────────────────────────────────
  incomingBtnRow: { flexDirection: 'row', gap: 12, width: '100%', marginTop: 8 },
  acceptBtn: {
    flex: 1, backgroundColor: T.navy, borderRadius: 14,
    paddingVertical: 16, alignItems: 'center',
  },
  acceptBtnText: { color: '#fff', fontSize: 16, fontWeight: '800' },
  declineBtn: {
    flex: 1, backgroundColor: 'transparent', borderRadius: 14,
    paddingVertical: 16, alignItems: 'center',
    borderWidth: 2, borderColor: T.danger,
  },
  declineBtnText: { color: T.danger, fontSize: 16, fontWeight: '700' },

  // ── Progress ───────────────────────────────────────────────────────────────
  progressTrack: {
    width: '100%', height: 10, backgroundColor: 'rgba(26,42,108,0.10)',
    borderRadius: 5, overflow: 'hidden',
  },
  progressFill: { height: '100%', backgroundColor: T.navy, borderRadius: 5 },
  progressText: { fontSize: 12, color: T.muted, fontWeight: '600' },

  receivingBar: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    backgroundColor: 'rgba(26,42,108,0.05)',
    borderRadius: 10, padding: 12, marginTop: 4,
  },
  receivingText: { fontSize: 13, color: T.navy, fontWeight: '600' },

  secondaryBtn: { marginTop: -4 },
  secondaryBtnText: { fontSize: 13, color: T.muted, textDecorationLine: 'underline', textAlign: 'center' },

  // ── Error ─────────────────────────────────────────────────────────────────
  errCircle: {
    width: 72, height: 72, borderRadius: 36,
    backgroundColor: 'rgba(239,68,68,0.1)',
    borderWidth: 3, borderColor: T.danger,
    alignItems: 'center', justifyContent: 'center',
  },
  errIcon: { fontSize: 32, color: T.danger, fontWeight: '800' },
  errMsg: { fontSize: 13, color: T.muted, textAlign: 'center', lineHeight: 20, paddingHorizontal: 16 },

  // ── How-to card ────────────────────────────────────────────────────────────
  howCard: { width: 290, backgroundColor: T.card, borderRadius: 24, padding: 22, gap: 13, ...shadow },
  howTitle: { fontSize: 15, fontWeight: '800', color: T.navy },
  howStep: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  howNum: {
    width: 28, height: 28, borderRadius: 14, backgroundColor: T.navy,
    alignItems: 'center', justifyContent: 'center', flexShrink: 0,
  },
  howNumTxt: { fontSize: 13, fontWeight: '800', color: '#fff' },
  howStepContent: { flex: 1 },
  howStepTitle: { fontSize: 13, fontWeight: '700', color: T.navy },
  howStepDesc: { fontSize: 12, color: T.muted, marginTop: 2, lineHeight: 17 },
  formatsBox: {
    backgroundColor: 'rgba(26,42,108,0.04)', borderRadius: 10,
    borderWidth: 1, borderColor: T.border, padding: 10, gap: 7,
  },
  formatsLbl: { fontSize: 10, fontWeight: '700', color: T.muted, letterSpacing: 1 },
  formatsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 5 },
  formatPill: { backgroundColor: T.navy, borderRadius: 5, paddingHorizontal: 7, paddingVertical: 2 },
  formatPillText: { fontSize: 10, fontWeight: '700', color: '#fff' },
});
