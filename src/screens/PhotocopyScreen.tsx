import React, { useState, useRef, useEffect } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, SafeAreaView,
  ActivityIndicator, Alert, Animated,
} from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RootStackParamList, AppState } from '../types';
import { UsbScanner } from '../../modules/usb-scanner';
import { T, shadow, common } from '../theme';
import HexBackground from '../components/HexBackground';
import StepBar from '../components/StepBar';
import { getPrinterConfig } from '../services/printerConfig';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'Photocopy'>;
  appState: AppState;
  updateAppState: (updates: Partial<AppState>) => void;
};

type ScanState = 'idle' | 'scanning' | 'done' | 'error';

const HOW_STEPS = [
  { n: '1', gold: false, title: 'Place your document',  desc: 'Face-down on the scanner glass, close the lid.' },
  { n: '2', gold: false, title: 'Tap Start Scan',       desc: 'The scanner will digitize your document.' },
  { n: '3', gold: true,  title: 'Set Print Options',    desc: 'Choose copies, orientation and paper size.' },
  { n: '4', gold: true,  title: 'Pay & Print',          desc: 'Insert payment and collect your photocopy.' },
];

export default function PhotocopyScreen({ navigation, appState, updateAppState }: Props) {
  const [scanState, setScanState] = useState<ScanState>('idle');
  const [stage, setStage]         = useState('');
  const [progress, setProgress]   = useState(0);

  // Floating scanner icon animation
  const floatAnim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(floatAnim, { toValue: -8, duration: 1500, useNativeDriver: true }),
        Animated.timing(floatAnim, { toValue: 0,  duration: 1500, useNativeDriver: true }),
      ])
    ).start();
  }, []);

  const startScan = async () => {
    setScanState('scanning');
    setProgress(0);
    try {
      const printerConfig = await getPrinterConfig();
      if (!printerConfig) {
        setScanState('error');
        Alert.alert('No Scanner Configured', 'Ask an admin to set up the printer/scanner in Admin → Printer.');
        return;
      }

      setStage('Connecting to scanner...');
      setProgress(10);

      const progressTimer = setInterval(() => {
        setProgress(p => {
          if (p >= 90) { clearInterval(progressTimer); return 90; }
          return p + 2;
        });
      }, 1500);

      setStage('Scanning document...');
      const filePath = await UsbScanner.scanViaNetwork(printerConfig.host, 'color');

      clearInterval(progressTimer);
      setStage('Scan complete!');
      setProgress(100);
      setScanState('done');

      updateAppState({
        selectedFiles: [{
          name: `Scan_${Date.now()}.jpg`,
          uri:  filePath,
          size: 0,
          type: 'image/jpeg',
        }],
      });

      await new Promise(r => setTimeout(r, 600));
      navigation.navigate('PrintOptions');
    } catch (err: any) {
      setScanState('error');
      Alert.alert('Scan Failed', err?.message ?? 'Unknown error.', [
        { text: 'Try Again', onPress: () => setScanState('idle') },
        { text: 'Go Back',   onPress: () => navigation.goBack() },
      ]);
    }
  };

  const isScanning = scanState === 'scanning';

  return (
    <SafeAreaView style={styles.screen}>
      <HexBackground />

      <TouchableOpacity style={common.backBtn} onPress={() => navigation.goBack()} disabled={isScanning}>
        <Text style={common.backBtnText}>← Back</Text>
      </TouchableOpacity>

      <View style={styles.main}>
        <Text style={styles.title}>Photocopy</Text>

        <View style={styles.body}>

          {/* ── LEFT: Scanner card ── */}
          <View style={styles.pcCard}>

            {scanState === 'idle' && (
              <>
                {/* Floating icon */}
                <Animated.Text style={[styles.scannerIcon, { transform: [{ translateY: floatAnim }] }]}>
                  🖨️
                </Animated.Text>

                <Text style={styles.pcInstr}>Place document on scanner glass</Text>
                <Text style={styles.pcSub}>
                  Position your document face-down and close the lid
                </Text>

                <TouchableOpacity style={styles.scanBtn} onPress={startScan} activeOpacity={0.85}>
                  <Text style={styles.scanBtnText}>Start Scan → Continue</Text>
                </TouchableOpacity>
              </>
            )}

            {isScanning && (
              <>
                <ActivityIndicator size="large" color={T.navy} style={{ marginBottom: 12 }} />
                <Text style={styles.progressStage}>{stage}</Text>
                <View style={styles.progressBg}>
                  <View style={[styles.progressFill, { width: `${progress}%` as any }]} />
                </View>
                <Text style={styles.progressPct}>{progress}%</Text>
                <Text style={styles.progressHint}>Do not lift the document or move the printer.</Text>
              </>
            )}

            {scanState === 'done' && (
              <>
                <Text style={styles.doneIcon}>✅</Text>
                <Text style={styles.doneTxt}>Scan Complete!</Text>
                <Text style={styles.doneHint}>Opening print options…</Text>
                <ActivityIndicator color={T.success} style={{ marginTop: 12 }} />
              </>
            )}
          </View>

          {/* ── RIGHT: How It Works card ── */}
          <View style={[styles.pcCard, styles.howCard]}>
            <Text style={styles.howTitle}>How It Works</Text>

            {HOW_STEPS.map(step => (
              <View key={step.n} style={styles.howStep}>
                <View style={[styles.hsNum, step.gold && styles.hsNumGold]}>
                  <Text style={[styles.hsNumTxt, step.gold && styles.hsNumTxtGold]}>{step.n}</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.hsTitle}>{step.title}</Text>
                  <Text style={styles.hsDesc}>{step.desc}</Text>
                </View>
              </View>
            ))}
          </View>

        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: T.bg },

  main: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 80,
    paddingBottom: 80,
    paddingTop: 52,
    gap: 18,
  },

  title: { fontSize: 26, fontWeight: '800', color: T.navy, alignSelf: 'flex-start' },

  body: {
    flexDirection: 'row',
    gap: 16,
    width: '100%',
    maxWidth: 960,
  },

  // ── Shared card ──
  pcCard: {
    flex: 1,
    backgroundColor: T.card,
    borderRadius: 24,
    padding: 28,
    paddingHorizontal: 32,
    alignItems: 'center',
    gap: 14,
    ...shadow,
  },

  // ── Left: scanner ──
  scannerIcon: {
    fontSize: 58,
  },
  pcInstr: {
    fontSize: 17,
    fontWeight: '700',
    color: T.navy,
    textAlign: 'center',
  },
  pcSub: {
    fontSize: 12,
    color: T.muted,
    textAlign: 'center',
  },
  scanBtn: {
    width: '100%',
    backgroundColor: T.navy,
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 4,
  },
  scanBtnText: { color: '#fff', fontSize: 15, fontWeight: '700' },

  // Scanning progress
  progressStage: { fontSize: 15, color: T.navy, fontWeight: '600' },
  progressBg: {
    width: '100%',
    height: 8,
    backgroundColor: 'rgba(26,42,108,0.1)',
    borderRadius: 4,
    overflow: 'hidden',
  },
  progressFill: { height: '100%', borderRadius: 4, backgroundColor: T.navy },
  progressPct:  { fontSize: 13, color: T.muted },
  progressHint: { fontSize: 12, color: T.muted, textAlign: 'center' },

  // Done state
  doneIcon: { fontSize: 52 },
  doneTxt:  { fontSize: 20, fontWeight: '800', color: '#16a34a' },
  doneHint: { fontSize: 13, color: T.muted },

  // ── Right: How It Works ──
  howCard: { alignItems: 'flex-start', gap: 18 },
  howTitle: { fontSize: 16, fontWeight: '800', color: T.navy },

  howStep: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, width: '100%' },

  hsNum: {
    width: 32, height: 32, borderRadius: 16,
    backgroundColor: T.navy,
    alignItems: 'center', justifyContent: 'center',
    flexShrink: 0,
  },
  hsNumGold:    { backgroundColor: T.gold },
  hsNumTxt:     { fontSize: 14, fontWeight: '800', color: '#fff' },
  hsNumTxtGold: { color: '#1a2040' },
  hsTitle: { fontSize: 14, fontWeight: '700', color: T.navy },
  hsDesc:  { fontSize: 12, color: T.muted, marginTop: 2, lineHeight: 18 },
});
