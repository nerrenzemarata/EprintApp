import React, { useState, useEffect, useRef } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, SafeAreaView,
  ScrollView, ActivityIndicator, Animated,
} from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RootStackParamList, AppState } from '../types';
import { createSubscription, SUBSCRIPTION_PLANS, PlanKey } from '../database';
import {
  connectToESP32, enableAcceptors, disableAcceptors,
  getPaymentBalance, resetPaymentBalance,
} from '../bluetooth/ESP32Service';
import { startGCashListener, stopGCashListener } from '../gcash/GCashSMSService';
import { shadow, common } from '../theme';
import HexBackground from '../components/HexBackground';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'Subscription'>;
  appState: AppState;
};

type PayMethod = 'cash' | 'gcash';
type Stage = 'idle' | 'inserting' | 'waiting_gcash' | 'complete';

const BG   = '#f0f1f5';
const DARK = '#111827';
const MUTED = '#6b7280';
const BORDER = '#e5e7eb';

const PLAN_FEATURES: Record<string, string[]> = {
  standard: [
    '30 B&W copies included',
    '30 Color copies included',
    'Permanent file storage',
    'Private account & password',
    'Public/Private file control',
  ],
  pro: [
    '50 B&W copies included',
    '50 Color copies included',
    'Everything in Standard',
    'Permanent file storage',
    'Private account & password',
    'Public/Private file control',
  ],
  enterprise: [
    '100 B&W copies included',
    '150 Color copies included',
    'Everything in EPrint Pro',
    'Permanent file storage',
    'Priority file access',
    'Public/Private file control',
  ],
};

const PLAN_ICONS: Record<string, string> = {
  standard:   '🖨️',
  pro:        '⚡',
  enterprise: '🏢',
};

export default function SubscriptionScreen({ navigation, appState }: Props) {
  const [selectedPlan, setSelectedPlan] = useState<PlanKey | null>(null);
  const [payMethod, setPayMethod]       = useState<PayMethod>('cash');
  const [stage, setStage]               = useState<Stage>('idle');
  const [cashInserted, setCashInserted] = useState(0);
  const [esp32Connected, setEsp32Connected] = useState(false);
  const [credentials, setCredentials]   = useState<{ accountId: string; password: string; plan: string } | null>(null);
  const progressAnim = useRef(new Animated.Value(0)).current;
  const balanceInterval = useRef<ReturnType<typeof setInterval> | null>(null);

  const plan = selectedPlan ? SUBSCRIPTION_PLANS.find(p => p.key === selectedPlan)! : null;

  useEffect(() => {
    connectToESP32().then(setEsp32Connected);
    return () => { cleanupPayment(); };
  }, []);

  useEffect(() => {
    if (stage === 'inserting') cancelCash();
    progressAnim.setValue(0);
    setCashInserted(0);
  }, [selectedPlan]);

  const cleanupPayment = () => {
    if (balanceInterval.current) { clearInterval(balanceInterval.current); balanceInterval.current = null; }
    disableAcceptors();
    stopGCashListener();
  };

  const progressPct = plan
    ? Math.min(100, Math.round((cashInserted / plan.price) * 100))
    : 0;

  useEffect(() => {
    Animated.timing(progressAnim, { toValue: progressPct / 100, duration: 300, useNativeDriver: false }).start();
  }, [progressPct]);

  const handlePaymentComplete = async () => {
    if (!selectedPlan) return;
    cleanupPayment();
    const creds = await createSubscription(selectedPlan);
    setCredentials(creds);
    setStage('complete');
  };

  const startCash = () => {
    if (!plan) return;
    setStage('inserting');
    setCashInserted(0);
    resetPaymentBalance();
    enableAcceptors();
    balanceInterval.current = setInterval(() => {
      const bal = getPaymentBalance();
      setCashInserted(bal);
      if (bal >= plan.price) {
        clearInterval(balanceInterval.current!);
        balanceInterval.current = null;
        disableAcceptors();
        handlePaymentComplete();
      }
    }, 500);
  };

  const cancelCash = () => {
    if (balanceInterval.current) { clearInterval(balanceInterval.current); balanceInterval.current = null; }
    disableAcceptors();
    resetPaymentBalance();
    setCashInserted(0);
    setStage('idle');
  };

  const startGCash = () => {
    if (!plan) return;
    setStage('waiting_gcash');
    startGCashListener((amount) => {
      if (amount >= plan.price) {
        stopGCashListener();
        handlePaymentComplete();
      }
    });
  };

  const cancelGCash = () => {
    stopGCashListener();
    setStage('idle');
  };

  // ── Credentials screen ──────────────────────────────────────────────────────
  if (stage === 'complete' && credentials) {
    const activePlan = SUBSCRIPTION_PLANS.find(p => p.name === credentials.plan) ?? SUBSCRIPTION_PLANS[0];
    return (
      <SafeAreaView style={[styles.screen, { backgroundColor: BG }]}>
        <HexBackground />
        <View style={styles.credWrap}>
          <View style={styles.credCard}>
            <Text style={styles.credIcon}>{PLAN_ICONS[activePlan.key]}</Text>
            <Text style={styles.credPlan}>{activePlan.name}</Text>
            <Text style={styles.credTitle}>Subscription Active!</Text>
            <Text style={styles.credSub}>Save these credentials — you will not see them again.</Text>

            <View style={styles.copiesRow}>
              <View style={styles.copyBox}>
                <Text style={styles.copyNum}>{activePlan.bw}</Text>
                <Text style={styles.copyLbl}>B&W Copies</Text>
              </View>
              <View style={styles.copyDivider} />
              <View style={styles.copyBox}>
                <Text style={[styles.copyNum, { color: '#d97706' }]}>{activePlan.color}</Text>
                <Text style={styles.copyLbl}>Color Copies</Text>
              </View>
              <View style={styles.copyDivider} />
              <View style={styles.copyBox}>
                <Text style={styles.copyNum}>{activePlan.total}</Text>
                <Text style={styles.copyLbl}>Total</Text>
              </View>
            </View>

            <View style={styles.credBox}>
              <Text style={styles.credLabel}>ACCOUNT ID</Text>
              <Text style={styles.credValue}>{credentials.accountId}</Text>
            </View>
            <View style={styles.credBox}>
              <Text style={styles.credLabel}>PASSWORD</Text>
              <Text style={styles.credValue}>{credentials.password}</Text>
            </View>

            <View style={styles.warnBox}>
              <Text style={styles.warnText}>⚠️ Write these down now. This is the only time they will be shown.</Text>
            </View>

            <TouchableOpacity style={styles.continueBtn} onPress={() => navigation.navigate('Templates')}>
              <Text style={styles.continueBtnText}>Go to My Templates →</Text>
            </TouchableOpacity>
          </View>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: BG }]}>
      <HexBackground />

      <TouchableOpacity style={common.backBtn} onPress={() => navigation.goBack()}>
        <Text style={common.backBtnText}>← Back</Text>
      </TouchableOpacity>

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        <Text style={styles.pageTitle}>Choose Your Plan</Text>
        <Text style={styles.pageSub}>One-time payment · Permanent template storage included in all plans</Text>

        {/* ── Three plan cards ── */}
        <View style={styles.cardsRow}>
          {SUBSCRIPTION_PLANS.map((p, idx) => {
            const isSelected = selectedPlan === p.key;
            const isPro = p.key === 'pro';

            return (
              <View key={p.key} style={[styles.planCard, isSelected && styles.planCardSelected]}>
                {isPro && (
                  <View style={styles.popularBadge}>
                    <Text style={styles.popularText}>Most Popular</Text>
                  </View>
                )}

                {/* Icon */}
                <Text style={styles.planIcon}>{PLAN_ICONS[p.key]}</Text>

                {/* Name + tagline */}
                <Text style={styles.planName}>{p.name}</Text>
                <Text style={styles.planTagline}>{p.tagline}</Text>

                {/* Price */}
                <View style={styles.priceRow}>
                  <Text style={styles.priceCurrency}>₱</Text>
                  <Text style={styles.priceAmount}>{p.price.toLocaleString()}</Text>
                  <Text style={styles.priceLabel}>{'  '}one-time</Text>
                </View>

                {/* CTA */}
                <TouchableOpacity
                  style={[
                    styles.ctaBtn,
                    isSelected ? styles.ctaBtnSelected : styles.ctaBtnDefault,
                  ]}
                  onPress={() => {
                    if (stage !== 'idle') return;
                    setSelectedPlan(p.key);
                  }}
                  activeOpacity={0.85}
                >
                  <Text style={[styles.ctaBtnText, isSelected && styles.ctaBtnTextSelected]}>
                    {isSelected ? '✓ Selected' : `Get ${p.name}`}
                  </Text>
                </TouchableOpacity>

                {/* Divider */}
                <View style={styles.featureDivider} />

                {/* Features */}
                {idx > 0 && (
                  <Text style={styles.featureHeader}>
                    {idx === 1 ? 'Includes:' : 'Everything in EPrint Pro, plus:'}
                  </Text>
                )}
                {PLAN_FEATURES[p.key].map((feat, fi) => (
                  <View key={fi} style={styles.featureRow}>
                    <Text style={styles.featureCheck}>✓</Text>
                    <Text style={styles.featureText}>{feat}</Text>
                  </View>
                ))}
              </View>
            );
          })}
        </View>

        {/* ── Payment section (shown after selecting a plan) ── */}
        {selectedPlan && plan && (
          <View style={styles.payCard}>
            <View style={styles.payHeader}>
              <Text style={styles.payTitle}>Payment for {plan.name}</Text>
              <Text style={styles.payPrice}>₱{plan.price.toLocaleString()}</Text>
            </View>

            {/* Method tabs */}
            <View style={styles.tabs}>
              <TouchableOpacity
                style={[styles.tab, payMethod === 'cash' && styles.tabActive]}
                onPress={() => setPayMethod('cash')}
                disabled={stage !== 'idle'}
              >
                <Text style={[styles.tabText, payMethod === 'cash' && styles.tabTextActive]}>💵 Bills / Coins</Text>
              </TouchableOpacity>
              <View style={[styles.tab, styles.tabDisabled]}>
                <Text style={[styles.tabText, styles.tabTextDisabled]}>📱 GCash</Text>
                <Text style={styles.tabOfflineTag}>Offline</Text>
              </View>
            </View>

            {/* Cash */}
            {payMethod === 'cash' && (
              <View style={styles.methodSection}>
                <View style={styles.esp32Row}>
                  <Text style={esp32Connected ? styles.connOk : styles.connErr}>
                    {esp32Connected ? '🟢 Payment terminal connected' : '🔴 Terminal not connected'}
                  </Text>
                  <TouchableOpacity onPress={() => connectToESP32().then(setEsp32Connected)}>
                    <Text style={styles.retryLink}>Retry</Text>
                  </TouchableOpacity>
                </View>
                {stage === 'inserting' && (
                  <>
                    <View style={styles.progressTrack}>
                      <Animated.View style={[styles.progressFill, {
                        width: progressAnim.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }),
                      }]} />
                    </View>
                    <Text style={styles.progressTxt}>₱{cashInserted.toFixed(2)} / ₱{plan.price.toLocaleString()} inserted</Text>
                    <TouchableOpacity style={styles.cancelBtn} onPress={cancelCash}>
                      <Text style={styles.cancelBtnText}>Cancel</Text>
                    </TouchableOpacity>
                  </>
                )}
                {stage === 'idle' && (
                  <TouchableOpacity
                    style={[styles.payBtn, !esp32Connected && { opacity: 0.4 }]}
                    onPress={startCash}
                    disabled={!esp32Connected}
                  >
                    <Text style={styles.payBtnText}>Insert ₱{plan.price.toLocaleString()} Cash</Text>
                  </TouchableOpacity>
                )}
              </View>
            )}

            {/* GCash */}
            {payMethod === 'gcash' && (
              <View style={styles.methodSection}>
                <View style={styles.gcashInfo}>
                  <Text style={styles.gcashInfoText}>
                    Send ₱{plan.price.toLocaleString()} via GCash. SMS confirmation is detected automatically.
                  </Text>
                </View>
                {stage === 'waiting_gcash' && (
                  <>
                    <ActivityIndicator color={DARK} style={{ marginTop: 8 }} />
                    <Text style={styles.progressTxt}>Waiting for GCash SMS...</Text>
                    <TouchableOpacity style={styles.cancelBtn} onPress={cancelGCash}>
                      <Text style={styles.cancelBtnText}>Cancel</Text>
                    </TouchableOpacity>
                  </>
                )}
                {stage === 'idle' && (
                  <TouchableOpacity style={styles.payBtn} onPress={startGCash}>
                    <Text style={styles.payBtnText}>I've Sent ₱{plan.price.toLocaleString()}</Text>
                  </TouchableOpacity>
                )}
              </View>
            )}
          </View>
        )}

        <Text style={styles.footNote}>
          Already have an account?{'  '}
          <Text style={styles.footLink} onPress={() => navigation.navigate('Templates')}>
            Login from My Templates
          </Text>
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },

  scrollContent: {
    paddingHorizontal: 32,
    paddingTop: 60,
    paddingBottom: 40,
    gap: 24,
    alignItems: 'center',
  },

  pageTitle: { fontSize: 28, fontWeight: '800', color: DARK, textAlign: 'center' },
  pageSub:   { fontSize: 13, color: MUTED, textAlign: 'center', marginTop: -12 },

  // ── Plan cards ──
  cardsRow: {
    flexDirection: 'row',
    gap: 14,
    width: '100%',
    maxWidth: 960,
    alignItems: 'flex-start',
  },
  planCard: {
    flex: 1,
    backgroundColor: '#fff',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: BORDER,
    padding: 24,
    gap: 10,
    ...shadow,
  },
  planCardSelected: {
    borderColor: DARK,
    borderWidth: 2,
  },

  popularBadge: {
    alignSelf: 'flex-start',
    backgroundColor: '#f0f1f5',
    borderRadius: 20,
    paddingHorizontal: 12,
    paddingVertical: 4,
    marginBottom: 4,
  },
  popularText: { fontSize: 11, fontWeight: '700', color: DARK },

  planIcon:    { fontSize: 36 },
  planName:    { fontSize: 22, fontWeight: '700', color: DARK },
  planTagline: { fontSize: 13, color: MUTED, marginTop: -4 },

  priceRow: { flexDirection: 'row', alignItems: 'flex-end', marginTop: 4 },
  priceCurrency: { fontSize: 22, fontWeight: '700', color: DARK, paddingBottom: 4 },
  priceAmount:   { fontSize: 44, fontWeight: '800', color: DARK, lineHeight: 48 },
  priceLabel:    { fontSize: 12, color: MUTED, paddingBottom: 8 },

  ctaBtn: {
    borderRadius: 10,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 4,
    borderWidth: 1.5,
  },
  ctaBtnDefault: {
    backgroundColor: '#fff',
    borderColor: BORDER,
  },
  ctaBtnSelected: {
    backgroundColor: DARK,
    borderColor: DARK,
  },
  ctaBtnText:         { fontSize: 14, fontWeight: '700', color: DARK },
  ctaBtnTextSelected: { color: '#fff' },

  featureDivider: { height: 1, backgroundColor: BORDER, marginVertical: 4 },
  featureHeader:  { fontSize: 12, fontWeight: '700', color: DARK, marginBottom: 2 },
  featureRow:     { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  featureCheck:   { fontSize: 12, color: '#16a34a', fontWeight: '700', marginTop: 1 },
  featureText:    { fontSize: 12, color: MUTED, flex: 1, lineHeight: 18 },

  // ── Payment card ──
  payCard: {
    backgroundColor: '#fff',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: BORDER,
    padding: 24,
    width: '100%',
    maxWidth: 600,
    gap: 16,
    ...shadow,
  },
  payHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  payTitle: { fontSize: 16, fontWeight: '800', color: DARK },
  payPrice: { fontSize: 22, fontWeight: '800', color: DARK },

  tabs:          { flexDirection: 'row', gap: 8 },
  tab:           { flex: 1, paddingVertical: 10, borderRadius: 10, borderWidth: 1.5, borderColor: BORDER, alignItems: 'center' },
  tabActive:     { backgroundColor: DARK, borderColor: DARK },
  tabText:       { fontSize: 13, fontWeight: '700', color: MUTED },
  tabTextActive: { color: '#fff' },
  tabDisabled:     { opacity: 0.5 },
  tabTextDisabled: { color: MUTED },
  tabOfflineTag: { fontSize: 9, fontWeight: '800', color: '#ef4444', letterSpacing: 0.5, textTransform: 'uppercase' },

  methodSection: { gap: 12 },
  esp32Row:  { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  connOk:    { fontSize: 12, fontWeight: '700', color: '#16a34a' },
  connErr:   { fontSize: 12, fontWeight: '700', color: '#dc2626' },
  retryLink: { fontSize: 12, fontWeight: '700', color: DARK, textDecorationLine: 'underline' },
  progressTrack: { height: 10, backgroundColor: '#f3f4f6', borderRadius: 5, overflow: 'hidden' },
  progressFill:  { height: '100%', backgroundColor: DARK, borderRadius: 5 },
  progressTxt:   { fontSize: 13, fontWeight: '700', color: DARK, textAlign: 'center' },
  payBtn:        { backgroundColor: DARK, borderRadius: 10, paddingVertical: 14, alignItems: 'center' },
  payBtnText:    { color: '#fff', fontSize: 15, fontWeight: '700' },
  cancelBtn:     { alignItems: 'center', paddingVertical: 10, borderRadius: 10, borderWidth: 1.5, borderColor: '#dc2626' },
  cancelBtnText: { fontSize: 13, fontWeight: '700', color: '#dc2626' },
  gcashInfo:     { backgroundColor: 'rgba(240,180,41,0.08)', borderRadius: 10, borderWidth: 1.5, borderColor: 'rgba(240,180,41,0.3)', padding: 12 },
  gcashInfoText: { fontSize: 13, color: DARK, lineHeight: 19 },

  footNote: { fontSize: 12, color: MUTED, textAlign: 'center' },
  footLink:  { fontWeight: '700', color: DARK, textDecorationLine: 'underline' },

  // ── Credentials screen ──
  credWrap:  { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  credCard:  { backgroundColor: '#fff', borderRadius: 24, padding: 32, width: '100%', maxWidth: 480, gap: 16, alignItems: 'center', ...shadow },
  credIcon:  { fontSize: 48 },
  credPlan:  { fontSize: 14, fontWeight: '700', color: MUTED, letterSpacing: 1, textTransform: 'uppercase' },
  credTitle: { fontSize: 24, fontWeight: '800', color: DARK },
  credSub:   { fontSize: 13, color: MUTED, textAlign: 'center' },
  copiesRow:    { flexDirection: 'row', alignItems: 'center', width: '100%', backgroundColor: '#f9fafb', borderRadius: 14, borderWidth: 1, borderColor: BORDER, padding: 16 },
  copyBox:      { flex: 1, alignItems: 'center', gap: 4 },
  copyNum:      { fontSize: 30, fontWeight: '800', color: DARK },
  copyLbl:      { fontSize: 11, fontWeight: '600', color: MUTED },
  copyDivider:  { width: 1, height: 36, backgroundColor: BORDER },
  credBox:   { width: '100%', backgroundColor: '#f9fafb', borderRadius: 12, borderWidth: 1, borderColor: BORDER, paddingVertical: 14, paddingHorizontal: 18, gap: 4 },
  credLabel: { fontSize: 10, fontWeight: '700', color: MUTED, textTransform: 'uppercase', letterSpacing: 1 },
  credValue: { fontSize: 22, fontWeight: '800', color: DARK, letterSpacing: 3, fontFamily: 'monospace' },
  warnBox:   { backgroundColor: 'rgba(251,191,36,0.12)', borderRadius: 12, borderWidth: 1, borderColor: 'rgba(251,191,36,0.4)', padding: 14, width: '100%' },
  warnText:  { fontSize: 13, fontWeight: '600', color: '#92400e', textAlign: 'center', lineHeight: 20 },
  continueBtn:     { backgroundColor: DARK, borderRadius: 12, paddingVertical: 14, width: '100%', alignItems: 'center' },
  continueBtnText: { color: '#fff', fontSize: 15, fontWeight: '700' },
});
