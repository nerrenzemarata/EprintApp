import React, { useEffect, useState, useRef } from 'react';
import {
  View, Text, StyleSheet, SafeAreaView,
  TouchableOpacity, Animated,
} from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RootStackParamList, AppState as TAppState } from '../types';
import { UsbPrinter } from '../../modules/usb-printer';
import * as FileSystem from 'expo-file-system';
import { T, shadow } from '../theme';
import HexBackground from '../components/HexBackground';
import StepBar from '../components/StepBar';
import { getPrinterConfig } from '../services/printerConfig';
import { createVoucher, setSetting, getSetting } from '../database';
import { alertPrinterJam, alertOutOfPaper } from '../services/smsAlerts';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'Printing'>;
  appState: TAppState;
};

const NAVY = '#1a2a6c';
const GOLD = '#f0b429';

const STAGES = [
  { until: 30,  label: 'Preparing documents…' },
  { until: 65,  label: 'Processing document…' },
  { until: 90,  label: 'Printing…' },
  { until: 100, label: 'Finishing…' },
];

export default function PrintingScreen({ navigation, appState }: Props) {
  const [phase, setPhase]     = useState<'checking' | 'printing' | 'done' | 'error' | 'jam'>('checking');
  const [errorMsg, setErrorMsg] = useState('');
  const [displayPct, setDisplayPct] = useState(0);
  const [printedCopies, setPrintedCopies] = useState(0);
  const [refundVoucher, setRefundVoucher] = useState('');
  const [problemType, setProblemType] = useState<'jam' | 'paper'>('jam');

  // Change-voucher reminder — shown as a non-blocking overlay for at least 8s
  // so the customer has real time to read/note the code, WITHOUT delaying the
  // actual print job (which starts immediately via doPrint() below regardless
  // of this). Previously this hold lived on PaymentScreen and gated printing
  // itself — moved here so printing is never blocked by it.
  const hasChangeVoucher = appState.voucherSource === 'change' && !!appState.voucherCode && (appState.voucherAmount ?? 0) > 0;
  const [showVoucherReminder, setShowVoucherReminder] = useState(hasChangeVoucher);
  useEffect(() => {
    if (!hasChangeVoucher) return;
    const t = setTimeout(() => setShowVoucherReminder(false), 8000);
    return () => clearTimeout(t);
  }, []);

  const progressAnim = useRef(new Animated.Value(0)).current;
  const bounceAnim   = useRef(new Animated.Value(0)).current;
  const dot1Anim     = useRef(new Animated.Value(0)).current;
  const dot2Anim     = useRef(new Animated.Value(0)).current;
  const dot3Anim     = useRef(new Animated.Value(0)).current;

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

  // Real per-copy progress from the native print job — each event means a
  // copy has actually finished sending to the printer, not a timed estimate.
  useEffect(() => {
    const sub = UsbPrinter.onPrintProgress(e => setPrintedCopies(e.copy));
    return () => sub.remove();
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

  // When done: rush to 100% then navigate — to the survey if it's enabled,
  // straight to Completed otherwise.
  useEffect(() => {
    if (phase !== 'done') return;
    Animated.timing(progressAnim, {
      toValue: 100,
      duration: 600,
      useNativeDriver: false,
    }).start(async () => {
      const surveyEnabled = (await getSetting('survey_enabled', '1').catch(() => '1')) !== '0';
      navigation.navigate(surveyEnabled ? 'Survey' : 'Completed');
    });
  }, [phase]);

  useEffect(() => { doPrint(); }, []);

  const doPrint = async () => {
    setPhase('checking');
    setPrintedCopies(0);
    const files = appState.selectedFiles;
    if (files.length === 0) { navigation.goBack(); return; }

    const printerConfig = await getPrinterConfig();
    if (!printerConfig) {
      setErrorMsg('No printer configured. Ask an admin to set one up in Admin → Printer.');
      setPhase('error');
      return;
    }

    setPhase('printing');
    let printError: any = null;
    try {
      const copies = appState.printOptions.copies;
      for (const f of files) {
        const mime = f.type.toLowerCase();
        if (mime !== 'application/pdf' && !mime.startsWith('image/')) continue;
        await UsbPrinter.printDirect(
          printerConfig.host,
          f.uri,
          mime,
          appState.printOptions.selectedPages,
          copies,
          printerConfig.port,
          appState.printOptions.color,
        );
      }
    } catch (err: any) {
      printError = err;
    }

    // Always check printer status after attempting to print, even if the job
    // reported success — some printers only surface a jam/empty-tray mid-feed,
    // after already accepting the job. Also covers the "took too long" case:
    // a printer stuck retrying because it's jammed or out of paper eventually
    // exhausts printDirect's retry budget and throws, landing here too.
    let jammed = false;
    let outOfPaper = false;
    try {
      const status = await UsbPrinter.checkPrinterStatus(printerConfig.host, printerConfig.port);
      const reasons = status.reasons.map(r => r.toLowerCase());
      jammed = reasons.some(r => r.includes('jam'));
      outOfPaper = reasons.some(r => r.includes('empty') || r.includes('media-needed'));
    } catch (_) {
      // Status check itself failed (e.g. printer unreachable) — fall through
      // to the normal error/success handling below.
    }

    if (jammed || outOfPaper) {
      // This must never silently fail into the 'done' (success) screen below —
      // if the disable/refund itself breaks, the customer needs to know their
      // money isn't automatically accounted for, not see a false success.
      try {
        await setSetting('system_enabled', '0');
        const voucher = await createVoucher(appState.estimatedPrice, undefined, 'refund');
        setRefundVoucher(voucher.code);
        setProblemType(jammed ? 'jam' : 'paper');
        setPhase('jam');
        if (jammed) alertPrinterJam(); else alertOutOfPaper();
      } catch (e: any) {
        setErrorMsg(
          `A printer problem was detected (${jammed ? 'jam' : 'out of paper'}), but the refund could ` +
          'not be processed automatically. Please see staff for your refund — do not leave without it.'
        );
        setPhase('error');
      }
      return;
    }

    if (printError) {
      setErrorMsg(printError?.message ?? 'Unknown error');
      setPhase('error');
      return;
    }

    await new Promise(r => setTimeout(r, 3000));
    setPrintedCopies(appState.printOptions.copies);
    setPhase('done');

    for (const f of files) {
      if (f.uri.startsWith('file://')) {
        try { await FileSystem.deleteAsync(f.uri, { idempotent: true }); } catch {}
      }
    }
  };

  const stageLabel = STAGES.find(s => displayPct <= s.until)?.label ?? 'Finishing…';

  // ── Paper jam / out-of-paper screen ─────────────────────────────────────
  if (phase === 'jam') {
    const isJam = problemType === 'jam';
    return (
      <SafeAreaView style={styles.screen}>
        <HexBackground />
        <View style={styles.center}>
          <View style={styles.setupCard}>
            <Text style={{ fontSize: 56 }}>{isJam ? '🚧' : '📄'}</Text>
            <Text style={styles.errorTitle}>{isJam ? 'Paper Jam Detected' : 'Printer Out of Paper'}</Text>
            <Text style={styles.errorMsg}>
              {isJam ? 'The printer has jammed.' : 'The printer has run out of paper.'} This kiosk has been temporarily disabled until it's fixed.
              Please show this to staff:
            </Text>
            <View style={styles.changeVoucher}>
              <Text style={styles.changeTitle}>🎟️ Your Refund Voucher</Text>
              <Text style={styles.changeCode}>{refundVoucher}</Text>
              <Text style={styles.changeAmt}>₱{appState.estimatedPrice.toFixed(2)}</Text>
              <Text style={styles.changeWarn}>⚠️ Save this code for your next print!</Text>
            </View>
            <Text style={styles.jamEmailHint}>
              or you can email on this address Eprint.Support@gmail.com
            </Text>
            <TouchableOpacity style={styles.setupBtn} onPress={() => navigation.reset({ index: 0, routes: [{ name: 'Home' }] })}>
              <Text style={styles.setupBtnText}>Done</Text>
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
            <TouchableOpacity style={styles.setupBtn} onPress={doPrint}>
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
                    {appState.printOptions.copies > 1
                      ? `${printedCopies} of ${appState.printOptions.copies} Copies Printed`
                      : `${appState.printOptions.copies} Copy`}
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

      {/* Change-voucher reminder — overlays for 8s without pausing printing */}
      {showVoucherReminder && (
        <View style={styles.voucherOverlay} pointerEvents="none">
          <View style={[styles.changeVoucher, { maxWidth: 480, ...shadow }]}>
            <Text style={styles.changeTitle}>🎟️ Your Change Voucher</Text>
            <Text style={styles.changeCode}>{appState.voucherCode}</Text>
            <Text style={styles.changeAmt}>₱{(appState.voucherAmount ?? 0).toFixed(2)}</Text>
            <Text style={styles.changeWarn}>⚠️ Save this code for your next print!</Text>
          </View>
        </View>
      )}

      <StepBar active={4} />
    </SafeAreaView>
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
  setupBtn:     { width: '100%', backgroundColor: NAVY, borderRadius: 14, paddingVertical: 14, alignItems: 'center' },
  setupBtnText: { color: '#fff', fontSize: 15, fontWeight: '800' },
  skipBtn:      { paddingVertical: 4 },
  skipBtnText:  { fontSize: 13, color: '#6b7a99', fontWeight: '600' },

  errorTitle: { fontSize: 20, fontWeight: '800', color: '#dc2626', textAlign: 'center' },
  errorMsg:   { fontSize: 13, color: '#6b7a99', textAlign: 'center', lineHeight: 20 },
  voucherOverlay: {
    position: 'absolute',
    top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: 'rgba(26,42,108,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 60,
  },
  changeVoucher: {
    backgroundColor: T.bg,
    borderRadius: 10,
    padding: 8,
    alignItems: 'center',
    width: '100%',
    gap: 2,
    borderWidth: 1.5,
    borderColor: T.gold,
  },
  changeTitle: { fontSize: 20, fontWeight: '700', color: T.navy },
  changeCode:  { fontSize: 40, fontWeight: '800', color: T.navy, letterSpacing: 1.5 },
  changeAmt:   { fontSize: 20, fontWeight: '700', color: T.success },
  changeWarn:  { fontSize: 15, color: T.danger, textAlign: 'center' },
  jamEmailHint: {
    fontSize: 12, color: '#6b7a99', textAlign: 'center', fontWeight: '600',
  },
});
