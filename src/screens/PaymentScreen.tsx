import React, { useState, useEffect, useRef } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, SafeAreaView,
  TextInput, ScrollView, Alert, ActivityIndicator, Animated,
} from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RootStackParamList, AppState } from '../types';
import {
  saveTransaction, createVoucher, validateVoucher, redeemVoucher,
  getSubscriptionInfo, deductSubscriptionCopies, getSetting,
} from '../database';
import {
  connectToESP32, enableAcceptors, disableAcceptors,
  getPaymentBalance, resetPaymentBalance, onConnectionChange,
  setPaymentSessionActive,
} from '../bluetooth/ESP32Service';
import { startGCashListener, stopGCashListener } from '../gcash/GCashSMSService';
import { T, shadow, common } from '../theme';
import StepBar from '../components/StepBar';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'Payment'>;
  appState: AppState;
  updateAppState: (updates: Partial<AppState>) => void;
};

export default function PaymentScreen({ navigation, appState, updateAppState }: Props) {
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'gcash'>('cash');
  const [cashInserted, setCashInserted] = useState(0);
  const [voucherInput, setVoucherInput] = useState('PRINT-');
  const [voucherError, setVoucherError] = useState('');
  const [appliedVoucher, setAppliedVoucher] = useState(0);
  const [paymentComplete, setPaymentComplete] = useState(false);
  const [voucherCode, setVoucherCode] = useState('');
  const [voucherAmount, setVoucherAmount] = useState(0);
  const [processing, setProcessing] = useState(false);
  const [esp32Connected, setEsp32Connected] = useState(false);
  const [insertingCash, setInsertingCash] = useState(false);
  const [waitingGCash, setWaitingGCash] = useState(false);
  const [gcashReceived, setGcashReceived] = useState(0);
  const [gcashRef, setGcashRef] = useState('');
  const balanceCheckInterval = useRef<ReturnType<typeof setInterval> | null>(null);
  const autoStartedCashRef = useRef(false);
  const billAnim = useRef(new Animated.Value(0)).current;
  const coinAnim = useRef(new Animated.Value(0)).current;
  const [freePrintEnabled, setFreePrintEnabled] = useState(false);
  const [isFreePrint, setIsFreePrint]           = useState(false);

  const totalAmount = appState.estimatedPrice;
  const remainingAmount = Math.max(0, totalAmount - appliedVoucher - cashInserted);

  // ── Subscriber credit state ───────────────────────────────────────────────
  const [subCredits, setSubCredits] = useState<{ remainingBw: number; remainingColor: number } | null>(null);

  const pagesToPrint = appState.printOptions.selectedPages.length > 0
    ? appState.printOptions.selectedPages.length
    : appState.printOptions.totalPages;
  const totalPrint = pagesToPrint * appState.printOptions.copies;
  const creditBw    = appState.printOptions.color ? 0 : totalPrint;
  const creditColor = appState.printOptions.color ? totalPrint : 0;
  const hasEnoughCredits = subCredits !== null
    && subCredits.remainingBw >= creditBw
    && subCredits.remainingColor >= creditColor;

  const handleCreditPrint = async () => {
    if (!appState.subscriberAccountId) return;
    setProcessing(true);
    try {
      await deductSubscriptionCopies(appState.subscriberAccountId, creditBw, creditColor);
      const txId = `TX-${Date.now()}`;
      await saveTransaction({
        timestamp: new Date().toISOString(),
        fileCount: appState.selectedFiles.length,
        totalPages: totalPrint,
        colorPages: creditColor,
        bwPages: creditBw,
        paperSize: 'A4',
        copies: appState.printOptions.copies,
        totalAmount: 0,
        paymentMethod: 'voucher', // reusing 'voucher' slot as "credits"
        paymentStatus: 'completed',
        files: JSON.stringify(appState.selectedFiles.map(f => f.name)),
      });
      updateAppState({ transactionId: txId });
      if (appState.photo2x2Html) {
        navigation.navigate('Photo2x2Print');
      } else {
        navigation.navigate('Printing');
      }
    } catch {
      Alert.alert('Error', 'Failed to use print credits. Please try again.');
    } finally {
      setProcessing(false);
    }
  };
  // ─────────────────────────────────────────────────────────────────────────

  useEffect(() => {
    if (appState.subscriberAccountId) {
      getSubscriptionInfo(appState.subscriberAccountId).then(info => {
        if (info) setSubCredits({ remainingBw: info.remainingBw, remainingColor: info.remainingColor });
      });
    }
    connectToESP32().then(setEsp32Connected);
    // Keep esp32Connected live for the whole screen, not just the initial
    // connect — a WiFi hiccup mid-payment drops+reconnects the WebSocket
    // (ESP32Service already re-sends "enable" on reconnect so the physical
    // acceptor doesn't stay silently off), and this lets the UI show that
    // it happened instead of leaving the customer staring at a dead
    // acceptor with no explanation.
    const connSub = onConnectionChange(setEsp32Connected);
    // The background auto-detect loop (readinessCheck.ts) pings the ESP32
    // every 30s by opening its OWN separate WebSocket — the ESP32's client
    // log showed two simultaneous connections ("Client 0"/"Client 1") and
    // its relay logic seems to react badly to that, disabling the acceptor
    // mid-payment. Tell it to leave the ESP32 alone for as long as this
    // screen is open — see [[project-esp32-relay-off-early]] in memory.
    setPaymentSessionActive(true);
    getSetting('free_print_enabled', '0').then(v => setFreePrintEnabled(v === '1')).catch(() => {});
    return () => {
      if (balanceCheckInterval.current) clearInterval(balanceCheckInterval.current);
      disableAcceptors();
      stopGCashListener();
      connSub.remove();
      setPaymentSessionActive(false);
    };
  }, []);

  const startGCashPayment = () => {
    setWaitingGCash(true);
    startGCashListener((amount, ref) => {
      const needed = totalAmount - appliedVoucher;
      if (amount >= needed) {
        stopGCashListener();
        setGcashReceived(amount);
        setGcashRef(ref);
        setWaitingGCash(false);
        const change = amount - needed;
        if (change > 0) {
          createVoucher(change, undefined, 'change').then(v => {
            setVoucherCode(v.code);
            setVoucherAmount(change);
          });
        }
        setPaymentComplete(true);
      } else {
        Alert.alert('Insufficient Payment', `Received ₱${amount.toFixed(2)} but need ₱${needed.toFixed(2)}.`);
      }
    });
  };

  const cancelGCash = () => { stopGCashListener(); setWaitingGCash(false); };

  const startCashInsertion = async () => {
    setInsertingCash(true);
    setCashInserted(0);
    resetPaymentBalance();
    enableAcceptors();
    balanceCheckInterval.current = setInterval(async () => {
      const balance = getPaymentBalance();
      setCashInserted(balance);
      const amountNeeded = totalAmount - appliedVoucher;
      if (balance >= amountNeeded) {
        clearInterval(balanceCheckInterval.current!);
        balanceCheckInterval.current = null;
        disableAcceptors();
        const change = balance - amountNeeded;
        if (change > 0) {
          const v = await createVoucher(change, undefined, 'change');
          setVoucherCode(v.code);
          setVoucherAmount(change);
        }
        setPaymentComplete(true);
        setInsertingCash(false);
      }
    }, 500);
  };

  const cancelCashInsertion = () => {
    if (balanceCheckInterval.current) {
      clearInterval(balanceCheckInterval.current);
      balanceCheckInterval.current = null;
    }
    disableAcceptors();
    resetPaymentBalance();
    setInsertingCash(false);
    setCashInserted(0);
  };

  // Admin-only testing bypass (Admin → Overview → Free Print Mode) — skips
  // payment entirely so the coin acceptor/GCash flow can still be exercised
  // separately without needing real money each time.
  const handleFreePrint = () => {
    cancelCashInsertion();
    setIsFreePrint(true);
    setPaymentComplete(true);
  };

  // Auto-enable the cash acceptor the moment this screen is ready — no
  // "Insert Cash/Coins" button to tap first. Guarded to fire once; Cancel
  // still offers a manual "Resume" button as an escape hatch.
  useEffect(() => {
    if (esp32Connected && !autoStartedCashRef.current && !paymentComplete) {
      autoStartedCashRef.current = true;
      startCashInsertion();
    }
  }, [esp32Connected]);

  // Looping bill/coin insertion animation while the acceptor is listening
  useEffect(() => {
    if (!insertingCash) return;
    const billLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(billAnim, { toValue: 1, duration: 850, useNativeDriver: true }),
        Animated.timing(billAnim, { toValue: 0, duration: 0, useNativeDriver: true }),
        Animated.delay(250),
      ])
    );
    const coinLoop = Animated.loop(
      Animated.sequence([
        Animated.delay(500),
        Animated.timing(coinAnim, { toValue: 1, duration: 650, useNativeDriver: true }),
        Animated.timing(coinAnim, { toValue: 0, duration: 0, useNativeDriver: true }),
        Animated.delay(500),
      ])
    );
    billLoop.start();
    coinLoop.start();
    return () => { billLoop.stop(); coinLoop.stop(); };
  }, [insertingCash]);

  const handleApplyVoucher = async () => {
    setVoucherError('');
    if (!voucherInput.trim()) { setVoucherError('Please enter a voucher code'); return; }
    const result = await validateVoucher(voucherInput.trim());
    if (!result.valid || !result.voucher) { setVoucherError(result.message || 'Invalid voucher'); return; }
    const toApply = Math.min(result.voucher.amount, totalAmount - appliedVoucher);
    await redeemVoucher(voucherInput.trim());
    setAppliedVoucher(prev => prev + toApply);
    setVoucherInput('PRINT-');
    if (appliedVoucher + toApply >= totalAmount) setPaymentComplete(true);
  };

  const handleStartPrinting = async () => {
    setProcessing(true);
    try {
      const txId = `TX-${Date.now()}`;
      await saveTransaction({
        timestamp: new Date().toISOString(),
        fileCount: appState.selectedFiles.length,
        totalPages: appState.printOptions.copies,
        colorPages: appState.printOptions.color ? appState.printOptions.copies : 0,
        bwPages: appState.printOptions.color ? 0 : appState.printOptions.copies,
        paperSize: 'A4',
        copies: appState.printOptions.copies,
        totalAmount: isFreePrint ? 0 : totalAmount,
        paymentMethod: isFreePrint ? 'free' : (appliedVoucher >= totalAmount ? 'voucher' : 'cash'),
        paymentStatus: 'completed',
        files: JSON.stringify(appState.selectedFiles.map(f => f.name)),
      });
      updateAppState({
        transactionId: txId,
        voucherCode: voucherCode || undefined,
        voucherAmount: voucherAmount || undefined,
        voucherSource: voucherCode ? 'change' : undefined,
      });
      if (appState.photo2x2Html) {
        navigation.navigate('Photo2x2Print');
      } else {
        navigation.navigate('Printing');
      }
    } catch {
      Alert.alert('Error', 'Failed to process payment. Please try again.');
    } finally {
      setProcessing(false);
    }
  };

  // Auto-start printing the moment payment is fully received — no manual
  // "Start Printing" tap needed; the paid state just shows a status indicator.
  // Exception: if change was given as a voucher, the customer needs real time
  // to actually read/note the code before it disappears — hold this screen
  // for at least 8s in that case. No change → proceed immediately as before.
  useEffect(() => {
    if (!paymentComplete) return;
    if (voucherCode && voucherAmount > 0) {
      const t = setTimeout(handleStartPrinting, 8000);
      return () => clearTimeout(t);
    }
    handleStartPrinting();
  }, [paymentComplete]);

  const progressPct = totalAmount > 0
    ? Math.min(100, Math.round(((cashInserted + appliedVoucher) / totalAmount) * 100))
    : 0;

  return (
    <SafeAreaView style={styles.screen}>
      {/* Once paid, there's no going back — only Start Printing should work */}
      {!paymentComplete && (
        <TouchableOpacity style={common.backBtn} onPress={() => navigation.goBack()} disabled={processing}>
          <Text style={common.backBtnText}>← Back</Text>
        </TouchableOpacity>
      )}

      <View style={styles.main}>
        <Text style={styles.title}>Payment</Text>

        <View style={styles.body}>

          {/* LEFT: Payment method */}
          <ScrollView style={styles.leftCard} contentContainerStyle={styles.leftContent} showsVerticalScrollIndicator={false}>
            <Text style={styles.cardTitle}>Payment Method</Text>

            {/* ── Subscriber credits block ── */}
            {appState.subscriberAccountId && subCredits !== null && (
              <View style={styles.creditsBlock}>
                <View style={styles.creditsHeader}>
                  <Text style={styles.creditsTitle}>🎫  Use Print Credits</Text>
                  <Text style={styles.creditsAccount}>{appState.subscriberAccountId}</Text>
                </View>

                <View style={styles.creditsRow}>
                  <View style={styles.creditsPill}>
                    <Text style={styles.creditsPillNum}>{subCredits.remainingBw}</Text>
                    <Text style={styles.creditsPillLbl}>B&W left</Text>
                  </View>
                  <View style={[styles.creditsPill, { borderColor: '#f0b429' }]}>
                    <Text style={[styles.creditsPillNum, { color: '#b45309' }]}>{subCredits.remainingColor}</Text>
                    <Text style={styles.creditsPillLbl}>Color left</Text>
                  </View>
                  <View style={styles.creditsArrow}>
                    <Text style={styles.creditsArrowTxt}>→</Text>
                  </View>
                  <View style={[styles.creditsPill, { borderColor: appState.printOptions.color ? '#f0b429' : T.navy }]}>
                    <Text style={[styles.creditsPillNum, { color: appState.printOptions.color ? '#b45309' : T.navy }]}>
                      -{totalPrint}
                    </Text>
                    <Text style={styles.creditsPillLbl}>{appState.printOptions.color ? 'Color' : 'B&W'} used</Text>
                  </View>
                </View>

                {hasEnoughCredits ? (
                  <TouchableOpacity
                    style={[styles.creditsPrintBtn, processing && { opacity: 0.6 }]}
                    onPress={handleCreditPrint}
                    disabled={processing}
                    activeOpacity={0.85}
                  >
                    {processing
                      ? <ActivityIndicator color="#fff" />
                      : <Text style={styles.creditsPrintBtnTxt}>🖨️  Print with Credits</Text>
                    }
                  </TouchableOpacity>
                ) : (
                  <View style={styles.creditsWarn}>
                    <Text style={styles.creditsWarnTxt}>
                      ⚠️  Not enough credits. Please pay below or top up your subscription.
                    </Text>
                  </View>
                )}

                <View style={styles.creditsDivider}>
                  <View style={styles.creditsDividerLine} />
                  <Text style={styles.creditsDividerTxt}>or pay instead</Text>
                  <View style={styles.creditsDividerLine} />
                </View>
              </View>
            )}

            {/* Tabs */}
            <View style={styles.tabs}>
              <TouchableOpacity
                style={[styles.tab, paymentMethod === 'cash' && styles.tabActive]}
                onPress={() => setPaymentMethod('cash')}
              >
                <Text style={[styles.tabText, paymentMethod === 'cash' && styles.tabTextActive]}>💵 Bills / Coins</Text>
              </TouchableOpacity>
              <View style={[styles.tab, styles.tabDisabled]}>
                <Text style={[styles.tabText, styles.tabTextDisabled]}>📱 GCash</Text>
                <Text style={styles.tabOfflineTag}>Offline</Text>
              </View>
            </View>

            {freePrintEnabled && !paymentComplete && (
              <TouchableOpacity style={styles.freePrintBtn} onPress={handleFreePrint} activeOpacity={0.85}>
                <Text style={styles.freePrintBtnText}>🆓 Free Print (Testing Mode)</Text>
              </TouchableOpacity>
            )}

            {/* Voucher */}
            <View style={styles.voucherSection}>
              <Text style={styles.secLabel}>VOUCHER CODE</Text>
              <View style={styles.voucherRow}>
                <TextInput
                  style={styles.voucherInput}
                  placeholder="PRINT-ABC123"
                  value={voucherInput}
                  onChangeText={t => {
                    const upper = t.toUpperCase();
                    setVoucherInput(upper.startsWith('PRINT-') ? upper : 'PRINT-');
                  }}
                  maxLength={12}
                  autoCapitalize="characters"
                  placeholderTextColor={T.muted}
                />
                <TouchableOpacity style={styles.applyBtn} onPress={handleApplyVoucher}>
                  <Text style={styles.applyBtnText}>Apply</Text>
                </TouchableOpacity>
              </View>
              {voucherError ? <Text style={styles.errorText}>{voucherError}</Text> : null}
              {appliedVoucher > 0 && (
                <Text style={styles.successText}>✅ Voucher applied: ₱{appliedVoucher.toFixed(2)}</Text>
              )}
            </View>

            {/* Cash payment */}
            {paymentMethod === 'cash' && !paymentComplete && (
              <View style={styles.cashSection}>
                {insertingCash ? (
                  <View style={styles.insertingView}>
                    {!esp32Connected && (
                      <Text style={styles.reconnectingTxt}>⚠️ Reconnecting to cash acceptor…</Text>
                    )}
                    <Text style={styles.remainingTxt}>
                      Still needed: <Text style={styles.remainingAmt}>₱{remainingAmount.toFixed(2)}</Text>
                    </Text>
                    <Text style={styles.insertedTxt}>Inserted: ₱{cashInserted.toFixed(2)}</Text>

                    {/* Bill/coin insertion animation */}
                    <View style={styles.acceptorAnim}>
                      <View style={styles.acceptorSlotBar} />
                      <Animated.Text style={[styles.acceptorBill, {
                        opacity: billAnim.interpolate({ inputRange: [0, 0.12, 0.8, 1], outputRange: [0, 1, 1, 0] }),
                        transform: [{ translateX: billAnim.interpolate({ inputRange: [0, 1], outputRange: [-60, 4] }) }],
                      }]}>💵</Animated.Text>
                      <Animated.Text style={[styles.acceptorCoin, {
                        opacity: coinAnim.interpolate({ inputRange: [0, 0.12, 0.8, 1], outputRange: [0, 1, 1, 0] }),
                        transform: [{ translateY: coinAnim.interpolate({ inputRange: [0, 1], outputRange: [-36, 4] }) }],
                      }]}>🪙</Animated.Text>
                    </View>

                    <View style={styles.progressBg}>
                      <View style={[styles.progressFill, { width: `${progressPct}%` }]} />
                    </View>
                    <Text style={styles.hintTxt}>Insert bills or coins into the acceptor...</Text>
                    <TouchableOpacity style={styles.cancelCashBtn} onPress={cancelCashInsertion}>
                      <Text style={styles.cancelCashTxt}>Cancel</Text>
                    </TouchableOpacity>
                  </View>
                ) : !esp32Connected ? (
                  <View style={styles.insertingView}>
                    <ActivityIndicator color={T.navy} />
                    <Text style={styles.hintTxt}>Connecting to cash acceptor…</Text>
                  </View>
                ) : (
                  <TouchableOpacity style={styles.insertBtn} onPress={startCashInsertion}>
                    <Text style={styles.insertBtnTxt}>💵 Resume Accepting Cash</Text>
                  </TouchableOpacity>
                )}
              </View>
            )}

            {/* GCash payment */}
            {paymentMethod === 'gcash' && !paymentComplete && (
              <View style={styles.gcashSection}>
                {!waitingGCash ? (
                  <>
                    <Text style={styles.gcashInfo}>
                      Send <Text style={styles.gcashAmt}>₱{(totalAmount - appliedVoucher).toFixed(2)}</Text> to your GCash number
                    </Text>
                    <Text style={styles.gcashInfo}>After sending, tap below to wait for confirmation SMS.</Text>
                    <TouchableOpacity style={styles.gcashBtn} onPress={startGCashPayment}>
                      <Text style={styles.gcashBtnTxt}>📱 I Already Sent — Wait for SMS</Text>
                    </TouchableOpacity>
                  </>
                ) : (
                  <View style={styles.waitingGCash}>
                    <ActivityIndicator size="large" color={T.navy} />
                    <Text style={styles.waitingTxt}>Waiting for GCash SMS...</Text>
                    <Text style={styles.waitingHint}>Please send ₱{(totalAmount - appliedVoucher).toFixed(2)} via GCash now.</Text>
                    <TouchableOpacity style={styles.cancelGCashBtn} onPress={cancelGCash}>
                      <Text style={styles.cancelGCashTxt}>Cancel</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            )}

            {/* Payment complete state */}
            {paymentComplete && (
              <View style={styles.paidSection}>
                <Text style={styles.paidIcon}>✅</Text>
                <Text style={styles.paidTitle}>{isFreePrint ? 'Free Print!' : 'Payment Received!'}</Text>
                <View style={styles.paidRow}>
                  <Text style={styles.paidLbl}>Amount Paid:</Text>
                  <Text style={styles.paidVal}>{isFreePrint ? '🆓 FREE' : `₱${(cashInserted + appliedVoucher).toFixed(2)}`}</Text>
                </View>
                {voucherCode && voucherAmount > 0 && (
                  <View style={styles.changeVoucher}>
                    <Text style={styles.changeTitle}>🎟️ Your Change Voucher</Text>
                    <Text style={styles.changeCode}>{voucherCode}</Text>
                    <Text style={styles.changeAmt}>₱{voucherAmount.toFixed(2)}</Text>
                    <Text style={styles.changeWarn}>⚠️ Save this code for your next print!</Text>
                  </View>
                )}
                {(!voucherCode || voucherAmount <= 0 || processing) && (
                  <View style={styles.printBtn}>
                    <ActivityIndicator color="#fff" />
                    <Text style={[styles.printBtnTxt, { fontSize: 15, marginLeft: 10 }]}>
                      {processing ? 'Printing…' : 'Preparing to print…'}
                    </Text>
                  </View>
                )}
              </View>
            )}
          </ScrollView>

          {/* RIGHT: Order summary */}
          <View style={styles.rightCard}>
            <Text style={styles.cardTitle}>Order Summary</Text>

            <View style={styles.sumRow}>
              <Text style={styles.sumLbl}>Files</Text>
              <Text style={styles.sumVal}>{appState.selectedFiles.length}</Text>
            </View>
            <View style={styles.sumRow}>
              <Text style={styles.sumLbl}>Color Mode</Text>
              <Text style={styles.sumVal}>{appState.printOptions.color ? 'Color' : 'B & W'}</Text>
            </View>
            <View style={styles.sumRow}>
              <Text style={styles.sumLbl}>Copies</Text>
              <Text style={styles.sumVal}>{appState.printOptions.copies}</Text>
            </View>
            {appliedVoucher > 0 && (
              <View style={styles.sumRow}>
                <Text style={styles.sumLbl}>Voucher</Text>
                <Text style={[styles.sumVal, { color: T.success }]}>−₱{appliedVoucher.toFixed(2)}</Text>
              </View>
            )}

            <View style={styles.sumDivider} />
            <View style={styles.sumRow}>
              <Text style={styles.sumTotalLbl}>Total</Text>
              <Text style={styles.sumTotalVal}>₱{totalAmount.toFixed(2)}</Text>
            </View>

            {/* Files list */}
            <View style={styles.sumDivider} />
            <Text style={styles.secLabel}>FILES</Text>
            {appState.selectedFiles.map((f, i) => (
              <View key={i} style={styles.sumFileRow}>
                <Text style={styles.sumFileIcon}>📄</Text>
                <Text style={styles.sumFileName} numberOfLines={2}>{f.name}</Text>
              </View>
            ))}

            {!paymentComplete && (
              <View style={styles.progressBox}>
                <View style={styles.progressBg}>
                  <View style={[styles.progressFill, { width: `${progressPct}%` }]} />
                </View>
                <View style={styles.progressRow}>
                  <Text style={styles.progressLbl}>Paid</Text>
                  <Text style={styles.progressLbl}>₱{totalAmount.toFixed(2)}</Text>
                </View>
              </View>
            )}
          </View>

        </View>
      </View>

      <StepBar active={3} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: T.bg },
  main: {
    flex: 1,
    paddingHorizontal: 20,
    paddingTop: 30,
    paddingBottom: 4,
    gap: 12,
  },
  title: { fontSize: 24, fontWeight: '800', color: T.navy },
  body: {
    flex: 1,
    flexDirection: 'row',
    gap: 14,
  },
  leftCard: {
    flex: 1,
    backgroundColor: T.card,
    borderRadius: 24,
    ...shadow,
  },
  leftContent: {
    padding: 16,
    gap: 10,
  },
  rightCard: {
    width: 240,
    backgroundColor: T.card,
    borderRadius: 24,
    padding: 24,
    gap: 10,
    ...shadow,
  },
  cardTitle: { fontSize: 20, fontWeight: '800', color: T.navy },
  tabs: { flexDirection: 'row', gap: 6 },
  tab: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: T.border,
    alignItems: 'center',
  },
  tabActive: { backgroundColor: T.navy, borderColor: T.navy },
  tabText: { fontSize: 15, fontWeight: '700', color: T.muted },
  tabTextActive: { color: '#fff' },
  tabDisabled: { opacity: 0.5 },
  tabTextDisabled: { color: T.muted },
  tabOfflineTag: { fontSize: 10, fontWeight: '800', color: T.danger, letterSpacing: 0.5, textTransform: 'uppercase' },
  freePrintBtn: {
    backgroundColor: 'rgba(240,180,41,0.12)',
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: T.gold,
    borderStyle: 'dashed',
    paddingVertical: 8,
    alignItems: 'center',
  },
  freePrintBtnText: { fontSize: 12, fontWeight: '700', color: T.navy },
  secLabel: {
    fontSize: 9,
    fontWeight: '700',
    color: T.muted,
    letterSpacing: 1,
    textTransform: 'uppercase',
    marginBottom: 2,
  },
  voucherSection: { gap: 3 },
  voucherRow: { flexDirection: 'row', gap: 6 },
  voucherInput: {
    flex: 1,
    borderWidth: 1.5,
    borderColor: T.border,
    borderRadius: 8,
    padding: 7,
    fontSize: 15,
    color: T.navy,
    backgroundColor: T.bg,
  },
  applyBtn: {
    backgroundColor: T.navy,
    borderRadius: 8,
    paddingHorizontal: 12,
    justifyContent: 'center',
  },
  applyBtnText: { color: '#fff', fontWeight: '700', fontSize: 12 },
  errorText: { color: T.danger, fontSize: 11, fontWeight: '600' },
  successText: { color: T.success, fontSize: 11, fontWeight: '600' },
  cashSection: { gap: 8 },
  insertBtn: {
    backgroundColor: T.navy,
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  insertBtnDisabled: { backgroundColor: '#ccc' },
  insertBtnTxt: { color: '#fff', fontSize: 15, fontWeight: '700' },
  insertingView: { gap: 10 },
  acceptorAnim: { width: '100%', height: 56, alignItems: 'center', justifyContent: 'center', position: 'relative' },
  acceptorSlotBar: { width: '70%', height: 6, borderRadius: 3, backgroundColor: 'rgba(26,42,108,0.15)' },
  acceptorBill: { position: 'absolute', fontSize: 26, left: '50%', marginLeft: -14, top: 6 },
  acceptorCoin: { position: 'absolute', fontSize: 20, left: '60%', marginLeft: -10, top: 2 },
  reconnectingTxt: { fontSize: 12, color: T.danger, fontWeight: '700' },
  remainingTxt: { fontSize: 14, color: T.navy },
  remainingAmt: { fontWeight: '800', color: T.navy, fontSize: 18 },
  insertedTxt: { fontSize: 13, color: T.success, fontWeight: '600' },
  progressBg: {
    height: 8,
    borderRadius: 4,
    backgroundColor: 'rgba(26,42,108,0.1)',
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 4,
    backgroundColor: T.navy,
  },
  hintTxt: { fontSize: 12, color: T.muted, fontStyle: 'italic' },
  cancelCashBtn: {
    backgroundColor: 'rgba(239,68,68,0.1)',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: 'rgba(239,68,68,0.25)',
  },
  cancelCashTxt: { color: '#b91c1c', fontWeight: '700' },
  gcashSection: { gap: 10 },
  gcashInfo: { fontSize: 14, color: T.muted },
  gcashAmt: { fontWeight: '800', color: '#1572E8', fontSize: 18 },
  gcashBtn: {
    backgroundColor: '#1572E8',
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
  },
  gcashBtnTxt: { color: '#fff', fontWeight: '700', fontSize: 14 },
  waitingGCash: { alignItems: 'center', gap: 12, paddingVertical: 8 },
  waitingTxt: { fontSize: 16, fontWeight: '700', color: T.navy },
  waitingHint: { fontSize: 13, color: T.muted, textAlign: 'center' },
  cancelGCashBtn: {
    backgroundColor: 'rgba(239,68,68,0.1)',
    borderRadius: 10,
    paddingHorizontal: 24,
    paddingVertical: 10,
    borderWidth: 1.5,
    borderColor: 'rgba(239,68,68,0.25)',
  },
  cancelGCashTxt: { color: '#b91c1c', fontWeight: '700' },
  paidSection: { gap: 6, alignItems: 'center' },
  paidIcon: { fontSize: 30 },
  paidTitle: { fontSize: 20, fontWeight: '800', color: T.success },
  paidRow: { flexDirection: 'row', justifyContent: 'space-between', width: '100%' },
  paidLbl: { fontSize: 12, color: T.muted, fontWeight: '600' },
  paidVal: { fontSize: 12, fontWeight: '700', color: T.navy },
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
  changeCode: { fontSize: 40, fontWeight: '800', color: T.navy, letterSpacing: 1.5 },
  changeAmt: { fontSize: 20, fontWeight: '700', color: T.success },
  changeWarn: { fontSize: 15, color: T.danger, textAlign: 'center' },
  printBtn: {
    backgroundColor: T.navy,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 32,
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'center',
    width: '100%',
  },
  printBtnTxt: { color: '#fff', fontSize: 20, fontWeight: '700' },
  sumRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: T.border,
  },
  sumLbl: { fontSize: 13, color: T.muted, fontWeight: '600' },
  sumVal: { fontSize: 13, fontWeight: '700', color: T.navy },
  sumDivider: { height: 1, backgroundColor: T.border, marginVertical: 4 },
  sumTotalLbl: { fontSize: 14, fontWeight: '800', color: T.navy },
  sumTotalVal: { fontSize: 20, fontWeight: '800', color: T.gold },
  sumFileRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginBottom: 4 },
  sumFileIcon: { fontSize: 16, marginTop: 1 },
  sumFileName: { flex: 1, fontSize: 12, color: T.navy, fontWeight: '600' },
  progressBox: { gap: 4, marginTop: 8 },
  progressRow: { flexDirection: 'row', justifyContent: 'space-between' },
  progressLbl: { fontSize: 11, color: T.muted, fontWeight: '600' },

  // ── Subscriber credits ──
  creditsBlock: {
    backgroundColor: 'rgba(26,42,108,0.05)',
    borderRadius: 16,
    borderWidth: 1.5,
    borderColor: 'rgba(26,42,108,0.15)',
    padding: 16,
    gap: 12,
  },
  creditsHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  creditsTitle:  { fontSize: 15, fontWeight: '800', color: T.navy },
  creditsAccount:{ fontSize: 11, fontWeight: '700', color: T.muted, letterSpacing: 1 },
  creditsRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  creditsPill: {
    flex: 1,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: T.navy,
    paddingVertical: 8,
    alignItems: 'center',
    backgroundColor: '#fff',
  },
  creditsPillNum: { fontSize: 18, fontWeight: '900', color: T.navy },
  creditsPillLbl: { fontSize: 9, fontWeight: '700', color: T.muted, marginTop: 1 },
  creditsArrow: { paddingHorizontal: 2 },
  creditsArrowTxt: { fontSize: 18, color: T.muted },
  creditsPrintBtn: {
    backgroundColor: T.navy,
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  creditsPrintBtnTxt: { color: '#fff', fontSize: 15, fontWeight: '800' },
  creditsWarn: {
    backgroundColor: 'rgba(239,68,68,0.08)',
    borderRadius: 10,
    padding: 10,
    borderWidth: 1,
    borderColor: 'rgba(239,68,68,0.2)',
  },
  creditsWarnTxt: { fontSize: 12, color: '#b91c1c', fontWeight: '600', textAlign: 'center' },
  creditsDivider: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4 },
  creditsDividerLine: { flex: 1, height: 1, backgroundColor: T.border },
  creditsDividerTxt:  { fontSize: 11, color: T.muted, fontWeight: '600' },
});
