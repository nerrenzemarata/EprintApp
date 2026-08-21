import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, StyleSheet } from 'react-native';
import * as Brightness from 'expo-brightness';
import { getSetting } from '../database';

const DEFAULT_IDLE_TIMEOUT_MS = 10_000;
const AWAKE_BRIGHTNESS = 0.8;
const DIM_BRIGHTNESS = 0.1;
const SAVER_MODE_POLL_MS = 5000;

export default function IdleScreenSaver({ children }: { children: React.ReactNode }) {
  const [dimmed, setDimmed] = useState(false);
  const [saverModeOn, setSaverModeOn] = useState(false);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dimmedRef = useRef(false);
  const idleTimeoutMsRef = useRef(DEFAULT_IDLE_TIMEOUT_MS);

  const wake = useCallback(() => {
    if (dimmedRef.current) {
      dimmedRef.current = false;
      setDimmed(false);
      Brightness.setBrightnessAsync(AWAKE_BRIGHTNESS).catch(() => {});
    }
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    idleTimerRef.current = setTimeout(() => {
      dimmedRef.current = true;
      setDimmed(true);
      Brightness.setBrightnessAsync(DIM_BRIGHTNESS).catch(() => {});
    }, idleTimeoutMsRef.current);
  }, []);

  useEffect(() => {
    Brightness.setBrightnessAsync(AWAKE_BRIGHTNESS).catch(() => {});
    wake();
    return () => {
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    };
  }, [wake]);

  useEffect(() => {
    let mounted = true;
    const check = async () => {
      try {
        const [saverMode, dimDelaySec] = await Promise.all([
          getSetting('screen_saver_mode', '0'),
          getSetting('screen_dim_delay_seconds', '10'),
        ]);
        if (!mounted) return;
        setSaverModeOn(saverMode === '1');
        const seconds = parseFloat(dimDelaySec);
        idleTimeoutMsRef.current = (isNaN(seconds) || seconds <= 0 ? 10 : seconds) * 1000;
      } catch (_) {}
    };
    check();
    const poll = setInterval(check, SAVER_MODE_POLL_MS);
    return () => {
      mounted = false;
      clearInterval(poll);
    };
  }, []);

  const idleTouchProps = {
    onStartShouldSetResponderCapture: () => {
      wake();
      return false;
    },
    onMoveShouldSetResponderCapture: () => {
      wake();
      return false;
    },
  };

  return (
    <View style={styles.fill} {...idleTouchProps}>
      {children}
      {dimmed && saverModeOn && <View style={styles.overlay} {...idleTouchProps} />}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: '#000',
    zIndex: 999,
    elevation: 999,
  },
});
