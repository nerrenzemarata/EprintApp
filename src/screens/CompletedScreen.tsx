import React, { useEffect, useState } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, SafeAreaView, ScrollView
} from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RootStackParamList, AppState } from '../types';
import { T, shadow, common } from '../theme';
import StepBar from '../components/StepBar';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'Completed'>;
  appState: AppState;
  resetApp: () => void;
  updateAppState: (updates: Partial<AppState>) => void;
};

export default function CompletedScreen({ navigation, appState, resetApp, updateAppState }: Props) {
  const isSubscriber = !!appState.subscriberAccountId;
  const COUNTDOWN_SECS = isSubscriber ? 30 : 15;
  const [countdown, setCountdown] = useState(COUNTDOWN_SECS);

  useEffect(() => {
    const timer = setInterval(() => {
      setCountdown(prev => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (countdown === 0) handleFinish();
  }, [countdown]);

  const handleFinish = () => {
    updateAppState({ subscriberAccountId: undefined });
    resetApp();
    navigation.reset({ index: 0, routes: [{ name: 'Home' }] });
  };

  const handleContinuePrinting = () => {
    // Keep subscriber session — go back to Templates without resetting
    navigation.navigate('Templates', { loggedInAs: appState.subscriberAccountId });
  };

  return (
    <SafeAreaView style={styles.screen}>
      <View style={styles.main}>

        <View style={styles.body}>
          {/* LEFT: Success */}
          <ScrollView style={styles.leftCard} contentContainerStyle={styles.leftContent} showsVerticalScrollIndicator={false}>

            <View style={styles.doneCircle}>
              <Text style={styles.doneCircleText}>✓</Text>
            </View>

            <Text style={styles.doneTitle}>Print Job Complete!</Text>
            <Text style={styles.doneMsg}>Your documents have been printed successfully.</Text>

            {/* Printed files */}
            <View style={styles.filesSection}>
              {appState.selectedFiles.map((file, i) => (
                <View key={i} style={styles.fileItem}>
                  <Text style={styles.fileItemIcon}>📄</Text>
                  <Text style={styles.fileItemName} numberOfLines={1}>{file.name}</Text>
                  <View style={styles.fileBadge}>
                    <Text style={styles.fileBadgeTxt}>Printed</Text>
                  </View>
                </View>
              ))}
            </View>

            {/* Instructions */}
            <View style={styles.instruction}>
              <Text style={styles.instructionIcon}>📤</Text>
              <Text style={styles.instructionText}>
                Please collect your printed documents from the output tray. You may now leave.
              </Text>
            </View>

            {/* Subscriber: continue printing or auto-logout */}
            {isSubscriber ? (
              <>
                <TouchableOpacity style={styles.continueBtn} onPress={handleContinuePrinting}>
                  <Text style={styles.continueBtnText}>Continue Printing →</Text>
                </TouchableOpacity>

                <View style={styles.logoutWarning}>
                  <Text style={styles.logoutWarnText}>
                    🔒  You will be logged out in {countdown}s
                  </Text>
                </View>

                <TouchableOpacity style={styles.newBtn} onPress={handleFinish}>
                  <Text style={styles.newBtnText}>Logout & Go Home</Text>
                </TouchableOpacity>
              </>
            ) : (
              <>
                <TouchableOpacity style={styles.newBtn} onPress={handleFinish}>
                  <Text style={styles.newBtnText}>Start New Print Job</Text>
                </TouchableOpacity>

                <Text style={styles.countdown}>Returning to home in {countdown} seconds...</Text>
              </>
            )}

            <View style={styles.thankYou}>
              <Text style={styles.thankYouText}>Thank you for using E-Print!</Text>
              <Text style={styles.thankYouTag}>Fast. Easy. Affordable.</Text>
            </View>
          </ScrollView>

          {/* RIGHT: Receipt */}
          <View style={styles.rightCard}>
            <Text style={styles.receiptTitle}>Transaction Summary</Text>

            <View style={styles.receiptRow}>
              <Text style={styles.receiptLbl}>Transaction ID</Text>
              <Text style={styles.receiptVal} numberOfLines={1}>{appState.transactionId || '—'}</Text>
            </View>
            <View style={styles.receiptRow}>
              <Text style={styles.receiptLbl}>Files Printed</Text>
              <Text style={styles.receiptVal}>{appState.selectedFiles.length}</Text>
            </View>
            <View style={styles.receiptRow}>
              <Text style={styles.receiptLbl}>Copies</Text>
              <Text style={styles.receiptVal}>{appState.printOptions.copies}</Text>
            </View>
            <View style={styles.receiptRow}>
              <Text style={styles.receiptLbl}>Color Mode</Text>
              <Text style={styles.receiptVal}>{appState.printOptions.color ? 'Color' : 'B & W'}</Text>
            </View>

            <View style={styles.receiptDivider} />

            <View style={styles.receiptRow}>
              <Text style={styles.receiptTotalLbl}>Amount Paid</Text>
              <Text style={styles.receiptTotalVal}>₱{appState.estimatedPrice.toFixed(2)}</Text>
            </View>

            {/* Voucher / change */}
            {appState.voucherCode && appState.voucherAmount && appState.voucherAmount > 0 && (
              <View style={styles.voucherBox}>
                <Text style={styles.voucherAlert}>🎟️ You Have Change!</Text>
                <Text style={styles.voucherLabel}>Your Voucher Code:</Text>
                <Text style={styles.voucherCode}>{appState.voucherCode}</Text>
                <Text style={styles.voucherAmount}>₱{appState.voucherAmount.toFixed(2)}</Text>
                <Text style={styles.voucherWarn}>⚠️ IMPORTANT: Save this code!</Text>
                <Text style={styles.voucherHint}>📷 Take a photo of this code</Text>
                <Text style={styles.voucherHint}>✏️ Write it down before leaving</Text>
                <Text style={styles.voucherHint}>✅ Valid for all future prints</Text>
              </View>
            )}
          </View>
        </View>

      </View>

      <StepBar active={5} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: T.bg },
  main: {
    flex: 1,
    padding: 20,
    paddingTop: 20,
  },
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
    padding: 28,
    alignItems: 'center',
    gap: 14,
  },
  doneCircle: {
    width: 76,
    height: 76,
    borderRadius: 38,
    backgroundColor: 'rgba(34,197,94,0.12)',
    borderWidth: 3,
    borderColor: T.success,
    alignItems: 'center',
    justifyContent: 'center',
  },
  doneCircleText: { fontSize: 34, color: T.success, fontWeight: '800' },
  doneTitle: { fontSize: 22, fontWeight: '800', color: T.navy, textAlign: 'center' },
  doneMsg: { fontSize: 13, color: T.muted, textAlign: 'center' },
  filesSection: { width: '100%', gap: 6 },
  fileItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(34,197,94,0.06)',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: 'rgba(34,197,94,0.2)',
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  fileItemIcon: { fontSize: 18 },
  fileItemName: { flex: 1, fontSize: 13, fontWeight: '600', color: T.navy },
  fileBadge: {
    backgroundColor: 'rgba(34,197,94,0.12)',
    borderRadius: 4,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  fileBadgeTxt: { fontSize: 11, fontWeight: '700', color: T.success },
  instruction: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    backgroundColor: 'rgba(26,42,108,0.05)',
    borderRadius: 10,
    padding: 12,
    width: '100%',
  },
  instructionIcon: { fontSize: 18 },
  instructionText: { flex: 1, fontSize: 13, color: T.navy, fontWeight: '600', lineHeight: 20 },
  newBtn: {
    backgroundColor: T.navy,
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 32,
    alignItems: 'center',
    width: '100%',
    marginTop: 4,
  },
  newBtnText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  countdown: { fontSize: 12, color: T.muted },
  continueBtn: {
    backgroundColor: T.gold,
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 32,
    alignItems: 'center',
    width: '100%',
  },
  continueBtnText: { color: T.navy, fontSize: 15, fontWeight: '800' },
  logoutWarning: {
    backgroundColor: 'rgba(239,68,68,0.07)',
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: 'rgba(239,68,68,0.2)',
    width: '100%',
    alignItems: 'center',
  },
  logoutWarnText: { fontSize: 12, color: '#b91c1c', fontWeight: '700' },
  thankYou: { alignItems: 'center', gap: 2 },
  thankYouText: { fontSize: 15, fontWeight: '800', color: T.navy },
  thankYouTag: { fontSize: 12, color: T.muted },
  rightCard: {
    width: 240,
    backgroundColor: T.card,
    borderRadius: 24,
    padding: 24,
    gap: 8,
    ...shadow,
  },
  receiptTitle: { fontSize: 15, fontWeight: '800', color: T.navy, marginBottom: 4 },
  receiptRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: T.border,
  },
  receiptLbl: { fontSize: 12, color: T.muted, fontWeight: '600' },
  receiptVal: { fontSize: 12, fontWeight: '700', color: T.navy, maxWidth: 120, textAlign: 'right' },
  receiptDivider: { height: 2, backgroundColor: T.border, marginVertical: 4 },
  receiptTotalLbl: { fontSize: 14, fontWeight: '800', color: T.navy },
  receiptTotalVal: { fontSize: 20, fontWeight: '800', color: T.gold },
  voucherBox: {
    marginTop: 8,
    backgroundColor: 'rgba(240,180,41,0.08)',
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: 'rgba(240,180,41,0.3)',
    padding: 14,
    alignItems: 'center',
    gap: 4,
  },
  voucherAlert: { fontSize: 14, fontWeight: '800', color: T.navy },
  voucherLabel: { fontSize: 12, color: T.muted },
  voucherCode: { fontSize: 22, fontWeight: '800', color: T.navy, letterSpacing: 3 },
  voucherAmount: { fontSize: 18, fontWeight: '700', color: T.success },
  voucherWarn: { fontSize: 12, color: T.danger, fontWeight: '700', textAlign: 'center' },
  voucherHint: { fontSize: 12, color: T.muted },
});
