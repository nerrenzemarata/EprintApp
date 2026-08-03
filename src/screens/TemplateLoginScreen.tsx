import React, { useState, useRef } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, SafeAreaView,
  TextInput, ActivityIndicator, KeyboardAvoidingView, Platform,
  ScrollView,
} from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RootStackParamList } from '../types';
import { validateSubscription, getSubscriptionInfo } from '../database';
import { T, shadow, common } from '../theme';
import HexBackground from '../components/HexBackground';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'TemplateLogin'>;
};

const NAVY = '#1a2a6c';
const GOLD = '#f0b429';

export default function TemplateLoginScreen({ navigation }: Props) {
  const [accountId, setAccountId]     = useState('USR-');
  const [password, setPassword]       = useState('');
  const [loading, setLoading]         = useState(false);
  const [error, setError]             = useState('');
  const passwordRef = useRef<TextInput>(null);

  const handleLogin = async () => {
    setError('');
    const id = accountId.trim().toUpperCase();
    const pw = password.trim();

    if (!id || id === 'USR-') { setError('Please enter your Account ID.'); return; }
    if (!pw) { setError('Please enter your password.'); return; }

    setLoading(true);
    const valid = await validateSubscription(id, pw);
    setLoading(false);

    if (!valid) {
      setError('Incorrect Account ID or password. Please try again.');
      return;
    }

    // Pass accountId back to TemplatesScreen
    navigation.navigate('Templates', { loggedInAs: id });
  };

  return (
    <SafeAreaView style={styles.screen}>
      <HexBackground />

      <TouchableOpacity style={common.backBtn} onPress={() => navigation.goBack()}>
        <Text style={common.backBtnText}>← Back</Text>
      </TouchableOpacity>

      <KeyboardAvoidingView
        style={styles.kav}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={0}
      >
        <ScrollView
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* Card */}
          <View style={styles.card}>

            {/* Icon */}
            <View style={styles.iconWrap}>
              <Text style={styles.icon}>🔐</Text>
            </View>

            <Text style={styles.title}>Subscriber Login</Text>
            <Text style={styles.sub}>
              Enter your account credentials to access your saved templates and print credits.
            </Text>

            {/* Account ID */}
            <View style={styles.fieldWrap}>
              <Text style={styles.fieldLabel}>ACCOUNT ID</Text>
              <TextInput
                style={styles.input}
                value={accountId}
                onChangeText={t => {
                  const upper = t.toUpperCase();
                  setAccountId(upper.startsWith('USR-') ? upper : 'USR-');
                  setError('');
                }}
                placeholder="USR-XXXXXX"
                placeholderTextColor={T.muted}
                autoCapitalize="characters"
                returnKeyType="next"
                onSubmitEditing={() => passwordRef.current?.focus()}
              />
            </View>

            {/* Password */}
            <View style={styles.fieldWrap}>
              <Text style={styles.fieldLabel}>PASSWORD</Text>
              <TextInput
                ref={passwordRef}
                style={styles.input}
                value={password}
                onChangeText={t => { setPassword(t); setError(''); }}
                placeholder="Enter your password"
                placeholderTextColor={T.muted}
                secureTextEntry
                returnKeyType="done"
                onSubmitEditing={handleLogin}
              />
            </View>

            {/* Error */}
            {error ? (
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>⚠️  {error}</Text>
              </View>
            ) : null}

            {/* Login button */}
            <TouchableOpacity
              style={[styles.loginBtn, loading && { opacity: 0.6 }]}
              onPress={handleLogin}
              disabled={loading}
              activeOpacity={0.85}
            >
              {loading
                ? <ActivityIndicator color="#fff" />
                : <Text style={styles.loginBtnText}>Login →</Text>
              }
            </TouchableOpacity>

            {/* Divider */}
            <View style={styles.dividerRow}>
              <View style={styles.divider} />
              <Text style={styles.dividerText}>Don't have an account?</Text>
              <View style={styles.divider} />
            </View>

            {/* Subscribe link */}
            <TouchableOpacity
              style={styles.subscribeBtn}
              onPress={() => navigation.navigate('Subscription')}
              activeOpacity={0.85}
            >
              <Text style={styles.subscribeBtnText}>Subscribe to get an account →</Text>
            </TouchableOpacity>

          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: T.bg },
  kav:    { flex: 1 },
  scroll: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 40,
    paddingVertical: 80,
  },

  card: {
    backgroundColor: '#fff',
    borderRadius: 28,
    padding: 36,
    width: '100%',
    maxWidth: 500,
    alignItems: 'center',
    gap: 16,
    ...shadow,
  },

  iconWrap: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: 'rgba(26,42,108,0.07)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  icon: { fontSize: 34 },

  title: { fontSize: 26, fontWeight: '900', color: NAVY, textAlign: 'center' },
  sub:   { fontSize: 13, color: T.muted, textAlign: 'center', lineHeight: 20, marginTop: -4 },

  fieldWrap: { width: '100%', gap: 6 },
  fieldLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: T.muted,
    letterSpacing: 1,
    textTransform: 'uppercase',
  },
  input: {
    backgroundColor: T.bg,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: T.border,
    paddingVertical: 16,
    paddingHorizontal: 18,
    fontSize: 18,
    fontWeight: '700',
    color: NAVY,
    width: '100%',
    letterSpacing: 1,
  },

  errorBox: {
    width: '100%',
    backgroundColor: 'rgba(239,68,68,0.08)',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(239,68,68,0.25)',
    paddingVertical: 10,
    paddingHorizontal: 14,
  },
  errorText: { fontSize: 13, fontWeight: '600', color: '#b91c1c' },

  loginBtn: {
    width: '100%',
    backgroundColor: NAVY,
    borderRadius: 14,
    paddingVertical: 18,
    alignItems: 'center',
    marginTop: 4,
  },
  loginBtnText: { color: '#fff', fontSize: 17, fontWeight: '800' },

  dividerRow: { flexDirection: 'row', alignItems: 'center', gap: 10, width: '100%' },
  divider:    { flex: 1, height: 1, backgroundColor: T.border },
  dividerText:{ fontSize: 12, color: T.muted, fontWeight: '600' },

  subscribeBtn: {
    width: '100%',
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: T.border,
    paddingVertical: 14,
    alignItems: 'center',
    backgroundColor: 'rgba(26,42,108,0.04)',
  },
  subscribeBtnText: { fontSize: 14, fontWeight: '700', color: NAVY },
});
