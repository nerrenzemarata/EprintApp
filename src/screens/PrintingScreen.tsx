import React, { useEffect, useState, useRef } from 'react';
import {
  View, Text, StyleSheet, SafeAreaView,
  TouchableOpacity, Animated, AppState,
} from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RootStackParamList, AppState as TAppState } from '../types';
import { UsbPrinter } from '../../modules/usb-printer';
import * as FileSystem from 'expo-file-system';
import { T, shadow } from '../theme';
import HexBackground from '../components/HexBackground';
import StepBar from '../components/StepBar';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'Printing'>;
  appState: TAppState;
};

const PRINTER_IP = '192.168.0.103';
const NAVY = '#1a2a6c';
const GOLD = '#f0b429';

const STAGES = [
  { until: 30,  label: 'Preparing documents…' },
  { until: 65,  label: 'Processing document…' },
  { until: 90,  label: 'Printing…' },
  { until: 100, label: 'Finishing…' },
];

export default function PrintingScreen({ navigation, appState }: Props) {
  const [phase, setPhase]     = useState<'checking' | 'setup' | 'printing' | 'done' | 'error'>('checking');
  const [errorMsg, setErrorMsg] = useState('');
  const [displayPct, setDisplayPct] = useState(0);

  const progressAnim = useRef(new Animated.Value(0)).current;
  const bounceAnim   = useRef(new Animated.Value(0)).current;
  const dot1Anim     = useRef(new Animated.Value(0)).current;
  const dot2Anim     = useRef(new Animated.Value(0)).current;
  const dot3Anim     = useRef(new Animated.Value(0)).current;
  const appStateRef  = useRef(AppState.currentState);

  const file = appState.selectedFiles[0];

  // Bounce the printer icon
  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(bounceAnim, { toValue: -8, duration: 750, useNativeDriver: true }),
        Animated.timing(bounceAnim, { toValue: 0,  duration: 750, useNativeDriver: true }),
      ])
    ).start();
  }, []);

  // Three pulsing dots with staggered delays
  useEffect(() => {
    const makeDot = (anim: Animated.Value, delay: number) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(delay),
          Animated.timing(anim, { toValue: 1, duration: 600, useNativeDriver: true }),
          Animated.timing(anim, { toValue: 0.2, duration: 600, useNativeDriver: true }),
        ])
      );
    const a1 = makeDot(dot1Anim, 0);
    const a2 = makeDot(dot2Anim, 200);
    const a3 = makeDot(dot3Anim, 400);
    a1.start(); a2.start(); a3.start();
    return () => { a1.stop(); a2.stop(); a3.stop(); };
  }, []);

  // Keep displayPct in sync
  useEffect(() => {
    const id = progressAnim.addListener(({ value }) => setDisplayPct(Math.round(value)));
    return () => progressAnim.removeListener(id);
  }, []);

  // Animate to 85% while printing
  useEffect(() => {
    if (phase !== 'printing') return;
    Animated.timing(progressAnim, {
      toValue: 85,
      duration: 14000,
      useNativeDriver: false,
    }).start();
  }, [phase]);

  // When done: rush to 100% then navigate
  useEffect(() => {
    if (phase !== 'done') return;
    Animated.timing(progressAnim, {
      toValue: 100,
      duration: 600,
      useNativeDriver: false,
    }).start(() => {
      navigation.navigate('Completed');
    });
  }, [phase]);

  // Re-check when user returns from Accessibility Settings
  useEffect(() => {
    const sub = AppState.addEventListener('change', async (nextState) => {
      if (appStateRef.current === 'background' && nextState === 'active' && phase === 'setup') {
        checkAndPrint();
      }
      appStateRef.current = nextState;
    });
    return () => sub.remove();
  }, [phase]);

  useEffect(() => { checkAndPrint(); }, []);

  const checkAndPrint = async () => {
    setPhase('checking');
    try {
      const enabled = await UsbPrinter.isAutoClickEnabled();
      if (!enabled) { setPhase('setup'); return; }
      await doPrint();
    } catch {
      await doPrint();
    }
  };

  const doPrint = async () => {
    const files = appState.selectedFiles;
    if (files.length === 0) { navigation.goBack(); return; }

    setPhase('printing');
    try {
      const copies = appState.printOptions.copies;
      for (const f of files) {
        const mime = f.type.toLowerCase();
        if (mime !== 'application/pdf' && !mime.startsWith('image/')) continue;
        await UsbPrinter.printViaNetwork(PRINTER_IP, f.uri, mime, {
          copies,
          pageIndices: appState.printOptions.selectedPages,
          color:       appState.printOptions.color,
          orientation: appState.printOptions.orientation,
          fitToPage:   appState.printOptions.fitToPage ?? true,
        });
      }
      await new Promise(r => setTimeout(r, 3000));
      setPhase('done');

      for (const f of files) {
        if (f.uri.startsWith('file://')) {
          try { await FileSystem.deleteAsync(f.uri, { idempotent: true }); } catch {}
        }
      }
    } catch (err: any) {
      setErrorMsg(err?.message ?? 'Unknown error');
      setPhase('error');
    }
  };

  const stageLabel = STAGES.find(s => displayPct <= s.until)?.label ?? 'Finishing…';

  // ── Setup screen ────────────────────────────────────────────────────
  if (phase === 'setup') {
    return (
      <SafeAreaView style={styles.screen}>
        <HexBackground />
        <View style={styles.center}>
          <View style={styles.setupCard}>
            <Text style={styles.setupIcon}>⚙️</Text>
            <Text style={styles.setupTitle}>One-Time Setup Required</Text>
            <Text style={styles.setupBody}>
              To print without any dialogs, enable{' '}
              <Text style={styles.bold}>EPrint Auto Print</Text>{' '}
              in Android Accessibility Settings.{'\n\n'}
              This only needs to be done once.
            </Text>
            <View style={styles.steps}>
              <SetupStep n={1} text='Tap "Open Settings" below' />
              <SetupStep n={2} text='Tap "Installed Services" or "Downloaded Apps"' />
              <SetupStep n={3} text='Tap "EPrint Auto Print" → turn it ON' />
              <SetupStep n={4} text='Come back to this app' />
            </View>
            <TouchableOpacity style={styles.setupBtn} onPress={() => UsbPrinter.openAutoClickSettings()}>
              <Text style={styles.setupBtnText}>Open Accessibility Settings →</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.skipBtn} onPress={doPrint}>
              <Text style={styles.skipBtnText}>Skip — I'll tap Print manually</Text>
            </TouchableOpacity>
          </View>
        </View>
        <StepBar active={4} />
      </SafeAreaView>
    );
  }

  // ── Error screen ────────────────────────────────────────────────────
  if (phase === 'error') {
    return (
      <SafeAreaView style={styles.screen}>
        <HexBackground />
        <View style={styles.center}>
          <View style={styles.setupCard}>
            <Text style={{ fontSize: 56 }}>❌</Text>
            <Text style={styles.errorTitle}>Print Failed</Text>
            <Text style={styles.errorMsg}>{errorMsg}</Text>
            <TouchableOpacity style={styles.setupBtn} onPress={checkAndPrint}>
              <Text style={styles.setupBtnText}>Try Again</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.skipBtn} onPress={() => navigation.goBack()}>
              <Text style={styles.skipBtnText}>← Go Back</Text>
            </TouchableOpacity>
          </View>
        </View>
        <StepBar active={4} />
      </SafeAreaView>
    );
  }

  // ── Checking / Printing / Done ──────────────────────────────────────
  return (
    <SafeAreaView style={styles.screen}>
      <HexBackground />

      <View style={styles.center}>
        <View style={styles.prCard}>

          {/* Gold glow accent */}
          <View style={styles.glowAccent} pointerEvents="none" />

          {/* Bouncing printer icon */}
          <Animated.Text style={[styles.prIcon, { transform: [{ translateY: bounceAnim }] }]}>
            🖨️
          </Animated.Text>

          {/* Three pulsing dots */}
          <View style={styles.dotsRow}>
            {[dot1Anim, dot2Anim, dot3Anim].map((anim, i) => (
              <Animated.View
                key={i}
                style={[styles.dot, { opacity: anim, transform: [{ scale: anim.interpolate({ inputRange: [0.2, 1], outputRange: [0.8, 1] }) }] }]}
              />
            ))}
          </View>

          {/* Title */}
          <Text style={styles.prTitle}>
            {phase === 'checking' ? 'Preparing…' : 'Printing'}
          </Text>

          {/* Status */}
          <Text style={styles.prStatus}>
            {phase === 'checking' ? 'Checking printer…' : stageLabel}
          </Text>

          {(phase === 'printing' || phase === 'done') && (
            <>
              {/* Progress bar — navy fill with gold tip */}
              <View style={styles.prProgBg}>
                <Animated.View
                  style={[
                    styles.prProgFill,
                    {
                      width: progressAnim.interpolate({
                        inputRange: [0, 100],
                        outputRange: ['0%', '100%'],
                      }),
                    },
                  ]}
                >
                  {/* Gold accent strip at the right edge of the fill */}
                  <View style={styles.prProgGoldTip} />
                </Animated.View>
              </View>

              {/* Percentage */}
              <Text style={styles.prPct}>{displayPct}%</Text>

              {/* File info row */}
              {file && (
                <View style={styles.prFileInfo}>
                  <Text style={{ fontSize: 16 }}>📄</Text>
                  <Text style={styles.prFname} numberOfLines={1}>{file.name}</Text>
                  <Text style={styles.prFileCount}>
                    File 1 of {appState.selectedFiles.length}
                  </Text>
                </View>
              )}

              {/* Hint */}
              <Text style={styles.prHint}>
                Please wait while we print your documents · Do not remove your USB drive
              </Text>
            </>
          )}
        </View>
      </View>

      <StepBar active={4} />
    </SafeAreaView>
  );
}

function SetupStep({ n, text }: { n: number; text: string }) {
  return (
    <View style={styles.stepRow}>
      <View style={styles.stepNum}>
        <Text style={styles.stepNumText}>{n}</Text>
      </View>
      <Text style={styles.stepText}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: T.bg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 80, paddingBottom: 80, paddingTop: 60 },

  // ── Print card (prototype .pr-card) ──
  prCard: {
    backgroundColor: T.card,
    borderRadius: 24,
    paddingVertical: 48,
    paddingHorizontal: 60,
    alignItems: 'center',
    gap: 20,
    width: '100%',
    maxWidth: 700,
    overflow: 'hidden',
    ...shadow,
  },

  // Gold glow top-left accent (simulates ::before radial gradient)
  glowAccent: {
    position: 'absolute',
    top: -50,
    left: -50,
    width: 220,
    height: 220,
    borderRadius: 110,
    backgroundColor: 'rgba(240,180,41,0.18)',
  },

  prIcon:   { fontSize: 60, zIndex: 1 },

  dotsRow: { flexDirection: 'row', gap: 5, zIndex: 1 },
  dot: {
    width: 8, height: 8, borderRadius: 4,
    backgroundColor: NAVY,
  },

  prTitle:  { fontSize: 28, fontWeight: '800', color: NAVY, zIndex: 1 },
  prStatus: { fontSize: 14, color: '#6b7a99', zIndex: 1 },

  prProgBg: {
    width: '100%',
    height: 10,
    borderRadius: 5,
    backgroundColor: 'rgba(26,42,108,0.1)',
    overflow: 'hidden',
    zIndex: 1,
  },
  prProgFill: {
    height: '100%',
    borderRadius: 5,
    backgroundColor: NAVY,
    overflow: 'hidden',
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  prProgGoldTip: {
    position: 'absolute',
    right: 0,
    top: 0,
    bottom: 0,
    width: 18,
    backgroundColor: GOLD,
    borderRadius: 5,
  },

  prPct: { fontSize: 14, fontWeight: '700', color: NAVY, zIndex: 1 },

  prFileInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: 'rgba(26,42,108,0.05)',
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 18,
    width: '100%',
    zIndex: 1,
  },
  prFname:     { fontSize: 14, fontWeight: '700', color: NAVY, flex: 1 },
  prFileCount: { fontSize: 12, color: '#6b7a99' },

  prHint: { fontSize: 12, color: '#6b7a99', textAlign: 'center', zIndex: 1 },

  // ── Setup card ──
  setupCard: {
    backgroundColor: T.card,
    borderRadius: 24,
    padding: 32,
    width: '100%',
    maxWidth: 500,
    alignItems: 'center',
    gap: 14,
    ...shadow,
  },
  setupIcon:  { fontSize: 48 },
  setupTitle: { fontSize: 20, fontWeight: '800', color: NAVY, textAlign: 'center' },
  setupBody:  { fontSize: 13, color: '#6b7a99', textAlign: 'center', lineHeight: 20 },
  bold:       { fontWeight: '800', color: NAVY },

  steps:   { width: '100%', gap: 8 },
  stepRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  stepNum: {
    width: 26, height: 26, borderRadius: 13,
    backgroundColor: NAVY, alignItems: 'center', justifyContent: 'center',
  },
  stepNumText: { color: '#fff', fontSize: 12, fontWeight: '800' },
  stepText:    { fontSize: 13, color: NAVY, flex: 1, fontWeight: '500' },

  setupBtn:     { width: '100%', backgroundColor: NAVY, borderRadius: 14, paddingVertical: 14, alignItems: 'center' },
  setupBtnText: { color: '#fff', fontSize: 15, fontWeight: '800' },
  skipBtn:      { paddingVertical: 4 },
  skipBtnText:  { fontSize: 13, color: '#6b7a99', fontWeight: '600' },

  errorTitle: { fontSize: 20, fontWeight: '800', color: '#dc2626', textAlign: 'center' },
  errorMsg:   { fontSize: 13, color: '#6b7a99', textAlign: 'center', lineHeight: 20 },
});
