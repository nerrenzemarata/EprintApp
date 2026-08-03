import React, { useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, StyleSheet,
  SafeAreaView, ActivityIndicator, KeyboardAvoidingView, ScrollView, Platform,
} from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RootStackParamList } from '../../types';
import { validateAdmin } from '../../database';
import { T, shadow, common } from '../../theme';
import { Kiosk } from 'kiosk';
import HexBackground from '../../components/HexBackground';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'AdminLogin'>;
};

export default function AdminLoginScreen({ navigation }: Props) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading]   = useState(false);
  const [error, setError]       = useState('');
  const [userFocused, setUserFocused] = useState(false);
  const [passFocused, setPassFocused] = useState(false);

  const handleLogin = async () => {
    if (!username || !password) { setError('Enter username and password.'); return; }
    setError('');
    setLoading(true);
    try {
      const valid = await validateAdmin(username, password);
      if (valid) {
        try { await Kiosk.stopLockTask(); } catch (_) {}
        navigation.replace('AdminDashboard');
      } else {
        setError('Invalid username or password.');
      }
    } catch (err: any) {
      setError(`Login failed: ${err?.message ?? 'Unknown error'}`);
    } finally {
      setLoading(false);
    }
  };

  return (
    <SafeAreaView style={styles.screen}>
      <HexBackground />

      <TouchableOpacity style={common.backBtn} onPress={() => navigation.goBack()}>
        <Text style={common.backBtnText}>← Back</Text>
      </TouchableOpacity>

      {/* Edge-to-edge mode (see MainActivity.kt) stops Android's own
          adjustResize from reliably pushing content clear of the keyboard,
          so it has to be handled here instead. */}
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'android' ? 'height' : 'padding'}
      >
      <ScrollView
        contentContainerStyle={styles.center}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Logo mark */}
        <View style={styles.logoRow}>
          <Text style={styles.logoE}>E</Text>
          <Text style={styles.logoPrint}>PRINT</Text>
        </View>
        <Text style={styles.logoSub}>ADMIN PORTAL</Text>

        {/* Card */}
        <View style={styles.card}>
          {/* Gold glow accent — matches the rest of the app's card styling */}
          <View style={styles.glowAccent} pointerEvents="none" />

          <View style={styles.iconRing}>
            <View style={styles.iconWrap}>
              <Text style={styles.icon}>🔐</Text>
            </View>
          </View>
          <Text style={styles.cardTitle}>Admin Access</Text>
          <Text style={styles.cardSub}></Text>

          <View style={styles.fieldWrap}>
            <Text style={styles.fieldLabel}>USERNAME</Text>
            <TextInput
              style={[styles.input, userFocused && styles.inputFocused]}
              value={username}
              onChangeText={t => { setUsername(t); setError(''); }}
              onFocus={() => setUserFocused(true)}
              onBlur={() => setUserFocused(false)}
              placeholder="admin"
              placeholderTextColor={T.muted}
              autoCapitalize="none"
              autoCorrect={false}
            />
          </View>

          <View style={styles.fieldWrap}>
            <Text style={styles.fieldLabel}>PASSWORD</Text>
            <TextInput
              style={[styles.input, passFocused && styles.inputFocused]}
              value={password}
              onChangeText={t => { setPassword(t); setError(''); }}
              onFocus={() => setPassFocused(true)}
              onBlur={() => setPassFocused(false)}
              placeholder="••••••••"
              placeholderTextColor={T.muted}
              secureTextEntry
              autoCapitalize="none"
            />
          </View>

          {error ? (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>⚠️  {error}</Text>
            </View>
          ) : null}

          <TouchableOpacity
            style={[styles.loginBtn, loading && { opacity: 0.7 }]}
            onPress={handleLogin}
            disabled={loading}
            activeOpacity={0.85}
          >
            {loading
              ? <ActivityIndicator color="#fff" />
              : <Text style={styles.loginBtnText}>Login →</Text>
            }
          </TouchableOpacity>
        </View>
      </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: T.bg },
  center: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 40,
    paddingVertical: 20,
    gap: 6,
  },

  logoRow:   { flexDirection: 'row', alignItems: 'baseline', gap: 2 },
  logoE:     { fontSize: 40, fontWeight: '900', color: '#4a5fa8' },
  logoPrint: { fontSize: 40, fontWeight: '900', color: T.gold },
  logoSub:   { fontSize: 11, fontWeight: '700', color: T.muted, letterSpacing: 5, marginBottom: 20 },

  card: {
    width: '100%',
    maxWidth: 440,
    backgroundColor: T.card,
    borderRadius: 28,
    padding: 32,
    alignItems: 'center',
    gap: 16,
    overflow: 'hidden',
    ...shadow,
  },

  // Radial-glow accent in the top-left corner, matching the card style used
  // elsewhere in the app (e.g. PrintingScreen).
  glowAccent: {
    position: 'absolute',
    top: -60,
    left: -60,
    width: 220,
    height: 220,
    borderRadius: 110,
    backgroundColor: 'rgba(240,180,41,0.14)',
  },

  iconRing: {
    width: 88, height: 88, borderRadius: 26,
    borderWidth: 2, borderColor: 'rgba(240,180,41,0.35)',
    alignItems: 'center', justifyContent: 'center',
    marginBottom: 2,
  },
  iconWrap: {
    width: 72, height: 72, borderRadius: 20,
    backgroundColor: T.bg,
    alignItems: 'center', justifyContent: 'center',
  },
  icon:      { fontSize: 36 },
  cardTitle: { fontSize: 20, fontWeight: '800', color: T.navy },
  cardSub:   {
    fontSize: 12, color: T.muted, fontWeight: '600',
    textAlign: 'center', marginTop: -10, marginBottom: 4, lineHeight: 17,
  },

  fieldWrap: { width: '100%', gap: 6 },
  fieldLabel: {
    fontSize: 10, fontWeight: '700', color: T.muted,
    textTransform: 'uppercase', letterSpacing: 1.2,
  },
  input: {
    width: '100%',
    backgroundColor: T.bg,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: T.border,
    paddingVertical: 14,
    paddingHorizontal: 16,
    fontSize: 15,
    fontWeight: '600',
    color: T.navy,
  },
  inputFocused: {
    borderColor: T.navy,
    backgroundColor: '#fff',
  },

  errorBox: {
    width: '100%',
    backgroundColor: 'rgba(239,68,68,0.08)',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(239,68,68,0.25)',
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  errorText: {
    fontSize: 13, color: T.danger, fontWeight: '600', textAlign: 'center',
  },

  loginBtn: {
    width: '100%',
    backgroundColor: T.navy,
    borderRadius: 14,
    paddingVertical: 16,
    alignItems: 'center',
    marginTop: 4,
    ...shadow,
  },
  loginBtnText: { color: '#fff', fontSize: 16, fontWeight: '800', letterSpacing: 0.3 },

  hint: { fontSize: 12, color: T.muted, fontWeight: '600' },
});
