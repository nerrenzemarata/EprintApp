import React, { useEffect } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, SafeAreaView, StatusBar,
  PermissionsAndroid, Platform, Alert,
} from 'react-native';
import Svg, { Rect, Path, Circle, Line } from 'react-native-svg';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RootStackParamList } from '../types';
import { T, shadow } from '../theme';
import HexBackground from '../components/HexBackground';
import { FileServer } from '../../modules/file-server';

const CAMERA_PORT = 8082;

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'Home'>;
};

export default function HomeScreen({ navigation }: Props) {
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        if (Platform.OS === 'android') {
          const results = await PermissionsAndroid.requestMultiple([
            PermissionsAndroid.PERMISSIONS.CAMERA,
            PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
          ]);
          if (!mounted) return;
          if (results[PermissionsAndroid.PERMISSIONS.CAMERA] !== PermissionsAndroid.RESULTS.GRANTED) {
            Alert.alert('Camera', 'Permission denied — camera monitoring disabled.');
            return;
          }
        }
        const ip = await FileServer.getLocalIp();
        await FileServer.startCameraServer(CAMERA_PORT);
        if (mounted) Alert.alert('Camera Ready', `Open in browser:\nhttp://${ip}:${CAMERA_PORT}/cam`);
      } catch (e: any) {
        if (mounted) Alert.alert('Camera Error', e?.message ?? String(e));
      }
    })();
    return () => {
      mounted = false;
      FileServer.stopCameraServer().catch(() => {});
    };
  }, []);
  return (
    <SafeAreaView style={styles.screen}>
      <HexBackground />
      <StatusBar backgroundColor="transparent" translucent barStyle="dark-content" />

      <View style={styles.main}>

        {/* Logo */}
        <View style={styles.logoWrap}>
          <Text style={styles.logoText}>
            <Text style={styles.logoE}>E</Text>
            <Text style={styles.logoDash}>-</Text>
            <Text style={styles.logoPrint}>PRINT</Text>
          </Text>
          <Text style={styles.logoSub}>VENDO PRINTING</Text>
        </View>

        {/* START PRINT button */}
        <TouchableOpacity
          style={styles.homeBtn}
          onPress={() => navigation.navigate('FileSendOptions')}
          activeOpacity={0.85}
        >
          <View style={styles.hbIcon}>
            <Svg width={46} height={46} viewBox="0 0 46 46" fill="none">
              <Rect x="9" y="5" width="28" height="16" rx="2" stroke={T.navy} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
              <Path d="M9 25H7a4 4 0 0 0-4 4v8a2 2 0 0 0 2 2h36a2 2 0 0 0 2-2v-8a4 4 0 0 0-4-4H37" stroke={T.navy} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
              <Rect x="9" y="29" width="28" height="12" rx="2" stroke={T.navy} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
              <Circle cx="36" cy="27" r="1.5" fill={T.navy}/>
            </Svg>
          </View>
          <View style={styles.hbContent}>
            <Text style={styles.hbTitle}>START PRINT</Text>
            <Text style={styles.hbSub}>Browse files from your device</Text>
          </View>
        </TouchableOpacity>

        {/* PHOTOCOPY button */}
        <TouchableOpacity
          style={styles.homeBtn}
          onPress={() => navigation.navigate('Photocopy')}
          activeOpacity={0.85}
        >
          <View style={styles.hbIcon}>
            <Svg width={46} height={46} viewBox="0 0 46 46" fill="none">
              <Rect x="3" y="16" width="40" height="14" rx="4" stroke={T.navy} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
              <Path d="M10 16v-5a2 2 0 0 1 2-2h22a2 2 0 0 1 2 2v5" stroke={T.navy} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
              <Path d="M10 30v5a2 2 0 0 0 2 2h22a2 2 0 0 0 2-2v-5" stroke={T.navy} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
              <Line x1="11" y1="23" x2="35" y2="23" stroke={T.navy} strokeWidth="2.5" strokeLinecap="round"/>
              <Circle cx="38" cy="23" r="2" fill={T.navy}/>
            </Svg>
          </View>
          <View style={styles.hbContent}>
            <Text style={[styles.hbTitle, styles.hbTitlePhoto]}>Photocopy</Text>
            <Text style={styles.hbSub}>Scan and Print documents</Text>
          </View>
        </TouchableOpacity>

        {/* 2×2 PHOTO button */}
        <TouchableOpacity
          style={styles.homeBtn}
          onPress={() => navigation.navigate('Photo2x2')}
          activeOpacity={0.85}
        >
          <View style={styles.hbIcon}>
            <Svg width={46} height={46} viewBox="0 0 46 46" fill="none">
              {/* Camera body */}
              <Rect x="4" y="14" width="38" height="26" rx="4" stroke={T.navy} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
              {/* Lens */}
              <Circle cx="23" cy="27" r="8" stroke={T.navy} strokeWidth="2.5"/>
              <Circle cx="23" cy="27" r="4" stroke={T.navy} strokeWidth="2"/>
              {/* Shutter bump */}
              <Path d="M16 14v-3a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v3" stroke={T.navy} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
              {/* Flash dot */}
              <Circle cx="36" cy="21" r="2" fill={T.navy}/>
            </Svg>
          </View>
          <View style={styles.hbContent}>
            <Text style={styles.hbTitle}>2×2 PHOTO</Text>
            <Text style={styles.hbSub}>Passport &amp; ID photos</Text>
          </View>
        </TouchableOpacity>

        {/* Templates button */}
        <TouchableOpacity
          style={styles.tmplBtn}
          onPress={() => navigation.navigate('Templates')}
          activeOpacity={0.85}
        >
          <Text style={styles.tmplBtnIcon}>📋</Text>
          <Text style={styles.tmplBtnText}>My Templates — Open a Saved File</Text>
        </TouchableOpacity>

        {/* Info cards row */}
        <View style={styles.infoRow}>
          <View style={styles.infoCard}>
            <Text style={styles.infoIcon}>💵</Text>
            <View>
              <Text style={styles.infoTitle}>Affordable Pricing</Text>
              <Text style={styles.infoSub}>₱4 per Page</Text>
            </View>
          </View>
          <View style={styles.infoCard}>
            <Text style={styles.infoIcon}>⚡</Text>
            <View>
              <Text style={styles.infoTitle}>Quick Service</Text>
              <Text style={styles.infoSub}>Print in minutes</Text>
            </View>
          </View>
          <View style={styles.infoCard}>
            <Text style={styles.infoIcon}>🔒</Text>
            <View>
              <Text style={styles.infoTitle}>Secure</Text>
              <Text style={styles.infoSub}>Files auto-deleted</Text>
            </View>
          </View>
        </View>

        {/* We Accept */}
        <View style={styles.acceptWrap}>
          <Text style={styles.acceptLbl}>We Accept:</Text>
          <View style={styles.acceptPills}>
            <View style={styles.pill}><Text style={styles.pillText}>💵 Cash</Text></View>
            <View style={styles.pill}><Text style={[styles.pillText, { color: '#1572E8' }]}>📱 GCash</Text></View>
            <View style={styles.pill}><Text style={styles.pillText}>🪙 Coin</Text></View>
          </View>
          <Text style={styles.touchHint}>Touch screen to begin</Text>
        </View>

      </View>

      {/* Admin hidden tap */}
      <TouchableOpacity
        style={styles.adminTap}
        onPress={() => navigation.navigate('AdminLogin')}
      >
        <Text style={styles.adminTapText}>Admin</Text>
      </TouchableOpacity>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: T.bg,
  },
  main: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 40,
    paddingVertical: 16,
    gap: 12,
  },
  logoWrap: {
    alignItems: 'center',
    marginBottom: 4,
  },
  logoText: {
    fontSize: 56,
    fontWeight: '900',
    lineHeight: 64,
  },
  logoE:     { color: '#4a5fa8' },
  logoDash:  { color: T.gold },
  logoPrint: { color: T.gold },
  logoSub: {
    fontSize: 13,
    fontWeight: '700',
    color: '#8a9bc8',
    letterSpacing: 6,
    textTransform: 'uppercase',
  },
  homeBtn: {
    width: '80%',
    maxWidth: 500,
    backgroundColor: T.card,
    borderRadius: 24,
    paddingVertical: 20,
    paddingHorizontal: 28,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 18,
    ...shadow,
  },
  hbIcon: {
    width: 56,
    height: 56,
    borderRadius: 14,
    backgroundColor: T.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
hbContent: { flex: 1 },
  hbTitle: {
    fontSize: 26,
    fontWeight: '900',
    color: T.navy,
    lineHeight: 28,
  },
  hbTitlePhoto: { fontSize: 28 },
  hbSub: {
    fontSize: 12,
    color: T.muted,
    marginTop: 3,
    fontWeight: '600',
  },
  tmplBtn: {
    width: '80%',
    maxWidth: 500,
    paddingVertical: 12,
    paddingHorizontal: 24,
    borderRadius: 16,
    borderWidth: 2,
    borderStyle: 'dashed',
    borderColor: 'rgba(26,42,108,0.25)',
    backgroundColor: 'rgba(255,255,255,0.6)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  tmplBtnIcon: { fontSize: 18 },
  tmplBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: T.navy,
  },
  infoRow: {
    flexDirection: 'row',
    gap: 12,
    width: '80%',
    maxWidth: 500,
  },
  infoCard: {
    flex: 1,
    backgroundColor: T.card,
    borderRadius: 16,
    borderWidth: 1.5,
    borderColor: T.border,
    paddingVertical: 12,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    elevation: 2,
    shadowColor: T.navy,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.07,
    shadowRadius: 6,
  },
  infoIcon: { fontSize: 24 },
  infoTitle: { fontSize: 12, fontWeight: '800', color: T.navy },
  infoSub:   { fontSize: 10, color: T.muted, fontWeight: '600', marginTop: 1 },
  acceptWrap: {
    alignItems: 'center',
    gap: 6,
  },
  acceptLbl: {
    fontSize: 14,
    fontWeight: '800',
    color: T.navy,
  },
  acceptPills: {
    flexDirection: 'row',
    gap: 20,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  pillText: {
    fontSize: 13,
    fontWeight: '700',
    color: T.navy,
  },
  touchHint: {
    fontSize: 11,
    fontWeight: '700',
    color: T.muted,
    letterSpacing: 0.4,
    marginTop: 2,
  },
  adminTap: {
    position: 'absolute',
    bottom: 12,
    right: 16,
    padding: 8,
  },
  adminTapText: {
    fontSize: 11,
    fontWeight: '700',
    color: 'rgba(26,42,108,0.2)',
  },
});
