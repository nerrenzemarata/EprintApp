/*
 * ESP32Service.ts — WiFi WebSocket
 * Mirrors the PaymentManager pattern from MarataPrint kiosk:
 *   - Balance is accumulated here (not in the UI)
 *   - UI polls getPaymentBalance() every 500ms
 *   - Auto-reconnects every 5s on disconnect
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { FileServer } from '../../modules/file-server';

const DEFAULT_IP   = '192.168.0.100';  // ESP32 on local network
const PORT         = 8765;
const STORAGE_KEY  = 'esp32_ip';
const RECONNECT_MS = 5000;

let socket: WebSocket | null = null;
let esp32IP        = DEFAULT_IP;
let currentBalance = 0;              // accumulated peso balance
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let manualDisconnect = false;
// Tracks what we last told the ESP32 (enable/disable) so a reconnect can
// re-assert it — see the onopen handler below for why this matters.
let acceptorsEnabled = false;
let connectionListeners: Array<(connected: boolean) => void> = [];

// ── IP persistence ────────────────────────────────────────────────

export const loadESP32IP = async (): Promise<string> => {
  try {
    const saved = await AsyncStorage.getItem(STORAGE_KEY);
    if (saved) esp32IP = saved;
  } catch (_) {}
  return esp32IP;
};

export const saveESP32IP = async (ip: string) => {
  esp32IP = ip;
  try { await AsyncStorage.setItem(STORAGE_KEY, ip); } catch (_) {}
};

export const getESP32IP = () => esp32IP;

// ── Discovery ─────────────────────────────────────────────────────
// The ESP32 has no mDNS advertisement (no firmware source in this repo to
// add it to), so instead of Bonjour-style discovery like the printer uses,
// probe the phone's own /24 subnet for anything with an open WebSocket on
// PORT — whatever answers is the ESP32. Run in parallel batches so a full
// 254-address sweep takes a few seconds instead of over a minute serially.
const probeHost = (host: string, timeoutMs: number): Promise<string | null> => {
  return new Promise(resolve => {
    let settled = false;
    const finish = (result: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch (_) {}
      resolve(result);
    };
    const ws = new WebSocket(`ws://${host}:${PORT}`);
    const timer = setTimeout(() => finish(null), timeoutMs);
    ws.onopen  = () => finish(host);
    ws.onerror = () => finish(null);
  });
};

/** Quick single-host check — used by the admin "auto-detect readiness" toggle.
 *  IMPORTANT: this used to always open a brand-new, separate WebSocket to
 *  the ESP32 just to test reachability, even while PaymentScreen already had
 *  its own live connection open for an in-progress payment. The ESP32's own
 *  client log showed "Client 0" / "Client 1" — i.e. it saw TWO simultaneous
 *  connections — and its relay logic apparently reacts to that (or to the
 *  probe connection closing right after) by disabling the acceptor, cutting
 *  off a payment that was still in progress on the *other* (real) connection.
 *  Two guards against ever opening that duplicate connection again:
 *  (1) if we already have a live connection to this exact host, just report
 *  that as reachable instead of opening a second one; (2) never probe at all
 *  while a payment session has explicitly said not to be disturbed. */
let paymentSessionActive = false;
export const setPaymentSessionActive = (active: boolean) => { paymentSessionActive = active; };

export const checkESP32Reachable = (ip: string, timeoutMs: number = 2500): Promise<boolean> => {
  if (socket?.readyState === WebSocket.OPEN && ip === esp32IP) return Promise.resolve(true);
  if (paymentSessionActive) return Promise.resolve(true);
  return probeHost(ip, timeoutMs).then(result => result !== null);
};

export const discoverESP32Devices = async (
  onProgress?: (scanned: number, total: number) => void
): Promise<string[]> => {
  let myIp = '';
  try { myIp = await FileServer.getLocalIp(); } catch (_) {}
  const parts = myIp.split('.');
  if (parts.length !== 4) return [];
  const prefix = `${parts[0]}.${parts[1]}.${parts[2]}`;

  const found: string[] = [];
  const BATCH = 24;
  const TIMEOUT_MS = 400;
  let scanned = 0;

  for (let start = 1; start <= 254; start += BATCH) {
    const end = Math.min(start + BATCH, 255);
    const batch: Promise<void>[] = [];
    for (let i = start; i < end; i++) {
      const host = `${prefix}.${i}`;
      if (host === myIp) continue;
      batch.push(
        probeHost(host, TIMEOUT_MS).then(result => {
          if (result) found.push(result);
        })
      );
    }
    await Promise.all(batch);
    scanned = end - 1;
    onProgress?.(scanned, 254);
  }
  return found;
};

// ── Balance (mirrors PaymentManager.currentBalance) ───────────────

export const getPaymentBalance  = () => currentBalance;
export const resetPaymentBalance = () => { currentBalance = 0; };

// ── Connect ───────────────────────────────────────────────────────

export const connectToESP32 = (): Promise<boolean> => {
  return new Promise((resolve) => {
    if (socket?.readyState === WebSocket.OPEN) { resolve(true); return; }
    manualDisconnect = false;
    _openSocket(resolve);
  });
};

const _openSocket = (onFirstResult?: (ok: boolean) => void) => {
  try {
    if (socket) { try { socket.close(); } catch (_) {} socket = null; }

    const ws = new WebSocket(`ws://${esp32IP}:${PORT}`);
    socket = ws;

    const timer = setTimeout(() => {
      ws.close();
      onFirstResult?.(false);
      onFirstResult = undefined;
      _scheduleReconnect();
    }, 5000);

    ws.onopen = () => {
      clearTimeout(timer);
      onFirstResult?.(true);
      onFirstResult = undefined;
      connectionListeners.forEach(cb => cb(true));
      // The ESP32 forgets our "enable" command across a dropped/reconnected
      // WebSocket (it defaults to acceptors OFF), but the app's own state
      // doesn't know that happened — PaymentScreen just keeps showing
      // "waiting for cash" while the physical acceptor is silently disabled.
      // Re-assert whatever we last commanded so a mid-payment WiFi hiccup
      // can't leave the relay off while a payment is still in progress.
      if (acceptorsEnabled) _send({ cmd: 'enable' });
    };

    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        _handlePaymentEvent(data);
      } catch (_) {}
    };

    ws.onerror = () => {
      clearTimeout(timer);
      onFirstResult?.(false);
      onFirstResult = undefined;
    };

    ws.onclose = () => {
      socket = null;
      connectionListeners.forEach(cb => cb(false));
      if (!manualDisconnect) _scheduleReconnect();
    };

  } catch (_) {
    onFirstResult?.(false);
    onFirstResult = undefined;
    _scheduleReconnect();
  }
};

// ── Payment event handler (like handleCoinAccepted / handleBillAccepted) ──

const _handlePaymentEvent = (data: any) => {
  const t      = (data.type || data.event || data.action || '').toLowerCase();
  const rawVal = Number(data.value ?? data.amount ?? data.peso ?? data.piso ?? 0);

  const isCoin = t.includes('coin') || t.includes('pulse') || t === 'inserted';
  const isBill = t.includes('bill') || t.includes('note') || t.includes('banknote');

  if (isCoin) {
    // 1 pulse = 1 peso; if ESP32 sends no value, default to 1
    const peso = rawVal > 0 ? rawVal : 1;
    currentBalance += peso;
    console.log(`🪙 Coin +₱${peso} → balance ₱${currentBalance}`);
  } else if (isBill && rawVal > 0) {
    currentBalance += rawVal;
    console.log(`💵 Bill +₱${rawVal} → balance ₱${currentBalance}`);
  }
};

const _scheduleReconnect = () => {
  if (manualDisconnect) return;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => {
    if (!manualDisconnect && socket?.readyState !== WebSocket.OPEN) _openSocket();
  }, RECONNECT_MS);
};

// ── Commands ──────────────────────────────────────────────────────

const _send = (cmd: object) => {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(cmd));
};

export const enableAcceptors  = () => { acceptorsEnabled = true;  _send({ cmd: 'enable' }); };
export const disableAcceptors = () => { acceptorsEnabled = false; _send({ cmd: 'disable' }); };
export const resetBalance     = () => { resetPaymentBalance(); _send({ cmd: 'reset' }); };

export const disconnectESP32 = () => {
  manualDisconnect = true;
  acceptorsEnabled = false;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  socket?.close();
  socket = null;
};

export const isConnected = () => socket?.readyState === WebSocket.OPEN;

/** Fires on every connect/reconnect/drop — lets the UI show "reconnecting"
 *  instead of silently sitting on a dead acceptor mid-payment. */
export const onConnectionChange = (cb: (connected: boolean) => void) => {
  connectionListeners.push(cb);
  return { remove: () => { connectionListeners = connectionListeners.filter(l => l !== cb); } };
};

// kept for compatibility
export const onESP32Data = (_cb: (data: any) => void) => {};
