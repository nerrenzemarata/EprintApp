/*
 * ESP32Service.ts — WiFi WebSocket
 * Mirrors the PaymentManager pattern from MarataPrint kiosk:
 *   - Balance is accumulated here (not in the UI)
 *   - UI polls getPaymentBalance() every 500ms
 *   - Auto-reconnects every 5s on disconnect
 */

import AsyncStorage from '@react-native-async-storage/async-storage';

const DEFAULT_IP   = '192.168.0.100';  // ESP32 on local network
const PORT         = 8765;
const STORAGE_KEY  = 'esp32_ip';
const RECONNECT_MS = 5000;

let socket: WebSocket | null = null;
let esp32IP        = DEFAULT_IP;
let currentBalance = 0;              // accumulated peso balance
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let manualDisconnect = false;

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

export const enableAcceptors  = () => _send({ cmd: 'enable' });
export const disableAcceptors = () => _send({ cmd: 'disable' });
export const resetBalance     = () => { resetPaymentBalance(); _send({ cmd: 'reset' }); };

export const disconnectESP32 = () => {
  manualDisconnect = true;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  socket?.close();
  socket = null;
};

export const isConnected = () => socket?.readyState === WebSocket.OPEN;

// kept for compatibility
export const onESP32Data = (_cb: (data: any) => void) => {};
