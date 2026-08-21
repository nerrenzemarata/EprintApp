import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View, Text, StyleSheet, SafeAreaView, ScrollView,
  TouchableOpacity, TextInput, KeyboardAvoidingView, Platform, ActivityIndicator,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RootStackParamList, AppState } from '../types';
import { T, shadow } from '../theme';
import StepBar from '../components/StepBar';
import { saveSurveyResponse, createVoucher, getSetting } from '../database';
import { SURVEY_QUESTION_DEFAULTS, SurveyQuestionKey } from '../services/surveyQuestions';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'Survey'>;
  appState: AppState;
  updateAppState: (updates: Partial<AppState>) => void;
};

const PAYMENT_METHODS = [
  { key: 'cash',    label: 'Cash' },
  { key: 'gcash',   label: 'GCash' },
  { key: 'voucher', label: 'Voucher' },
];

const RELIABILITY_OPTIONS = ['Excellent', 'Good', 'Fair', 'Poor'];

const TOTAL_STEPS = 7;
const AUTO_ADVANCE_DELAY = 280;
const REWARD_AUTO_CONTINUE_SECS = 15;

function StarRow({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) {
  return (
    <View style={styles.ratingRow}>
      <Text style={styles.ratingLabel}>{label}</Text>
      <View style={styles.starsRow}>
        {[1, 2, 3, 4, 5].map(n => (
          <TouchableOpacity key={n} onPress={() => onChange(n)} activeOpacity={0.7} hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }} style={styles.starCol}>
            <Text style={[styles.star, n <= value && styles.starFilled]}>★</Text>
            <Text style={[styles.starNum, n <= value && styles.starNumFilled]}>{n}</Text>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  );
}

function ChipRow({ options, value, onChange }: { options: string[]; value: string; onChange: (v: string) => void }) {
  return (
    <View style={styles.chipsRow}>
      {options.map(opt => (
        <TouchableOpacity
          key={opt}
          style={[styles.chip, value === opt && styles.chipActive]}
          onPress={() => onChange(opt)}
          activeOpacity={0.8}
        >
          <Text style={[styles.chipText, value === opt && styles.chipTextActive]}>{opt}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}

function ProgressDots({ total, current }: { total: number; current: number }) {
  return (
    <View style={styles.dotsRow}>
      {Array.from({ length: total }).map((_, i) => (
        <View key={i} style={[styles.dot, i <= current && styles.dotActive]} />
      ))}
    </View>
  );
}

export default function SurveyScreen({ navigation, appState, updateAppState }: Props) {
  const [speedRating, setSpeedRating]             = useState(0);
  const [printQualityRating, setPrintQualityRating] = useState(0);
  const [easeOfUseRating, setEaseOfUseRating]     = useState(0);
  const [paymentMethod, setPaymentMethod]         = useState('');
  const [reliability, setReliability]             = useState('');
  const [recommend, setRecommend]                 = useState('');
  const [comment, setComment]                     = useState('');
  const [submitting, setSubmitting]               = useState(false);
  const [rewardEnabled, setRewardEnabled]          = useState(true);
  const [q, setQ] = useState<Record<SurveyQuestionKey, string>>({ ...SURVEY_QUESTION_DEFAULTS });
  const [step, setStep] = useState(0);
  const [reward, setReward] = useState<{ code: string; amount: number } | null>(null);
  const [rewardCountdown, setRewardCountdown] = useState(REWARD_AUTO_CONTINUE_SECS);

  // Selfie moment shown right before the voucher reveal
  const [showSelfie, setShowSelfie]   = useState(false);
  const [selfieStage, setSelfieStage] = useState<'camera' | 'countdown' | 'flash'>('camera');
  const [selfieCountdown, setSelfieCountdown] = useState(3);
  const [cameraReady, setCameraReady] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView>(null);
  const selfieTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scrollRef = useRef<ScrollView>(null);
  const advanceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    getSetting('survey_reward_enabled', '1').then(v => setRewardEnabled(v !== '0')).catch(() => {});
    Promise.all(
      (Object.keys(SURVEY_QUESTION_DEFAULTS) as SurveyQuestionKey[])
        .map(key => getSetting(key, SURVEY_QUESTION_DEFAULTS[key]))
    ).then(values => {
      const keys = Object.keys(SURVEY_QUESTION_DEFAULTS) as SurveyQuestionKey[];
      const next: Record<SurveyQuestionKey, string> = { ...SURVEY_QUESTION_DEFAULTS };
      keys.forEach((key, i) => { next[key] = values[i]; });
      setQ(next);
    }).catch(() => {});
  }, []);

  useEffect(() => () => {
    if (advanceTimer.current) clearTimeout(advanceTimer.current);
    if (selfieTimer.current) clearTimeout(selfieTimer.current);
  }, []);

  const goToCompleted = () => navigation.navigate('Completed');

  // Once a reward voucher is shown, keep the kiosk moving on its own if the
  // customer walks away without tapping Continue.
  useEffect(() => {
    if (!reward) return;
    setRewardCountdown(REWARD_AUTO_CONTINUE_SECS);
    const interval = setInterval(() => {
      setRewardCountdown(prev => {
        if (prev <= 1) {
          clearInterval(interval);
          goToCompleted();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [reward]);

  // Advance to the next question a beat after the customer taps an answer,
  // so the transition reads as "one question at a time" instead of a jump-cut.
  const goNext = () => {
    if (advanceTimer.current) clearTimeout(advanceTimer.current);
    advanceTimer.current = setTimeout(() => {
      setStep(s => Math.min(s + 1, TOTAL_STEPS - 1));
    }, AUTO_ADVANCE_DELAY);
  };
  const goBack = () => setStep(s => Math.max(s - 1, 0));

  const chooseSpeed      = (n: number) => { setSpeedRating(n); goNext(); };
  const chooseQuality    = (n: number) => { setPrintQualityRating(n); goNext(); };
  const chooseEase       = (n: number) => { setEaseOfUseRating(n); goNext(); };
  const choosePayment    = (label: string) => {
    setPaymentMethod(PAYMENT_METHODS.find(p => p.label === label)?.key ?? '');
    goNext();
  };
  const chooseReliability = (v: string) => { setReliability(v); goNext(); };
  const chooseRecommend   = (v: string) => { setRecommend(v.toLowerCase()); goNext(); };

  const canSubmit = speedRating > 0 && printQualityRating > 0 && easeOfUseRating > 0
    && paymentMethod !== '' && reliability !== '' && recommend !== '';

  const finishSubmit = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      let voucherCode: string | undefined;
      let earnedAmount: number | undefined;
      if (rewardEnabled) {
        const rewardAmount = parseFloat(await getSetting('survey_reward_amount', '10')) || 10;
        const expiryDays = parseInt(await getSetting('survey_reward_expiry_days', '0'), 10) || 0;
        const voucher = await createVoucher(rewardAmount, expiryDays, 'survey');
        voucherCode = voucher.code;
        earnedAmount = rewardAmount;
        updateAppState({ voucherCode: voucher.code, voucherAmount: rewardAmount, voucherSource: 'survey' });
      }
      await saveSurveyResponse({
        speedRating, printQualityRating, easeOfUseRating,
        paymentMethod, reliability, recommend, comment,
        voucherCode,
      });
      if (voucherCode && earnedAmount) {
        setReward({ code: voucherCode, amount: earnedAmount });
      } else {
        goToCompleted();
      }
    } catch (_) {
      // Never block the customer from finishing over a survey-saving hiccup
      goToCompleted();
    } finally {
      setSubmitting(false);
    }
  };

  // Ask for camera access as soon as we enter the selfie moment, not before —
  // asking during the ordinary question flow would be a jarring, unexplained prompt.
  useEffect(() => {
    if (!showSelfie || !permission) return;
    if (permission.granted) return;
    if (permission.canAskAgain) {
      requestPermission();
    } else {
      // No camera access on this kiosk — skip straight to the voucher.
      setShowSelfie(false);
      finishSubmit();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showSelfie, permission]);

  const selfieTick = useCallback((remaining: number) => {
    if (remaining > 0) {
      setSelfieCountdown(remaining);
      selfieTimer.current = setTimeout(() => selfieTick(remaining - 1), 1000);
    } else {
      cameraRef.current?.takePictureAsync({ base64: false, quality: 0.5, exif: false, skipProcessing: true }).catch(() => {});
      setSelfieStage('flash');
      selfieTimer.current = setTimeout(() => {
        setShowSelfie(false);
        finishSubmit();
      }, 1200);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startSelfieCountdown = useCallback(() => {
    setSelfieCountdown(3);
    setSelfieStage('countdown');
    selfieTimer.current = setTimeout(() => selfieTick(2), 1000);
  }, [selfieTick]);

  // Give the customer a beat to see themselves and settle before the countdown starts.
  useEffect(() => {
    if (!showSelfie || !cameraReady || selfieStage !== 'camera') return;
    const t = setTimeout(startSelfieCountdown, 900);
    return () => clearTimeout(t);
  }, [showSelfie, cameraReady, selfieStage, startSelfieCountdown]);

  // Selfie moment runs for every survey submission, not just reward ones —
  // reward eligibility only affects what happens after (voucher or straight
  // to Completed), handled inside finishSubmit().
  const handleSubmit = () => {
    if (!canSubmit || submitting) return;
    setCameraReady(false);
    setSelfieStage('camera');
    setShowSelfie(true);
  };

  return (
    <SafeAreaView style={styles.screen}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView ref={scrollRef} contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          <View style={styles.card}>
            {showSelfie ? (
              <View style={styles.selfieWrap}>
                <Text style={styles.rewardEmoji}>📸</Text>
                <Text style={styles.title}>Say Cheese!</Text>
                <Text style={styles.sub}>
                  {selfieStage === 'flash' ? "Got it! Getting your voucher ready…" : 'Smile — we\'re taking your photo!'}
                </Text>

                <View style={styles.selfieCameraBox}>
                  {permission?.granted ? (
                    <>
                      <CameraView
                        ref={cameraRef}
                        style={StyleSheet.absoluteFill}
                        facing="front"
                        onCameraReady={() => setCameraReady(true)}
                      />
                      {selfieStage === 'countdown' && (
                        <View style={styles.selfieOverlay} pointerEvents="none">
                          <Text style={styles.selfieCountdownNumber}>{selfieCountdown}</Text>
                        </View>
                      )}
                      {selfieStage === 'flash' && (
                        <View style={[styles.selfieOverlay, styles.selfieFlashOverlay]} pointerEvents="none">
                          <Text style={styles.selfieFlashCheck}>✓</Text>
                        </View>
                      )}
                    </>
                  ) : (
                    <View style={styles.selfiePermWrap}>
                      <ActivityIndicator size="large" color="#fff" />
                    </View>
                  )}
                </View>
              </View>
            ) : reward ? (
              <View style={styles.rewardWrap}>
                <Text style={styles.rewardEmoji}>🎉</Text>
                <Text style={styles.title}>Thanks for your feedback!</Text>
                <Text style={styles.sub}>Here's your reward voucher — it's valid for your next print:</Text>

                <View style={styles.rewardVoucherBox}>
                  <Text style={styles.rewardVoucherLabel}>Your Voucher Code</Text>
                  <Text style={styles.rewardCode}>{reward.code}</Text>
                  <Text style={styles.rewardAmount}>₱{reward.amount.toFixed(2)}</Text>
                  <Text style={styles.rewardWarn}>⚠️ IMPORTANT: Save this code!</Text>
                  <Text style={styles.rewardHint}>📷 Take a photo of this code</Text>
                  <Text style={styles.rewardHint}>✏️ Write it down before leaving</Text>
                </View>

                <TouchableOpacity style={styles.submitBtn} onPress={goToCompleted} activeOpacity={0.85}>
                  <Text style={styles.submitBtnText}>Continue →</Text>
                </TouchableOpacity>
                <Text style={styles.rewardCountdown}>Continuing automatically in {rewardCountdown}s…</Text>
              </View>
            ) : (
              <>
                <View style={styles.cardHeader}>
                  {step > 0 ? (
                    <TouchableOpacity onPress={goBack} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                      <Text style={styles.backLink}>‹ Back</Text>
                    </TouchableOpacity>
                  ) : <View style={styles.headerSpacer} />}
                  <ProgressDots total={TOTAL_STEPS} current={step} />
                  <TouchableOpacity onPress={goToCompleted} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                    <Text style={styles.skipLink}>Skip</Text>
                  </TouchableOpacity>
                </View>

                <Text style={styles.title}>{q.survey_title}</Text>
                {step === 0 && (
                  <Text style={styles.sub}>
                    {rewardEnabled ? 'Your feedback helps us improve — and gets you a reward voucher.' : 'Your feedback helps us improve.'}
                  </Text>
                )}

                {step === 0 && (
                  <StarRow label={q.survey_q_speed} value={speedRating} onChange={chooseSpeed} />
                )}

                {step === 1 && (
                  <StarRow label={q.survey_q_quality} value={printQualityRating} onChange={chooseQuality} />
                )}

                {step === 2 && (
                  <StarRow label={q.survey_q_ease} value={easeOfUseRating} onChange={chooseEase} />
                )}

                {step === 3 && (
                  <View style={styles.fieldWrap}>
                    <Text style={styles.fieldLabel}>{q.survey_q_payment}</Text>
                    <ChipRow options={PAYMENT_METHODS.map(p => p.label)} value={PAYMENT_METHODS.find(p => p.key === paymentMethod)?.label ?? ''}
                      onChange={choosePayment} />
                  </View>
                )}

                {step === 4 && (
                  <View style={styles.fieldWrap}>
                    <Text style={styles.fieldLabel}>{q.survey_q_reliability}</Text>
                    <ChipRow options={RELIABILITY_OPTIONS} value={reliability} onChange={chooseReliability} />
                  </View>
                )}

                {step === 5 && (
                  <View style={styles.fieldWrap}>
                    <Text style={styles.fieldLabel}>{q.survey_q_recommend}</Text>
                    <ChipRow options={['Yes', 'No']} value={recommend === 'yes' ? 'Yes' : recommend === 'no' ? 'No' : ''}
                      onChange={chooseRecommend} />
                  </View>
                )}

                {step === 6 && (
                  <>
                    <View style={styles.fieldWrap}>
                      <Text style={styles.fieldLabel}>COMMENTS (OPTIONAL)</Text>
                      <TextInput
                        style={styles.commentInput}
                        value={comment}
                        onChangeText={setComment}
                        onFocus={() => setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 120)}
                        placeholder="Anything we should know?"
                        placeholderTextColor={T.muted}
                        multiline
                        numberOfLines={3}
                      />
                    </View>

                    <TouchableOpacity
                      style={[styles.submitBtn, (!canSubmit || submitting) && { opacity: 0.5 }]}
                      onPress={handleSubmit}
                      disabled={!canSubmit || submitting}
                      activeOpacity={0.85}
                    >
                      <Text style={styles.submitBtnText}>
                        {submitting ? 'Submitting…' : rewardEnabled ? 'Submit & Get Voucher →' : 'Submit →'}
                      </Text>
                    </TouchableOpacity>
                  </>
                )}
              </>
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      <StepBar active={4} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: T.bg },
  scroll: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 40, paddingVertical: 40 },

  card: {
    backgroundColor: T.card,
    borderRadius: 24,
    padding: 32,
    width: '100%',
    maxWidth: 560,
    gap: 16,
    alignItems: 'center',
    ...shadow,
  },

  cardHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', width: '100%' },
  headerSpacer: { width: 50 },
  backLink: { fontSize: 13, fontWeight: '700', color: T.muted },
  skipLink: { fontSize: 13, color: T.muted, fontWeight: '600', textDecorationLine: 'underline' },

  dotsRow: { flexDirection: 'row', gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: T.border },
  dotActive: { backgroundColor: T.gold },

  title: { fontSize: 24, fontWeight: '800', color: T.navy, textAlign: 'center' },
  sub:   { fontSize: 13, color: T.muted, textAlign: 'center', marginTop: -8 },

  ratingRow: { alignItems: 'center', gap: 14, width: '100%' },
  ratingLabel: { fontSize: 17, fontWeight: '700', color: T.navy, textAlign: 'center' },
  starsRow: { flexDirection: 'row', gap: 8 },
  starCol: { alignItems: 'center' },
  star: { fontSize: 36, color: T.border },
  starFilled: { color: T.gold },
  starNum: { fontSize: 12, fontWeight: '700', color: T.border, marginTop: -2 },
  starNumFilled: { color: T.gold },

  fieldWrap: { gap: 12, width: '100%', alignItems: 'center' },
  fieldLabel: {
    fontSize: 15, fontWeight: '700', color: T.navy,
    textAlign: 'center',
  },
  chipsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, justifyContent: 'center' },
  chip: {
    borderRadius: 10, borderWidth: 1.5, borderColor: T.border,
    paddingVertical: 12, paddingHorizontal: 20,
  },
  chipActive: { backgroundColor: T.navy, borderColor: T.navy },
  chipText: { fontSize: 14, fontWeight: '700', color: T.navy },
  chipTextActive: { color: '#fff' },

  commentInput: {
    backgroundColor: T.bg,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: T.border,
    padding: 14,
    fontSize: 14,
    color: T.navy,
    minHeight: 70,
    width: '100%',
    textAlignVertical: 'top',
  },

  submitBtn: {
    backgroundColor: T.navy,
    borderRadius: 14,
    paddingVertical: 16,
    alignItems: 'center',
    marginTop: 4,
    width: '100%',
  },
  submitBtnText: { color: '#fff', fontSize: 15, fontWeight: '800' },
  skipBtn: { paddingVertical: 6, alignItems: 'center' },
  skipBtnText: { fontSize: 13, color: T.muted, fontWeight: '600', textDecorationLine: 'underline' },

  selfieWrap: { alignItems: 'center', gap: 10, width: '100%' },
  selfieCameraBox: {
    marginTop: 8,
    width: '100%',
    aspectRatio: 1,
    borderRadius: 20,
    overflow: 'hidden',
    backgroundColor: '#000',
    borderWidth: 4, borderColor: T.gold,
  },
  selfiePermWrap: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  selfieOverlay: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  selfieCountdownNumber: { fontSize: 120, fontWeight: '900', color: '#fff' },
  selfieFlashOverlay: { backgroundColor: 'rgba(255,255,255,0.9)' },
  selfieFlashCheck: { fontSize: 90, fontWeight: '900', color: T.success },

  rewardWrap: { alignItems: 'center', gap: 10, width: '100%' },
  rewardEmoji: { fontSize: 40 },
  rewardVoucherBox: {
    marginTop: 8,
    backgroundColor: 'rgba(240,180,41,0.08)',
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: 'rgba(240,180,41,0.3)',
    padding: 18,
    alignItems: 'center',
    gap: 4,
    width: '100%',
  },
  rewardVoucherLabel: { fontSize: 12, color: T.muted, fontWeight: '700' },
  rewardCode: { fontSize: 26, fontWeight: '800', color: T.navy, letterSpacing: 3, marginTop: 2 },
  rewardAmount: { fontSize: 20, fontWeight: '800', color: T.success, marginTop: 2 },
  rewardWarn: { fontSize: 12, color: T.danger, fontWeight: '700', textAlign: 'center', marginTop: 8 },
  rewardHint: { fontSize: 12, color: T.muted },
  rewardCountdown: { fontSize: 12, color: T.muted, marginTop: 2 },
});
