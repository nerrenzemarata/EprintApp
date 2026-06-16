import React, { useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, StyleSheet,
  SafeAreaView, ActivityIndicator,
} from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RootStackParamList } from '../../types';
import { validateAdmin } from '../../database';
import { T, shadow, common } from '../../theme';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'AdminLogin'>;
};

export default function AdminLoginScreen({ navigation }: Props) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading]   = useState(false);
  const [error, setError]       = useState('');

  const handleLogin = async () => {
    if (!username || !password) { setError('Enter username and password.'); return; }
    setError('');
    setLoading(true);
    try {
      const valid = await validateAdmin(username, password);
      if (valid) {
        navigation.replace('AdminDashboard');
      } else {
        setError('Invalid username or password.');
      }
    } catch {
      setError('Login failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <SafeAreaView style={styles.screen}>
      <TouchableOpacity style={common.backBtn} onPress={() => navigation.goBack()}>
        <Text style={common.backBtnText}>← Back</Text>
      </TouchableOpacity>

      <View style={styles.center}>
        {/* Logo mark */}
        <View style={styles.logoRow}>
          <Text style={styles.logoE}>E</Text>
          <Text style={styles.logoPrint}>PRINT</Text>
        </View>
        <Text style={styles.logoSub}>ADMIN PORTAL</Text>

        {/* Card */}
        <View style={styles.card}>
          <View style={styles.iconWrap}>
            <Text style={styles.icon}>🔐</Text>
          </View>
          <Text style={styles.cardTitle}>Admin Access</Text>

          <View style={styles.fieldWrap}>
            <Text style={styles.fieldLabel}>USERNAME</Text>
            <TextInput
              style={styles.input}
              value={username}
              onChangeText={t => { setUsername(t); setError(''); }}
              placeholder="admin"
              placeholderTextColor={T.muted}
              autoCapitalize="none"
              autoCorrect={false}
            />
          </View>

          <View style={styles.fieldWrap}>
            <Text style={styles.fieldLabel}>PASSWORD</Text>
            <TextInput
              style={styles.input}
              value={password}
              onChangeText={t => { setPassword(t); setError(''); }}
              placeholder="••••••••"
              placeholderTextColor={T.muted}
              secureTextEntry
              autoCapitalize="none"
            />
          </View>

          {error ? <Text style={styles.errorText}>{error}</Text> : null}

          <TouchableOpacity
            style={[styles.loginBtn, loading && { opacity: 0.7 }]}
            onPress={handleLogin}
            disabled={loading}
            activeOpacity={0.85}
          >
            {loading
              ? <ActivityIndicator color="#fff" />
              : <Text style={styles.loginBtnText}>Login</Text>
            }
          </TouchableOpacity>

          <Text style={styles.hint}>Default: admin / admin123</Text>
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: T.bg },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 40,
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
    ...shadow,
  },

  iconWrap: {
    width: 72, height: 72, borderRadius: 20,
    backgroundColor: T.bg,
    alignItems: 'center', justifyContent: 'center',
    marginBottom: 4,
  },
  icon:      { fontSize: 36 },
  cardTitle: { fontSize: 20, fontWeight: '800', color: T.navy, marginBottom: 4 },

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
  },
  loginBtnText: { color: '#fff', fontSize: 16, fontWeight: '800' },

  hint: { fontSize: 12, color: T.muted, fontWeight: '600' },
});
