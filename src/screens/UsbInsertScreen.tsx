import React, { useRef, useEffect, useState } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, SafeAreaView, Animated,
} from 'react-native';
import Svg, { Rect, Circle } from 'react-native-svg';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RootStackParamList } from '../types';
import { UsbStorage } from '../../modules/usb-storage';
import { T, shadow, common } from '../theme';
import StepBar from '../components/StepBar';
import HexBackground from '../components/HexBackground';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'UsbInsert'>;
};

export default function UsbInsertScreen({ navigation }: Props) {
  const bounceAnim = useRef(new Animated.Value(0)).current;
  const [status, setStatus] = useState<'waiting' | 'detected' | 'loading'>('waiting');

  // Bounce animation
  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(bounceAnim, { toValue: -14, duration: 900, useNativeDriver: true }),
        Animated.timing(bounceAnim, { toValue: 0,   duration: 900, useNativeDriver: true }),
      ])
    ).start();
  }, []);

  useEffect(() => {
    let cancelled = false;

    const goToFiles = () => {
      if (!cancelled) {
        setStatus('detected');
        setTimeout(() => {
          // replace (not navigate) so this screen leaves the stack — otherwise its
          // background poll/listener keeps firing after we've moved on, and going
          // Back from FileSelection just bounces straight back here and re-forwards,
          // forcing the user to "pick a file" again with no way to actually go back.
          if (!cancelled) navigation.replace('FileSelection', { source: 'local' });
        }, 600);
      }
    };

    // Check immediately
    UsbStorage.isUsbMounted().then(mounted => {
      if (mounted && !cancelled) goToFiles();
    }).catch(() => {});

    // Native hot-plug listener
    const sub = UsbStorage.addUsbMountedListener(() => goToFiles());

    // JS-level polling every 2.5 s as fallback
    const poll = setInterval(() => {
      if (cancelled) return;
      UsbStorage.isUsbMounted().then(mounted => {
        if (mounted && !cancelled) { clearInterval(poll); goToFiles(); }
      }).catch(() => {});
    }, 2500);

    return () => {
      cancelled = true;
      sub.remove();
      clearInterval(poll);
    };
  }, []);

  const labelText =
    status === 'detected' ? 'USB Detected! Loading files…' :
    status === 'loading'  ? 'Loading files…' :
    'Insert Your Flashdrive';

  const subText =
    status !== 'waiting'
      ? ''
      : 'Connect your USB drive to the kiosk — files will load automatically.';

  return (
    <SafeAreaView style={styles.screen}>
      <HexBackground />

      <TouchableOpacity style={common.backBtn} onPress={() => navigation.goBack()}>
        <Text style={common.backBtnText}>← Back</Text>
      </TouchableOpacity>

      {/* Watermark left */}
      <View style={[styles.watermark, styles.watermarkLeft]} pointerEvents="none">
        <Text style={styles.wmText}>
          <Text style={styles.wmE}>E</Text>
          <Text style={styles.wmGold}>-P</Text>
          <Text style={styles.wmE}>RINT</Text>
        </Text>
        <Text style={styles.wmSub}>VENDO PRINTING</Text>
      </View>

      {/* Watermark right */}
      <View style={[styles.watermark, styles.watermarkRight]} pointerEvents="none">
        <Text style={styles.wmText}>
          <Text style={styles.wmE}>E</Text>
          <Text style={styles.wmGold}>-P</Text>
          <Text style={styles.wmE}>RINT</Text>
        </Text>
        <Text style={styles.wmSub}>VENDO PRINTING</Text>
      </View>

      <View style={styles.main}>
        <View style={styles.card}>
          <Text style={styles.title}>{labelText}</Text>

          <Animated.View style={[
            { transform: [{ translateY: bounceAnim }] },
            status === 'detected' && { opacity: 0.6 },
          ]}>
            <Svg width={100} height={130} viewBox="0 0 100 130" fill="none">
              <Rect x="25" y="0" width="50" height="30" rx="5" fill="#263238"/>
              <Rect x="32" y="5" width="14" height="18" rx="2" fill="#b0bec5"/>
              <Rect x="54" y="5" width="14" height="18" rx="2" fill="#b0bec5"/>
              <Rect x="18" y="30" width="64" height="90" rx="8" fill="#37474f"/>
              <Rect x="18" y="30" width="12" height="90" rx="4" fill="white" fillOpacity={0.06}/>
              <Circle
                cx="50" cy="90" r="8"
                fill={status === 'detected' ? '#22c55e' : '#22c55e'}
              />
            </Svg>
          </Animated.View>

          {subText ? <Text style={styles.sub}>{subText}</Text> : null}

          {status === 'waiting' && (
            <View style={styles.reminderBadge}>
              <Text style={styles.reminderText}>
                📄 Only PDF files are accepted — please convert your files to PDF first.
              </Text>
            </View>
          )}

          {/* Waiting indicator dots */}
          {status === 'waiting' && (
            <View style={styles.dotsRow}>
              <WaitDot delay={0} />
              <WaitDot delay={300} />
              <WaitDot delay={600} />
            </View>
          )}

          {status === 'detected' && (
            <View style={styles.detectedBadge}>
              <Text style={styles.detectedText}>✓ USB Detected</Text>
            </View>
          )}
        </View>
      </View>

      <StepBar active={1} />
    </SafeAreaView>
  );
}

function WaitDot({ delay }: { delay: number }) {
  const anim = useRef(new Animated.Value(0.3)).current;
  useEffect(() => {
    setTimeout(() => {
      Animated.loop(
        Animated.sequence([
          Animated.timing(anim, { toValue: 1,   duration: 500, useNativeDriver: true }),
          Animated.timing(anim, { toValue: 0.3, duration: 500, useNativeDriver: true }),
        ])
      ).start();
    }, delay);
  }, []);
  return (
    <Animated.View style={[styles.dot, { opacity: anim }]} />
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: T.bg },

  watermark: {
    position: 'absolute',
    top: '42%',
    opacity: 0.12,
    alignItems: 'center',
  },
  watermarkLeft:  { left: 20 },
  watermarkRight: { right: 20 },
  wmText: { fontSize: 28, fontWeight: '900' },
  wmE:    { color: '#8a9bc8' },
  wmGold: { color: T.gold },
  wmSub:  { fontSize: 9, fontWeight: '700', color: '#8a9bc8', letterSpacing: 3 },

  main: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 60,
    paddingBottom: 20,
    paddingTop: 60,
  },

  card: {
    width: '100%',
    maxWidth: 600,
    backgroundColor: T.card,
    borderRadius: 28,
    paddingVertical: 52,
    paddingHorizontal: 60,
    alignItems: 'center',
    gap: 24,
    ...shadow,
  },

  title: {
    fontSize: 30,
    fontWeight: '900',
    color: T.navy,
    textAlign: 'center',
  },

  sub: {
    fontSize: 14,
    color: T.muted,
    textAlign: 'center',
    fontWeight: '600',
    lineHeight: 22,
    maxWidth: 340,
  },

  dotsRow: {
    flexDirection: 'row',
    gap: 10,
    alignItems: 'center',
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: T.navy,
  },

  detectedBadge: {
    backgroundColor: 'rgba(34,197,94,0.12)',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(34,197,94,0.3)',
    paddingHorizontal: 20,
    paddingVertical: 8,
  },
  detectedText: {
    fontSize: 14,
    fontWeight: '800',
    color: '#16a34a',
  },

  reminderBadge: {
    backgroundColor: 'rgba(240,180,41,0.14)',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: 'rgba(240,180,41,0.4)',
    paddingHorizontal: 18,
    paddingVertical: 10,
    maxWidth: 360,
  },
  reminderText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: T.navyDark,
    textAlign: 'center',
    lineHeight: 18,
  },
});
