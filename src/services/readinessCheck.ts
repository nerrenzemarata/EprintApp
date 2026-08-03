/*
 * Shared "auto-detect readiness" logic used by both the tablet Admin
 * Dashboard and the remote web admin (src/services/adminServer.ts) — checks
 * the configured printer and cash acceptor (ESP32), then automatically
 * enables/disables the kiosk (`system_enabled` setting) to match.
 */

import { UsbPrinter } from '../../modules/usb-printer';
import { getPrinterConfig } from './printerConfig';
import { loadESP32IP, checkESP32Reachable } from '../bluetooth/ESP32Service';
import { getSetting, setSetting } from '../database';
import {
  alertEsp32NotDetected, alertEsp32Detected,
  alertPrinterNotDetected, alertPrinterDetected,
  alertLowInk,
} from './smsAlerts';

const AUTO_DETECT_KEY = 'auto_detect_enabled';
const AUTO_DETECT_INTERVAL_MS = 30_000;
let autoDetectTimer: ReturnType<typeof setInterval> | null = null;

// Tracks the previous check's result so "detected" texts only fire once, on
// the actual offline→online transition — not on every successful check.
let lastPrinterReady: boolean | null = null;
let lastEsp32Ready: boolean | null = null;

export interface ReadinessResult {
  printerReady: boolean;
  printerMessage: string;
  esp32Ready: boolean;
  esp32Message: string;
  systemEnabled: boolean;
}

export const checkAndAutoToggleSystem = async (): Promise<ReadinessResult> => {
  const printerConfig = await getPrinterConfig();
  let printerReady = false;
  let printerMessage = 'No printer configured.';
  if (printerConfig) {
    try {
      const status = await UsbPrinter.checkPrinterStatus(printerConfig.host, printerConfig.port);
      printerReady = status.ready;
      printerMessage = status.message;
      if (status.reasons.some(r => r.toLowerCase().includes('low'))) alertLowInk();
    } catch (e: any) {
      printerMessage = e?.message ?? 'Printer check failed.';
    }
    if (!printerReady) alertPrinterNotDetected();
    else if (lastPrinterReady === false) alertPrinterDetected();
    lastPrinterReady = printerReady;
  }

  const esp32Ip = await loadESP32IP();
  let esp32Ready = false;
  let esp32Message = 'No cash acceptor configured.';
  if (esp32Ip) {
    try {
      esp32Ready = await checkESP32Reachable(esp32Ip);
      esp32Message = esp32Ready ? 'Cash acceptor is reachable' : `Could not reach ${esp32Ip}`;
    } catch (e: any) {
      esp32Message = e?.message ?? 'Cash acceptor check failed.';
    }
    if (!esp32Ready) alertEsp32NotDetected();
    else if (lastEsp32Ready === false) alertEsp32Detected();
    lastEsp32Ready = esp32Ready;
  }

  // ESP32 is optional — a kiosk that only accepts vouchers/no cash may never
  // configure one at all, and that must never be treated as "broken."
  const systemEnabled = printerReady && (esp32Ip ? esp32Ready : true);
  await setSetting('system_enabled', systemEnabled ? '1' : '0');

  return { printerReady, printerMessage, esp32Ready, esp32Message, systemEnabled };
};

// ── Background toggle ────────────────────────────────────────────────────
// While on, periodically re-runs the check in the background (independent of
// whichever screen is open) so the kiosk auto-disables itself the moment the
// printer or cash acceptor goes offline, and auto-re-enables once it's back.

export const isAutoDetectEnabled = async (): Promise<boolean> =>
  (await getSetting(AUTO_DETECT_KEY, '0')) === '1';

export const startAutoDetectLoop = () => {
  if (autoDetectTimer) return;
  checkAndAutoToggleSystem().catch(() => {});
  autoDetectTimer = setInterval(() => {
    checkAndAutoToggleSystem().catch(() => {});
  }, AUTO_DETECT_INTERVAL_MS);
};

export const stopAutoDetectLoop = () => {
  if (autoDetectTimer) {
    clearInterval(autoDetectTimer);
    autoDetectTimer = null;
  }
};

export const setAutoDetectEnabled = async (enabled: boolean): Promise<void> => {
  await setSetting(AUTO_DETECT_KEY, enabled ? '1' : '0');
  if (enabled) startAutoDetectLoop();
  else stopAutoDetectLoop();
};
