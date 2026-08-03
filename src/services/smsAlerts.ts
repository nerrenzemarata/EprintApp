/*
 * SMS alerts to staff when the kiosk has a problem: ESP32 not detected,
 * printer not detected, printer jam/out-of-paper, or low ink. Sent via the
 * tablet's own SIM (see FileServer.sendSms) — no third-party service needed.
 *
 * Cooldown-gated per alert type so a printer that stays offline for hours
 * (or an Auto-Detect loop checking every 30s) doesn't spam the same text
 * over and over — each distinct problem only re-notifies after COOLDOWN_MS.
 */

import { FileServer } from '../../modules/file-server';
import { getSetting, setSetting } from '../database';

const DEFAULT_NOTIFY_NUMBER = '09550732496';
const COOLDOWN_MS = 30 * 60 * 1000; // 30 minutes
const MACHINE_NAME_KEY = 'machine_name';
const DEFAULT_MACHINE_NAME = 'EPrint Kiosk';
const NOTIFY_NUMBER_KEY = 'sms_notify_number';

const lastSentAt: Record<string, number> = {};

export const getMachineName = (): Promise<string> => getSetting(MACHINE_NAME_KEY, DEFAULT_MACHINE_NAME);
export const setMachineName = (name: string): Promise<void> => setSetting(MACHINE_NAME_KEY, name.trim() || DEFAULT_MACHINE_NAME);

export const getNotifyNumber = (): Promise<string> => getSetting(NOTIFY_NUMBER_KEY, DEFAULT_NOTIFY_NUMBER);
export const setNotifyNumber = (number: string): Promise<void> => setSetting(NOTIFY_NUMBER_KEY, number.trim() || DEFAULT_NOTIFY_NUMBER);

const sendAlert = async (key: string, message: string): Promise<void> => {
  const now = Date.now();
  if (lastSentAt[key] && now - lastSentAt[key] < COOLDOWN_MS) return;
  try {
    const [machineName, notifyNumber] = await Promise.all([getMachineName(), getNotifyNumber()]);
    await FileServer.sendSms(notifyNumber, `EPrint Alert [${machineName}]: ${message}`);
    // Only start the cooldown once a send actually succeeds — otherwise a
    // broken SMS pipeline (permission revoked, no SIM, etc.) would silently
    // stop alerting for 30 minutes every time, with no way to know it failed.
    lastSentAt[key] = now;
  } catch (_) {
    // Best-effort — a failed SMS should never crash or block the caller.
  }
};

export const alertEsp32NotDetected = () =>
  sendAlert('esp32', 'Cash acceptor (ESP32) is not responding. Please check the kiosk.');

export const alertEsp32Detected = () =>
  sendAlert('esp32-ok', 'Cash acceptor (ESP32) is now detected and reachable.');

export const alertPrinterNotDetected = () =>
  sendAlert('printer', 'Printer is not responding. Please check the kiosk.');

export const alertPrinterDetected = () =>
  sendAlert('printer-ok', 'Printer is now detected and reachable.');

export const alertPrinterJam = () =>
  sendAlert('jam', 'Printer jam detected. Kiosk has been temporarily disabled.');

export const alertOutOfPaper = () =>
  sendAlert('paper', 'Printer is out of paper. Kiosk has been temporarily disabled.');

export const alertLowInk = () =>
  sendAlert('lowink', 'Printer is reporting low ink/toner. Please check soon.');
