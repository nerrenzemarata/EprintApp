/*
 * Shared "auto-detect readiness" logic used by both the tablet Admin
 * Dashboard and the remote web admin (src/services/adminServer.ts) — checks
 * the configured printer and cash acceptor (ESP32), then automatically
 * enables/disables the kiosk (`system_enabled` setting) to match.
 */

import { UsbPrinter } from '../../modules/usb-printer';
import { getPrinterConfig, setPrinterConfig } from './printerConfig';
import { loadESP32IP, checkESP32Reachable, discoverESP32Devices, saveESP32IP } from '../bluetooth/ESP32Service';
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
  let printerConfig = await getPrinterConfig();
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

    // The saved host is just whatever IP the printer happened to have last
    // time it was scanned — a router reboot can hand it a different DHCP
    // lease, and then this check would fail forever against a now-stale IP
    // until an admin manually re-scans. Re-discover automatically instead,
    // so a WiFi outage/reconnect can heal itself without that manual step.
    if (!printerReady) {
      try {
        const found = await UsbPrinter.discoverNetworkPrinters(4000);
        const match = found.find(p => p.name === printerConfig!.name) ?? (found.length === 1 ? found[0] : null);
        if (match && (match.host !== printerConfig.host || match.port !== printerConfig.port)) {
          const newConfig = { name: match.name || printerConfig.name, host: match.host, port: match.port };
          await setPrinterConfig(newConfig);
          printerConfig = newConfig;
          const retryStatus = await UsbPrinter.checkPrinterStatus(newConfig.host, newConfig.port);
          printerReady = retryStatus.ready;
          printerMessage = retryStatus.message;
        }
      } catch (_) { /* re-discovery is best-effort — original failure message stands */ }
    }

    if (!printerReady) alertPrinterNotDetected();
    else if (lastPrinterReady === false) alertPrinterDetected();
    lastPrinterReady = printerReady;
  }

  let esp32Ip = await loadESP32IP();
  let esp32Ready = false;
  let esp32Message = 'No cash acceptor configured.';
  if (esp32Ip) {
    try {
      esp32Ready = await checkESP32Reachable(esp32Ip);
      esp32Message = esp32Ready ? 'Cash acceptor is reachable' : `Could not reach ${esp32Ip}`;
    } catch (e: any) {
      esp32Message = e?.message ?? 'Cash acceptor check failed.';
    }

    // Same DHCP-lease-changed problem as the printer above — re-scan the
    // subnet and adopt whatever answers if the saved IP stops responding.
    if (!esp32Ready) {
      try {
        const found = await discoverESP32Devices();
        if (found.length > 0 && found[0] !== esp32Ip) {
          await saveESP32IP(found[0]);
          esp32Ip = found[0];
          esp32Ready = await checkESP32Reachable(esp32Ip);
          esp32Message = esp32Ready ? 'Cash acceptor is reachable' : `Could not reach ${esp32Ip}`;
        }
      } catch (_) { /* re-discovery is best-effort — original failure message stands */ }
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
