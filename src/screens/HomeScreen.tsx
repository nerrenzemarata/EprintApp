import React, { useEffect, useCallback, useState, useRef } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, SafeAreaView, StatusBar,
  BackHandler, Animated,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import Svg, { Rect, Path, Circle, Line } from 'react-native-svg';
import { WebView } from 'react-native-webview';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RootStackParamList } from '../types';
import { T, shadow } from '../theme';
import HexBackground from '../components/HexBackground';
import { getSetting } from '../database';
import { sweepAbandonedUploads } from '../services/fileCleanup';
import {
  HomeSlide, ChooseFileSlide, PrintOptionsSlide, PaymentSlide, PrintingSlide, CompletedSlide,
} from '../components/IdlePreviews';

// Polled while Home is focused so a remote "Disable System" from the admin
// phone takes effect on the kiosk without needing an app restart.
const SYSTEM_CHECK_MS = 8000;

const IDLE_TIMEOUT_MS = 30_000;
const TUTORIAL_STEP_MS = 5000;

// Same always-on native camera stream the Admin "Camera" tab watches
// remotely (started at boot in App.tsx) — reused here for a small selfie
// preview so customers can see themselves before touching the screen.
// Mirrored via CSS since the raw feed isn't flipped for a "look in a mirror"
// selfie feel, unlike expo-camera's CameraView which mirrors automatically.
const CAMERA_PORT = 8082;
const SELFIE_STREAM_HTML = `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
  <style>html,body{margin:0;padding:0;background:#0f1a4a;height:100%;overflow:hidden}
  img{width:100%;height:100%;object-fit:cover;display:block;transform:scaleX(-1)}</style></head>
  <body><img src="http://127.0.0.1:${CAMERA_PORT}/stream"
    onerror="window.ReactNativeWebView.postMessage('error')"
    onload="window.ReactNativeWebView.postMessage('loaded')"></body></html>`;
// Full-page recreations of the actual customer-flow screens (see
// src/components/IdlePreviews.tsx) — not just icon+text summaries, so this
// shows what each real screen looks like, in order.
const TUTORIAL_SLIDES = [HomeSlide, ChooseFileSlide, PrintOptionsSlide, PaymentSlide, PrintingSlide, CompletedSlide];

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'Home'>;
};

export default function HomeScreen({ navigation }: Props) {
  const [systemEnabled, setSystemEnabled] = useState(true);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const [cameraPreviewOn, setCameraPreviewOn] = useState(true);
  const [cameraStreamError, setCameraStreamError] = useState(false);
  const [cameraStreamKey, setCameraStreamKey] = useState(0);
  const cameraRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [idle, setIdle] = useState(false);
  const [tutorialStep, setTutorialStep] = useState(0);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // One Animated.Value per slide, permanently bound to that slide's own
  // Animated.View for the component's whole lifetime — never reassigned to a
  // different view. Earlier this reused a single shared Animated.Value and
  // swapped which slide it was bound to via a ternary in the render; on
  // Android that reconnect (detaching the native-driven node from one view
  // and attaching it to another) causes a visible flash of the outgoing
  // slide popping back to full opacity right before the real transition.
  // Per-slide values plus animating outgoing/incoming together removes that
  // reconnect entirely and gives a real crossfade instead of a hard cut.
  const slideOpacities = useRef(
    TUTORIAL_SLIDES.map((_, i) => new Animated.Value(i === 0 ? 1 : 0))
  ).current;
  const stepRef = useRef(0);

  const resetIdleTimer = useCallback(() => {
    setIdle(false);
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    idleTimerRef.current = setTimeout(() => setIdle(true), IDLE_TIMEOUT_MS);
  }, []);

  // Any touch anywhere on the screen — buttons included — resets the idle
  // clock and dismisses the tutorial loop if it's showing. Using the
  // responder *capture* phase (which fires before any child claims the
  // touch) and always returning false means this never actually intercepts
  // the gesture, so every button keeps working normally underneath it.
  const idleTouchProps = {
    onStartShouldSetResponderCapture: () => { resetIdleTimer(); return false; },
    onMoveShouldSetResponderCapture: () => { resetIdleTimer(); return false; },
  };

  useFocusEffect(
    useCallback(() => {
      resetIdleTimer();
      return () => { if (idleTimerRef.current) clearTimeout(idleTimerRef.current); };
    }, [resetIdleTimer])
  );

  // Retry the stream (e.g. camera server was mid-restart) whenever the admin
  // toggle flips back on.
  useEffect(() => {
    if (cameraPreviewOn) setCameraStreamError(false);
  }, [cameraPreviewOn]);

  // The MJPEG feed can drop momentarily (camera server restarting, briefly
  // busy with the 2x2 photo screen, etc.) — without a retry, one dropped
  // frame's onerror used to hide the preview for good until something else
  // (admin toggling the setting, or a full remount) happened to reset it,
  // with no indication to anyone that it had silently died. Auto-retry every
  // 5s while errored, bumping the key to force the WebView to reload the
  // stream from scratch.
  useEffect(() => {
    if (!cameraStreamError) return;
    cameraRetryTimerRef.current = setTimeout(() => {
      setCameraStreamKey(k => k + 1);
      setCameraStreamError(false);
    }, 5000);
    return () => {
      if (cameraRetryTimerRef.current) clearTimeout(cameraRetryTimerRef.current);
    };
  }, [cameraStreamError]);

  // Auto-cycle the "how to use" steps while idle. All slides stay mounted
  // (see render below); each step crossfades the outgoing slide's own
  // opacity to 0 while fading the incoming slide's own opacity to 1, in
  // parallel — a real crossfade, not a hard cut followed by a fade-in.
  useEffect(() => {
    if (!idle) {
      stepRef.current = 0;
      setTutorialStep(0);
      slideOpacities.forEach((v, i) => v.setValue(i === 0 ? 1 : 0));
      return;
    }
    const interval = setInterval(() => {
      const current = stepRef.current;
      const next = (current + 1) % TUTORIAL_SLIDES.length;
      Animated.parallel([
        Animated.timing(slideOpacities[current], { toValue: 0, duration: 500, useNativeDriver: true }),
        Animated.timing(slideOpacities[next], { toValue: 1, duration: 500, useNativeDriver: true }),
      ]).start();
      stepRef.current = next;
      setTutorialStep(next);
    }, TUTORIAL_STEP_MS);
    return () => clearInterval(interval);
  }, [idle]);

  // Re-checked on focus + polled while idle on Home, so an admin flipping
  // "Disable System" from their phone takes effect without an app restart.
  useFocusEffect(
    useCallback(() => {
      let mounted = true;
      const check = async () => {
        try {
          const v = await getSetting('system_enabled', '1');
          if (mounted) setSystemEnabled(v !== '0');
        } catch (_) {}
        try {
          const cam = await getSetting('home_camera_preview_enabled', '1');
          if (mounted) setCameraPreviewOn(cam !== '0');
        } catch (_) {}
      };
      check();
      pollRef.current = setInterval(check, SYSTEM_CHECK_MS);
      // Landing back on Home means whatever flow was in progress (QR/Bluetooth
      // upload, print, etc.) is over — a natural checkpoint to sweep any file
      // that was received but never printed.
      sweepAbandonedUploads().catch(() => {});
      return () => {
        mounted = false;
        if (pollRef.current) clearInterval(pollRef.current);
      };
    }, [])
  );

  // Home is the root of the stack — Android's default Back behavior here is to
  // finish the activity, which is exactly the exit LockTask/kiosk mode is
  // supposed to prevent. LockTask itself only blocks Home/Recents/notification
  // shade, not the Back button — that's left to the app, so swallow it here.
  // Scoped to focus (not a plain useEffect) so Back still works normally on
  // every other screen in the stack.
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => true);
      return () => sub.remove();
    }, [])
  );

  return (
    <SafeAreaView style={styles.screen}>
      <HexBackground />
      <StatusBar backgroundColor="transparent" translucent barStyle="dark-content" />

      <View style={{ flex: 1 }} {...idleTouchProps}>
      {idle && systemEnabled ? (
        <View style={{ flex: 1 }}>
          {/* All slides stay mounted the whole time idle is showing — only
              the current one's opacity animates. Swapping which single
              component was mounted per-step caused a visible stutter, since
              building a whole new detailed layout mid-fade takes a few frames. */}
          {TUTORIAL_SLIDES.map((SlideComp, i) => (
            <Animated.View
              key={i}
              pointerEvents="none"
              // Android-only: without this, the elevation shadows on each
              // slide's cards don't fade in step with the opacity animation —
              // they flash as a hard black outline/stroke mid-crossfade
              // instead of scaling down smoothly with the rest of the view.
              needsOffscreenAlphaCompositing
              style={[StyleSheet.absoluteFill, { opacity: slideOpacities[i] }]}
            >
              <SlideComp />
            </Animated.View>
          ))}
          <View style={styles.idleFooter}>
            <View style={styles.idleDots}>
              {TUTORIAL_SLIDES.map((_, i) => (
                <View key={i} style={[styles.idleDot, i === tutorialStep && styles.idleDotActive]} />
              ))}
            </View>
            <Text style={styles.touchHint}>👆 Tap anywhere to begin</Text>
          </View>
        </View>
      ) : (
      <View style={[styles.main, !systemEnabled && { justifyContent: 'flex-start', paddingTop: 40 }]}>

        {/* Logo */}
        <View style={styles.logoWrap}>
          <Text style={styles.logoText}>
            <Text style={styles.logoE}>E</Text>
            <Text style={styles.logoDash}>-</Text>
            <Text style={styles.logoPrint}>PRINT</Text>
          </Text>
          <Text style={styles.logoSub}>VENDO PRINTING</Text>
        </View>

        {!systemEnabled && (
          <View style={styles.disabledCard}>
            <Text style={styles.disabledIcon}>⚠️</Text>
            <Text style={styles.disabledTitle}>Temporarily Unavailable</Text>
            <Text style={styles.disabledSub}>
              This kiosk is under maintenance. Please try again shortly.
            </Text>
          </View>
        )}

        {systemEnabled && <>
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

        {/* 2×2 PHOTO — temporarily disabled again by request. Fully working
            (camera capture, USB/Bluetooth/QR upload, 6 packages, per-format
            admin pricing, direct-IPP printing) — kept here commented out so
            it can be re-enabled by swapping this block back in.

        <TouchableOpacity style={styles.homeBtn} onPress={() => navigation.navigate('Photo2x2')} activeOpacity={0.85}>
          <View style={styles.hbIcon}>
            <Svg width={46} height={46} viewBox="0 0 46 46" fill="none">
              <Rect x="4" y="14" width="38" height="26" rx="4" stroke={T.navy} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
              <Circle cx="23" cy="27" r="8" stroke={T.navy} strokeWidth="2.5"/>
              <Circle cx="23" cy="27" r="4" stroke={T.navy} strokeWidth="2"/>
              <Path d="M16 14v-3a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v3" stroke={T.navy} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
              <Circle cx="36" cy="21" r="2" fill={T.navy}/>
            </Svg>
          </View>
          <View style={styles.hbContent}>
            <Text style={styles.hbTitle}>2×2 PHOTO</Text>
            <Text style={styles.hbSub}>Passport &amp; ID photos</Text>
          </View>
        </TouchableOpacity>
        */}
        <View style={[styles.homeBtn, styles.homeBtnDisabled]}>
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
            <View style={styles.hbTitleRow}>
              <Text style={styles.hbTitle}>2×2 PHOTO</Text>
              <View style={styles.comingSoonBadge}>
                <Text style={styles.comingSoonBadgeText}>COMING SOON</Text>
              </View>
            </View>
            <Text style={styles.hbSub}>Passport &amp; ID photos</Text>
          </View>
        </View>

        {/* Templates button — temporarily disabled */}
        <View style={[styles.tmplBtn, styles.homeBtnDisabled]}>
          <Text style={styles.tmplBtnIcon}>📋</Text>
          <Text style={styles.tmplBtnText}>My Templates — Coming Soon</Text>
        </View>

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
            <View style={styles.pill}><Text style={styles.pillText}>🪙 Coin</Text></View>
          </View>
          <Text style={styles.touchHint}>Touch screen to begin</Text>
        </View>
        </>}

      </View>
      )}
      </View>

      {/* Standby selfie preview — lets customers see themselves before they
          touch anything. Reuses the always-on native camera stream (started
          at boot in App.tsx) that the Admin "Camera" tab also watches. */}
      {cameraPreviewOn && (
        <View style={styles.selfieBox} pointerEvents="none">
          {cameraStreamError ? (
            <View style={styles.selfieRetryWrap}>
              <Text style={styles.selfieRetryIcon}>📷</Text>
              <Text style={styles.selfieRetryText}>Reconnecting…</Text>
            </View>
          ) : (
            <WebView
              key={cameraStreamKey}
              source={{ html: SELFIE_STREAM_HTML }}
              style={styles.selfieWebview}
              scrollEnabled={false}
              javaScriptEnabled
              onMessage={(e) => { if (e.nativeEvent.data === 'error') setCameraStreamError(true); }}
            />
          )}
        </View>
      )}

      {/* Admin hidden tap — fully invisible, same corner + hit area as before */}
      <TouchableOpacity
        style={styles.adminTap}
        onPress={() => navigation.navigate('AdminLogin')}
      />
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
  hbTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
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
  homeBtnDisabled: { opacity: 0.5 },
  disabledCard: {
    width: '85%',
    maxWidth: 700,
    backgroundColor: T.card,
    borderRadius: 28,
    paddingVertical: 56,
    paddingHorizontal: 32,
    alignItems: 'center',
    gap: 14,
    ...shadow,
  },
  disabledIcon:  { fontSize: 140, marginBottom: 4, width: '100%', textAlign: 'center' },
  disabledTitle: { fontSize: 28, fontWeight: '800', color: T.navy, textAlign: 'center' },
  disabledSub:   { fontSize: 16, color: T.muted, fontWeight: '600', textAlign: 'center', lineHeight: 23 },
  comingSoonBadge: {
    backgroundColor: T.gold,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  comingSoonBadgeText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#fff',
    letterSpacing: 0.5,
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
  idleFooter: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    gap: 10,
    paddingBottom: 28,
  },
  idleDots: {
    flexDirection: 'row',
    gap: 8,
  },
  idleDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: 'rgba(26,42,108,0.18)',
  },
  idleDotActive: {
    backgroundColor: T.gold,
    width: 22,
  },
  selfieBox: {
    position: 'absolute',
    top: 16,
    right: 16,
    width: 96,
    height: 96,
    borderRadius: 20,
    overflow: 'hidden',
    borderWidth: 3,
    borderColor: T.gold,
    backgroundColor: '#0f1a4a',
    zIndex: 20,
    elevation: 8,
  },
  selfieWebview: {
    flex: 1,
    backgroundColor: 'transparent',
  },
  selfieRetryWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  selfieRetryIcon: {
    fontSize: 22,
    opacity: 0.5,
  },
  selfieRetryText: {
    fontSize: 9,
    fontWeight: '700',
    color: 'rgba(255,255,255,0.7)',
    textAlign: 'center',
  },
  adminTap: {
    position: 'absolute',
    top: 12,
    left: 16,
    width: 60,
    height: 40,
  },
});
