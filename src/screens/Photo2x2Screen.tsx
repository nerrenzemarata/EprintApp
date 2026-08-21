import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, SafeAreaView,
  StatusBar, ActivityIndicator, Alert, Image,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { useFocusEffect } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import Svg, { Rect, Path, Circle } from 'react-native-svg';
import { RootStackParamList, AppState } from '../types';
import { T, shadow } from '../theme';
import { FileServer } from '../../modules/file-server';

type Phase = 'choose' | 'upload' | 'idle' | 'countdown' | 'capturing' | 'preview';

// Photo2x2PackagesScreen embeds this same photo once per print cell — up to
// ~14 copies for the biggest sets — so a raw multi-megapixel camera capture
// (often 3000px+ per side) reliably OOMs the print engine once it has to
// decode that many full-res copies at once. The largest physical cell here
// is only 2×2in, so 900px on the long side is already well past 300dpi and
// keeps each embedded copy small.
const PRINT_MAX_DIM = 900;

async function resizeForPrint(source: string): Promise<{ base64: string; mimeType: string }> {
  const rendered = await ImageManipulator.manipulate(source).resize({ width: PRINT_MAX_DIM }).renderAsync();
  const saved = await rendered.saveAsync({ base64: true, compress: 0.85, format: SaveFormat.JPEG });
  if (!saved.base64) throw new Error('Could not process photo');
  return { base64: saved.base64, mimeType: 'image/jpeg' };
}

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'Photo2x2'>;
  appState: AppState;
  updateAppState: (updates: Partial<AppState>) => void;
};

// ── SVG Icons (matching FileSendOptionsScreen) ────────────────────────────────

function UsbIcon() {
  return (
    <Svg width={48} height={48} viewBox="0 0 60 60" fill="none">
      <Rect x="15" y="6" width="30" height="18" rx="4" fill="#263238"/>
      <Rect x="20" y="9" width="8" height="12" rx="2" fill="#b0bec5"/>
      <Rect x="32" y="9" width="8" height="12" rx="2" fill="#b0bec5"/>
      <Rect x="12" y="24" width="36" height="30" rx="5" fill="#37474f"/>
      <Circle cx="30" cy="42" r="4" fill="#22c55e"/>
    </Svg>
  );
}

function BtIcon() {
  return (
    <Svg width={48} height={48} viewBox="0 0 60 60" fill="none">
      <Path
        d="M30 8L30 52 M30 8L44 22L30 36L44 50 M30 52L16 38L30 24L16 10"
        stroke={T.navy}
        strokeWidth="4.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

function QrIcon() {
  return (
    <Svg width={48} height={48} viewBox="0 0 60 60" fill="none">
      <Rect x="8" y="8" width="18" height="18" rx="2" fill="none" stroke={T.navy} strokeWidth="3"/>
      <Rect x="13" y="13" width="8" height="8" rx="1" fill={T.navy}/>
      <Rect x="34" y="8" width="18" height="18" rx="2" fill="none" stroke={T.navy} strokeWidth="3"/>
      <Rect x="39" y="13" width="8" height="8" rx="1" fill={T.navy}/>
      <Rect x="8" y="34" width="18" height="18" rx="2" fill="none" stroke={T.navy} strokeWidth="3"/>
      <Rect x="13" y="39" width="8" height="8" rx="1" fill={T.navy}/>
      <Rect x="34" y="34" width="5" height="5" rx="1" fill={T.navy}/>
      <Rect x="42" y="34" width="5" height="5" rx="1" fill={T.navy}/>
      <Rect x="34" y="42" width="5" height="5" rx="1" fill={T.navy}/>
      <Rect x="42" y="42" width="10" height="10" rx="1" fill={T.navy}/>
    </Svg>
  );
}

// ── Main screen ───────────────────────────────────────────────────────────────

export default function Photo2x2Screen({ navigation, appState, updateAppState }: Props) {
  const [permission, requestPermission] = useCameraPermissions();
  const [phase, setPhase]           = useState<Phase>('choose');
  const [countdown, setCountdown]   = useState(3);
  const [cameraReady, setCameraReady] = useState(false);
  const [photoBase64, setPhotoBase64] = useState('');
  const [mimeType, setMimeType]       = useState('image/jpeg');

  const mountedRef = useRef(true);
  const timerRef   = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cameraRef  = useRef<CameraView>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current) clearTimeout(timerRef.current);
      FileServer.startCameraServer(8082).catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (permission && !permission.granted && permission.canAskAgain) requestPermission();
  }, [permission]);

  // ── When returning from QR/BT screens → go straight to preview ───────────
  useFocusEffect(useCallback(() => {
    if (appState.photo2x2Upload) {
      const { uri } = appState.photo2x2Upload;
      updateAppState({ photo2x2Upload: undefined });
      setPhase('capturing');
      resizeForPrint(uri)
        .then(resized => {
          if (!mountedRef.current) return;
          setPhotoBase64(resized.base64);
          setMimeType(resized.mimeType);
          setPhase('preview');
        })
        .catch(e => {
          if (!mountedRef.current) return;
          Alert.alert('Error', e?.message ?? 'Could not process photo');
          setPhase('idle');
        });
    }
  }, [appState.photo2x2Upload]));

  // ── Camera ────────────────────────────────────────────────────────────────
  const startCamera = useCallback(() => {
    FileServer.stopCameraServer().catch(() => {});
    setPhase('idle');
  }, []);

  // ── USB upload — native square crop via ImagePicker ───────────────────────
  const handleUpload = useCallback(async () => {
    try {
      const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert('Permission Required', 'Please allow access to your photo library.');
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.95,
      });
      if (result.canceled) return;
      const asset = result.assets[0];
      if (!mountedRef.current) return;
      const resized = await resizeForPrint(asset.uri);
      if (!mountedRef.current) return;
      setMimeType(resized.mimeType);
      setPhotoBase64(resized.base64);
      setPhase('preview');
    } catch (e: any) {
      Alert.alert('Upload Failed', e?.message ?? String(e));
    }
  }, []);

  // ── Camera capture ────────────────────────────────────────────────────────
  const doCapture = useCallback(async () => {
    if (!mountedRef.current) return;
    setPhase('capturing');
    try {
      const result = await cameraRef.current?.takePictureAsync({ base64: false, quality: 0.92, exif: false });
      if (!result?.uri) throw new Error('No photo returned from camera');
      if (!mountedRef.current) return;
      const resized = await resizeForPrint(result.uri);
      if (!mountedRef.current) return;
      setMimeType(resized.mimeType);
      setPhotoBase64(resized.base64);
      setPhase('preview');
    } catch (e: any) {
      if (!mountedRef.current) return;
      Alert.alert('Capture Failed', e?.message ?? String(e));
      setPhase('idle');
    }
  }, []);

  // ── Countdown ─────────────────────────────────────────────────────────────
  const tick = useCallback((remaining: number) => {
    if (!mountedRef.current) return;
    if (remaining > 0) {
      setCountdown(remaining);
      timerRef.current = setTimeout(() => tick(remaining - 1), 1000);
    } else {
      doCapture();
    }
  }, [doCapture]);

  const startCountdown = useCallback(() => {
    if (phase !== 'idle') return;
    if (!cameraReady) { Alert.alert('Not ready', 'Camera is still starting.'); return; }
    setCountdown(3);
    setPhase('countdown');
    timerRef.current = setTimeout(() => tick(2), 1000);
  }, [phase, cameraReady, tick]);

  const handleRetake  = useCallback(() => { setPhotoBase64(''); setPhase('choose'); }, []);
  const handleProceed = useCallback(() => {
    navigation.navigate('Photo2x2Packages', { photoBase64, mimeType });
  }, [navigation, photoBase64, mimeType]);

  // ── Permission guard ──────────────────────────────────────────────────────
  const onCameraPath = phase === 'idle' || phase === 'countdown' || phase === 'capturing';

  if (onCameraPath && !permission) {
    return (
      <SafeAreaView style={[styles.screen, { backgroundColor: T.bg }]}>
        <View style={styles.centered}><ActivityIndicator size="large" color={T.navy} /></View>
      </SafeAreaView>
    );
  }
  if (onCameraPath && permission && !permission.granted) {
    return (
      <SafeAreaView style={[styles.screen, { backgroundColor: T.bg }]}>
        <View style={styles.centered}>
          <Text style={styles.permTitle}>Camera Access Required</Text>
          <Text style={styles.permSub}>EPrint needs the camera to take your 2×2 photo.</Text>
          {permission.canAskAgain && (
            <TouchableOpacity style={styles.navyBtn} onPress={requestPermission}>
              <Text style={styles.navyBtnText}>Allow Camera</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity style={styles.outlineBtn} onPress={() => setPhase('choose')}>
            <Text style={styles.outlineBtnText}>← Back</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.screen}>
      <StatusBar backgroundColor="transparent" translucent barStyle="light-content" />

      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.backBtn}
          onPress={() => {
            if (phase === 'choose') navigation.goBack();
            else setPhase('choose');
          }}
        >
          <Text style={styles.backBtnText}>← Back</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle}>
          {phase === 'preview' ? 'REVIEW PHOTO' : '2×2 PHOTO'}
        </Text>
        <View style={{ width: 72 }} />
      </View>

      {/* ── CHOOSE ── */}
      {phase === 'choose' && (
        <View style={[styles.centered, { backgroundColor: T.bg }]}>
          <Text style={styles.chooseTitle}>How would you like{'\n'}to add your photo?</Text>

          <TouchableOpacity style={styles.chooseCard} onPress={startCamera} activeOpacity={0.85}>
            <Text style={styles.chooseIcon}>📷</Text>
            <View style={styles.chooseCardText}>
              <Text style={styles.chooseCardTitle}>Take a Photo</Text>
              <Text style={styles.chooseCardSub}>Use the front camera with live preview</Text>
            </View>
            <Text style={styles.chooseArrow}>›</Text>
          </TouchableOpacity>

          <TouchableOpacity style={styles.chooseCard} onPress={() => setPhase('upload')} activeOpacity={0.85}>
            <Text style={styles.chooseIcon}>🖼️</Text>
            <View style={styles.chooseCardText}>
              <Text style={styles.chooseCardTitle}>Upload a Photo</Text>
              <Text style={styles.chooseCardSub}>USB · Bluetooth · QR Code</Text>
            </View>
            <Text style={styles.chooseArrow}>›</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* ── UPLOAD OPTIONS ── */}
      {phase === 'upload' && (
        <View style={[styles.centered, { backgroundColor: T.bg }]}>
          <Text style={styles.chooseTitle}>Choose Upload Method</Text>

          {/* Reminder banner */}
          <View style={styles.reminderBox}>
            <Text style={styles.reminderIcon}>✂️</Text>
            <Text style={styles.reminderText}>
              Please make sure your photo is properly cropped to a square before sending via Bluetooth or QR Code.
            </Text>
          </View>

          {/* USB */}
          <TouchableOpacity style={styles.chooseCard} onPress={handleUpload} activeOpacity={0.85}>
            <View style={styles.iconWrap}><UsbIcon /></View>
            <View style={styles.chooseCardText}>
              <Text style={styles.chooseCardTitle}>USB / Browse Files</Text>
              <Text style={styles.chooseCardSub}>Pick & crop a photo from storage</Text>
            </View>
            <Text style={styles.chooseArrow}>›</Text>
          </TouchableOpacity>

          {/* Bluetooth */}
          <TouchableOpacity
            style={styles.chooseCard}
            onPress={() => navigation.navigate('Bluetooth', { photo2x2Mode: true })}
            activeOpacity={0.85}
          >
            <View style={styles.iconWrap}><BtIcon /></View>
            <View style={styles.chooseCardText}>
              <Text style={styles.chooseCardTitle}>Bluetooth</Text>
              <Text style={styles.chooseCardSub}>Send photo from your phone via BT</Text>
            </View>
            <Text style={styles.chooseArrow}>›</Text>
          </TouchableOpacity>

          {/* QR Code */}
          <TouchableOpacity
            style={styles.chooseCard}
            onPress={() => navigation.navigate('QrUpload', { photo2x2Mode: true })}
            activeOpacity={0.85}
          >
            <View style={styles.iconWrap}><QrIcon /></View>
            <View style={styles.chooseCardText}>
              <Text style={styles.chooseCardTitle}>QR Code</Text>
              <Text style={styles.chooseCardSub}>Scan QR and upload from your phone</Text>
            </View>
            <Text style={styles.chooseArrow}>›</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* ── CAMERA ── */}
      {onCameraPath && (
        <View style={styles.cameraWrap}>
          <CameraView
            ref={cameraRef}
            style={StyleSheet.absoluteFill}
            facing="front"
            onCameraReady={() => setCameraReady(true)}
          />
          <View style={StyleSheet.absoluteFill} pointerEvents="none">
            <View style={styles.guideWrap}>
              <View style={styles.ovalGuide} />
              <Text style={styles.guideText}>Align your face inside the oval</Text>
            </View>
          </View>
          {phase === 'countdown' && (
            <View style={styles.overlay} pointerEvents="none">
              <Text style={styles.countdownNumber}>{countdown}</Text>
              <Text style={styles.overlayLabel}>Hold still!</Text>
            </View>
          )}
          {phase === 'capturing' && (
            <View style={[styles.overlay, { backgroundColor: 'rgba(255,255,255,0.15)' }]} pointerEvents="none">
              <ActivityIndicator size="large" color="#fff" />
              <Text style={styles.overlayLabel}>Taking photo…</Text>
            </View>
          )}
          {phase === 'idle' && (
            <View style={styles.shutterBar}>
              <TouchableOpacity
                style={[styles.shutterBtn, !cameraReady && { opacity: 0.35 }]}
                onPress={startCountdown}
                activeOpacity={0.8}
                disabled={!cameraReady}
              >
                <View style={styles.shutterInner} />
              </TouchableOpacity>
              <Text style={styles.shutterHint}>
                {cameraReady ? 'Tap to take photo  •  3-second countdown' : 'Starting camera…'}
              </Text>
            </View>
          )}
        </View>
      )}

      {/* ── PREVIEW ── */}
      {phase === 'preview' && photoBase64 !== '' && (
        <View style={[styles.centered, { backgroundColor: T.bg }]}>
          <View style={styles.previewBox}>
            <Image
              source={{ uri: `data:${mimeType};base64,${photoBase64}` }}
              style={styles.previewImg}
              resizeMode="cover"
            />
          </View>
          <Text style={styles.previewLabel}>Review your photo</Text>
          <View style={styles.previewActions}>
            <TouchableOpacity style={styles.retakeBtn} onPress={handleRetake} activeOpacity={0.8}>
              <Text style={styles.retakeBtnText}>🔄  Retake</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.proceedBtn} onPress={handleProceed} activeOpacity={0.85}>
              <Text style={styles.proceedBtnText}>Choose Package →</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#000' },

  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 16, paddingVertical: 12,
    backgroundColor: 'rgba(0,0,0,0.55)', zIndex: 10,
  },
  backBtn: {
    paddingVertical: 8, paddingHorizontal: 14, borderRadius: 10,
    borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.45)',
  },
  backBtnText: { color: '#fff', fontSize: 13, fontWeight: '700' },
  headerTitle: { fontSize: 18, fontWeight: '900', color: '#fff', letterSpacing: 1 },

  // ── Choose / Upload ──
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 16 },
  chooseTitle: { fontSize: 24, fontWeight: '800', color: T.navy, textAlign: 'center', lineHeight: 32 },

  reminderBox: {
    flexDirection: 'row', alignItems: 'flex-start', gap: 10,
    backgroundColor: 'rgba(240,180,41,0.12)',
    borderWidth: 1.5, borderColor: 'rgba(240,180,41,0.4)',
    borderRadius: 14, padding: 14, width: '100%',
  },
  reminderIcon: { fontSize: 20, marginTop: 1 },
  reminderText: { flex: 1, fontSize: 12, color: T.navy, fontWeight: '600', lineHeight: 18 },

  chooseCard: {
    width: '100%', backgroundColor: '#fff', borderRadius: 20,
    paddingVertical: 18, paddingHorizontal: 24,
    flexDirection: 'row', alignItems: 'center', gap: 16,
    borderWidth: 2, borderColor: 'rgba(26,42,108,0.1)', ...shadow,
  },
  iconWrap:        { width: 52, height: 52, alignItems: 'center', justifyContent: 'center' },
  chooseIcon:      { fontSize: 36 },
  chooseCardText:  { flex: 1 },
  chooseCardTitle: { fontSize: 18, fontWeight: '800', color: T.navy },
  chooseCardSub:   { fontSize: 12, color: T.muted, fontWeight: '600', marginTop: 3 },
  chooseArrow:     { fontSize: 28, color: T.gold, fontWeight: '900' },

  // ── Camera ──
  cameraWrap: { flex: 1 },
  guideWrap:  { flex: 1, alignItems: 'center', justifyContent: 'center' },
  ovalGuide: {
    width: 200, height: 260, borderRadius: 130,
    borderWidth: 3, borderColor: 'rgba(255,255,255,0.75)', borderStyle: 'dashed',
  },
  guideText: { color: 'rgba(255,255,255,0.8)', fontSize: 13, fontWeight: '600', marginTop: 16, textAlign: 'center' },
  overlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center', justifyContent: 'center', gap: 16,
  },
  countdownNumber: { fontSize: 120, fontWeight: '900', color: '#fff', lineHeight: 130 },
  overlayLabel:    { fontSize: 22, fontWeight: '700', color: 'rgba(255,255,255,0.85)' },
  shutterBar: {
    position: 'absolute', bottom: 0, left: 0, right: 0,
    paddingVertical: 24, alignItems: 'center', gap: 10,
    backgroundColor: 'rgba(0,0,0,0.5)',
  },
  shutterBtn: {
    width: 80, height: 80, borderRadius: 40,
    backgroundColor: 'rgba(255,255,255,0.18)',
    alignItems: 'center', justifyContent: 'center',
    borderWidth: 4, borderColor: '#fff',
  },
  shutterInner: { width: 56, height: 56, borderRadius: 28, backgroundColor: '#fff' },
  shutterHint:  { color: 'rgba(255,255,255,0.7)', fontSize: 12, fontWeight: '600' },

  // ── Preview ──
  previewBox: { width: 260, height: 260, borderRadius: 20, backgroundColor: '#fff', overflow: 'hidden', ...shadow },
  previewImg:   { width: '100%', height: '100%' },
  previewLabel: { fontSize: 14, color: T.muted, fontWeight: '600' },
  previewActions: { flexDirection: 'row', gap: 12, width: '100%' },
  retakeBtn: { flex: 1, borderRadius: 14, paddingVertical: 16, alignItems: 'center', borderWidth: 2, borderColor: T.navy },
  retakeBtnText: { color: T.navy, fontSize: 15, fontWeight: '800' },
  proceedBtn: { flex: 2, borderRadius: 14, paddingVertical: 16, alignItems: 'center', backgroundColor: T.navy, ...shadow },
  proceedBtnText: { color: T.gold, fontSize: 17, fontWeight: '900' },

  // ── Permission ──
  permTitle: { fontSize: 22, fontWeight: '800', color: T.navy, textAlign: 'center' },
  permSub:   { fontSize: 14, color: T.muted, textAlign: 'center', marginHorizontal: 32, marginTop: 8, marginBottom: 24 },
  navyBtn:   { backgroundColor: T.navy, borderRadius: 12, paddingVertical: 14, paddingHorizontal: 32, ...shadow },
  navyBtnText:    { color: '#fff', fontSize: 15, fontWeight: '700' },
  outlineBtn:     { marginTop: 12, borderWidth: 2, borderColor: T.navy, borderRadius: 12, paddingVertical: 12, paddingHorizontal: 32 },
  outlineBtnText: { color: T.navy, fontSize: 14, fontWeight: '700' },
});
