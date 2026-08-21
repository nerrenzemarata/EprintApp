/*
 * adminServer.ts — remote admin dashboard over the local WiFi/LAN.
 *
 * The native FileServer module runs a raw HTTP server (see
 * modules/file-server/.../FileServerModule.kt#handleAdminRequest) that has no
 * idea about pricing, vouchers, transactions, etc. — it just forwards every
 * request to JS via onAdminRequest and blocks until respondAdmin() is called.
 * All the actual logic below reuses the exact same src/database functions the
 * in-app AdminDashboardScreen uses, so the two can never drift apart.
 */

import * as FileSystem from 'expo-file-system/legacy';
import { FileServer, AdminRequestEvent } from '../../modules/file-server';
import {
  getTransactions, getTotalRevenue, getTodayRevenue,
  getAllPricing, updatePricing,
  createVouchers, getAllVouchers, deleteVoucher,
  getAllTemplates, getAllSubscriptions, deleteTemplate,
  validateAdmin, getSetting, setSetting,
  getSurveyStats, getSurveyResponses,
  createBackup, resetAllData, getBackups,
  getSalesReport,
  getAdminUsername, updateAdminPassword,
} from '../database';
import { printSurveyReport } from './surveyReport';
import { printSalesReport } from './salesReport';
import { SURVEY_QUESTION_FIELDS, SURVEY_QUESTION_DEFAULTS } from './surveyQuestions';
import { getPrinterConfig, setPrinterConfig } from './printerConfig';
import { loadESP32IP, saveESP32IP, discoverESP32Devices, connectToESP32 } from '../bluetooth/ESP32Service';
import { UsbPrinter } from '../../modules/usb-printer';
import { getMachineName, setMachineName, getNotifyNumber, setNotifyNumber } from './smsAlerts';
import { PHOTO2X2_PACKAGES, photo2x2PriceKey } from './photo2x2Packages';
import { checkAndAutoToggleSystem, isAutoDetectEnabled, setAutoDetectEnabled } from './readinessCheck';
import { getBatteryStatus } from './battery';

export const ADMIN_PORT = 8090;

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const tokens = new Map<string, number>(); // token -> expiresAt

const makeToken = (): string => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  let s = '';
  for (let i = 0; i < 32; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
};

const isTokenValid = (token: string): boolean => {
  const exp = tokens.get(token);
  if (!exp) return false;
  if (Date.now() > exp) { tokens.delete(token); return false; }
  return true;
};

let sub: { remove: () => void } | null = null;

export const startAdminServer = async () => {
  // Always re-attach fresh — a JS reload (Fast Refresh, etc.) can leave the
  // native server running with a stale/orphaned listener from a previous
  // module instance, which silently swallows every request until it times
  // out. Native start is idempotent (it tears down and rebinds the socket),
  // so it's safe to call again even if it's already running.
  sub?.remove();
  sub = FileServer.onAdminRequest(handleRequest);
  try {
    await FileServer.startAdminServer(ADMIN_PORT);
    console.log('[adminServer] listening on port', ADMIN_PORT);
  } catch (e) {
    console.log('[adminServer] failed to start:', e);
    sub?.remove();
    sub = null;
  }
};

export const stopAdminServer = async () => {
  sub?.remove();
  sub = null;
  try { await FileServer.stopAdminServer(); } catch (_) {}
};

const json = (data: any) => JSON.stringify(data);

const handleRequest = async (e: AdminRequestEvent) => {
  // Everything, including reading `e` itself, is inside this try — a
  // malformed event previously threw before requestId was even extracted,
  // which meant native's 30s latch always timed out instead of failing fast.
  let requestId = '';
  try {
    requestId = e.requestId;
    console.log('[adminServer] request:', e.method, e.path);
    const { method, path } = e;
    let body: any = {};
    try { body = e.body ? JSON.parse(e.body) : {}; } catch (_) {}
    // ── Unauthenticated routes ──────────────────────────────────────────
    if (method === 'GET' && (path === '/' || path === '/admin')) {
      return respond(requestId, 200, 'text/html; charset=utf-8', ADMIN_PAGE_HTML);
    }

    if (method === 'POST' && path === '/api/login') {
      const ok = await validateAdmin(String(body.username || ''), String(body.password || ''));
      if (!ok) return respond(requestId, 401, 'application/json', json({ ok: false, message: 'Invalid username or password.' }));
      const token = makeToken();
      tokens.set(token, Date.now() + TOKEN_TTL_MS);
      return respond(requestId, 200, 'application/json', json({ ok: true, token }));
    }

    if (!path.startsWith('/api/')) {
      return respond(requestId, 404, 'text/plain', 'Not Found');
    }

    // ── Authenticated API routes ────────────────────────────────────────
    const token = (e.auth || '').replace(/^Bearer\s+/i, '').trim();
    if (!isTokenValid(token)) {
      return respond(requestId, 401, 'application/json', json({ ok: false, message: 'Session expired. Please log in again.' }));
    }

    if (method === 'GET' && path === '/api/stats') {
      const [totalRevenue, todayRevenue, txs] = await Promise.all([
        getTotalRevenue(), getTodayRevenue(), getTransactions(),
      ]);
      return respond(requestId, 200, 'application/json', json({ ok: true, totalRevenue, todayRevenue, totalTx: txs.length }));
    }

    if (method === 'GET' && path === '/api/system') {
      const v = await getSetting('system_enabled', '1');
      return respond(requestId, 200, 'application/json', json({ ok: true, enabled: v !== '0' }));
    }
    if (method === 'POST' && path === '/api/system') {
      await setSetting('system_enabled', body.enabled ? '1' : '0');
      return respond(requestId, 200, 'application/json', json({ ok: true }));
    }
    if (method === 'GET' && path === '/api/battery') {
      return respond(requestId, 200, 'application/json', json({ ok: true, battery: await getBatteryStatus() }));
    }
    if (method === 'GET' && path === '/api/free-print') {
      const v = await getSetting('free_print_enabled', '0');
      return respond(requestId, 200, 'application/json', json({ ok: true, enabled: v === '1' }));
    }
    if (method === 'POST' && path === '/api/free-print') {
      await setSetting('free_print_enabled', body.enabled ? '1' : '0');
      return respond(requestId, 200, 'application/json', json({ ok: true }));
    }
    if (method === 'POST' && path === '/api/check-readiness') {
      const result = await checkAndAutoToggleSystem();
      return respond(requestId, 200, 'application/json', json({ ok: true, ...result }));
    }
    if (method === 'GET' && path === '/api/survey') {
      const [enabled, stats, rewardAmount, rewardExpiryDays, rewardEnabled, questions] = await Promise.all([
        getSetting('survey_enabled', '1'), getSurveyStats(),
        getSetting('survey_reward_amount', '10'), getSetting('survey_reward_expiry_days', '0'),
        getSetting('survey_reward_enabled', '1'),
        Promise.all(SURVEY_QUESTION_FIELDS.map(f => getSetting(f.key, SURVEY_QUESTION_DEFAULTS[f.key]))),
      ]);
      const questionValues: any = {};
      SURVEY_QUESTION_FIELDS.forEach((f, i) => { questionValues[f.key] = questions[i]; });
      return respond(requestId, 200, 'application/json', json({ ok: true, enabled: enabled !== '0', stats, rewardAmount, rewardExpiryDays, rewardEnabled: rewardEnabled !== '0', questions: questionValues }));
    }
    if (method === 'POST' && path === '/api/survey/questions') {
      await Promise.all(
        SURVEY_QUESTION_FIELDS.map(f => setSetting(f.key, String(body[f.key] ?? '').trim() || SURVEY_QUESTION_DEFAULTS[f.key]))
      );
      return respond(requestId, 200, 'application/json', json({ ok: true }));
    }
    if (method === 'POST' && path === '/api/survey/reward/enable') {
      await setSetting('survey_reward_enabled', body.enabled ? '1' : '0');
      return respond(requestId, 200, 'application/json', json({ ok: true }));
    }
    if (method === 'POST' && path === '/api/survey/enable') {
      await setSetting('survey_enabled', body.enabled ? '1' : '0');
      return respond(requestId, 200, 'application/json', json({ ok: true }));
    }
    if (method === 'POST' && path === '/api/survey/reward') {
      const amount = parseFloat(body.amount);
      const days = parseInt(body.days, 10);
      if (isNaN(amount) || amount <= 0) return respond(requestId, 400, 'application/json', json({ ok: false, message: 'Invalid reward amount.' }));
      if (isNaN(days) || days < 0) return respond(requestId, 400, 'application/json', json({ ok: false, message: 'Invalid expiry days.' }));
      await Promise.all([
        setSetting('survey_reward_amount', String(amount)),
        setSetting('survey_reward_expiry_days', String(days)),
      ]);
      return respond(requestId, 200, 'application/json', json({ ok: true }));
    }

    if (method === 'GET' && path === '/api/survey/responses') {
      return respond(requestId, 200, 'application/json', json({ ok: true, responses: await getSurveyResponses(200) }));
    }
    if (method === 'POST' && path === '/api/survey/print') {
      await printSurveyReport();
      return respond(requestId, 200, 'application/json', json({ ok: true }));
    }

    if (method === 'POST' && path === '/api/backup') {
      const backup = await createBackup();
      return respond(requestId, 200, 'application/json', json({ ok: true, backup }));
    }
    if (method === 'POST' && path === '/api/backup/reset') {
      const result = await resetAllData();
      return respond(requestId, 200, 'application/json', json({ ok: true, ...result }));
    }
    if (method === 'GET' && path === '/api/backups') {
      return respond(requestId, 200, 'application/json', json({ ok: true, backups: await getBackups() }));
    }
    if (method === 'GET' && path === '/api/sales') {
      return respond(requestId, 200, 'application/json', json({ ok: true, report: await getSalesReport() }));
    }
    if (method === 'POST' && path === '/api/sales/print') {
      await printSalesReport();
      return respond(requestId, 200, 'application/json', json({ ok: true }));
    }

    if (method === 'GET' && path === '/api/auto-detect') {
      return respond(requestId, 200, 'application/json', json({ ok: true, enabled: await isAutoDetectEnabled() }));
    }
    if (method === 'POST' && path === '/api/auto-detect') {
      await setAutoDetectEnabled(!!body.enabled);
      let result: any = null;
      if (body.enabled) result = await checkAndAutoToggleSystem();
      return respond(requestId, 200, 'application/json', json({ ok: true, result }));
    }

    if (method === 'GET' && path === '/api/transactions') {
      const txs = await getTransactions();
      return respond(requestId, 200, 'application/json', json({ ok: true, transactions: txs.slice(0, 100) }));
    }

    if (method === 'GET' && path === '/api/pricing') {
      return respond(requestId, 200, 'application/json', json({ ok: true, pricing: await getAllPricing() }));
    }
    if (method === 'POST' && path === '/api/pricing') {
      const price = parseFloat(body.price);
      if (!body.paperSize || !body.colorMode || isNaN(price) || price <= 0) {
        return respond(requestId, 400, 'application/json', json({ ok: false, message: 'Invalid price.' }));
      }
      await updatePricing(body.paperSize, body.colorMode, price);
      return respond(requestId, 200, 'application/json', json({ ok: true }));
    }

    if (method === 'GET' && path === '/api/photo-pricing') {
      const pricesBw: Record<string, number> = {};
      const pricesColor: Record<string, number> = {};
      await Promise.all(PHOTO2X2_PACKAGES.map(async p => {
        pricesBw[p.id] = parseFloat(await getSetting(photo2x2PriceKey(p.id, 'bw'), String(p.defaultPriceBw))) || p.defaultPriceBw;
        pricesColor[p.id] = parseFloat(await getSetting(photo2x2PriceKey(p.id, 'color'), String(p.defaultPriceColor))) || p.defaultPriceColor;
      }));
      return respond(requestId, 200, 'application/json', json({ ok: true, packages: PHOTO2X2_PACKAGES, pricesBw, pricesColor }));
    }
    if (method === 'POST' && path === '/api/photo-pricing') {
      const price = parseFloat(body.price);
      const mode = body.mode === 'color' ? 'color' : 'bw';
      if (!body.id || isNaN(price) || price <= 0) {
        return respond(requestId, 400, 'application/json', json({ ok: false, message: 'Invalid price.' }));
      }
      await setSetting(photo2x2PriceKey(String(body.id), mode), String(price));
      return respond(requestId, 200, 'application/json', json({ ok: true }));
    }

    if (method === 'GET' && path === '/api/vouchers') {
      return respond(requestId, 200, 'application/json', json({ ok: true, vouchers: await getAllVouchers() }));
    }
    if (method === 'POST' && path === '/api/vouchers') {
      const amount = parseFloat(body.amount);
      if (isNaN(amount) || amount <= 0) return respond(requestId, 400, 'application/json', json({ ok: false, message: 'Invalid amount.' }));
      const qty = parseInt(body.quantity, 10);
      const quantity = isNaN(qty) || qty < 1 ? 1 : Math.min(qty, 100);
      const daysInput = parseInt(body.expiryDays, 10);
      const expiryDays = isNaN(daysInput) || daysInput < 0 ? 0 : daysInput;
      const created = await createVouchers(quantity, amount, expiryDays, 'admin');
      return respond(requestId, 200, 'application/json', json({ ok: true, vouchers: created }));
    }
    if (method === 'POST' && path === '/api/vouchers/delete') {
      if (!body.code) return respond(requestId, 400, 'application/json', json({ ok: false, message: 'Missing code.' }));
      await deleteVoucher(body.code);
      return respond(requestId, 200, 'application/json', json({ ok: true }));
    }

    if (method === 'GET' && path === '/api/template-settings') {
      const [expiryHours, subscriptionPrice] = await Promise.all([
        getSetting('template_expiry_hours', '2'), getSetting('subscription_price', '99'),
      ]);
      return respond(requestId, 200, 'application/json', json({ ok: true, expiryHours, subscriptionPrice }));
    }
    if (method === 'POST' && path === '/api/template-settings') {
      const hours = parseFloat(body.expiryHours);
      const price = parseFloat(body.subscriptionPrice);
      if (isNaN(hours) || hours <= 0) return respond(requestId, 400, 'application/json', json({ ok: false, message: 'Invalid expiry hours.' }));
      if (isNaN(price) || price <= 0) return respond(requestId, 400, 'application/json', json({ ok: false, message: 'Invalid subscription price.' }));
      await Promise.all([
        setSetting('template_expiry_hours', String(hours)),
        setSetting('subscription_price', String(price)),
      ]);
      return respond(requestId, 200, 'application/json', json({ ok: true }));
    }

    if (method === 'GET' && path === '/api/alerts') {
      const [machineName, notifyNumber] = await Promise.all([getMachineName(), getNotifyNumber()]);
      return respond(requestId, 200, 'application/json', json({ ok: true, machineName, notifyNumber }));
    }
    if (method === 'POST' && path === '/api/alerts') {
      await Promise.all([
        setMachineName(String(body.machineName ?? '')),
        setNotifyNumber(String(body.notifyNumber ?? '')),
      ]);
      return respond(requestId, 200, 'application/json', json({ ok: true }));
    }

    if (method === 'POST' && path === '/api/change-password') {
      const current = String(body.currentPassword || '');
      const next = String(body.newPassword || '');
      const username = await getAdminUsername();
      const result = await updateAdminPassword(username, current, next);
      if (!result.ok) return respond(requestId, 400, 'application/json', json({ ok: false, message: result.message }));
      return respond(requestId, 200, 'application/json', json({ ok: true }));
    }

    if (method === 'GET' && path === '/api/templates') {
      return respond(requestId, 200, 'application/json', json({ ok: true, templates: await getAllTemplates() }));
    }
    if (method === 'POST' && path === '/api/templates/delete') {
      const id = parseInt(body.id, 10);
      if (isNaN(id)) return respond(requestId, 400, 'application/json', json({ ok: false, message: 'Missing id.' }));
      await deleteTemplate(id);
      return respond(requestId, 200, 'application/json', json({ ok: true }));
    }

    if (method === 'GET' && path === '/api/subscriptions') {
      return respond(requestId, 200, 'application/json', json({ ok: true, subscriptions: await getAllSubscriptions() }));
    }

    if (method === 'GET' && path === '/api/printer') {
      return respond(requestId, 200, 'application/json', json({ ok: true, printer: await getPrinterConfig() }));
    }
    if (method === 'POST' && path === '/api/printer') {
      const port = parseInt(body.port, 10);
      if (!body.host || isNaN(port) || port <= 0) return respond(requestId, 400, 'application/json', json({ ok: false, message: 'Invalid printer host/port.' }));
      await setPrinterConfig({ name: body.name || body.host, host: body.host, port });
      return respond(requestId, 200, 'application/json', json({ ok: true }));
    }
    if (method === 'POST' && path === '/api/printer/scan') {
      const printers = await UsbPrinter.discoverNetworkPrinters(4000);
      return respond(requestId, 200, 'application/json', json({ ok: true, printers }));
    }
    // Manual "Upload & Print" — a file picked in the browser (base64-encoded,
    // since this channel is JSON-only) is written to cache and sent straight
    // to the configured printer via IPP. Copies capped lower than the in-app
    // Test Print flow (10 vs. the usual 50) so a job can't outlast the 90s
    // request budget above.
    if (method === 'POST' && path === '/api/print') {
      const filename = String(body.filename || `remote_${Date.now()}.pdf`).replace(/[:*?"<>|]/g, '_');
      const mimeType = String(body.mimeType || 'application/pdf');
      const dataBase64 = String(body.dataBase64 || '');
      if (!dataBase64) return respond(requestId, 400, 'application/json', json({ ok: false, message: 'No file data received.' }));
      const cfg = await getPrinterConfig();
      if (!cfg) return respond(requestId, 400, 'application/json', json({ ok: false, message: 'No printer configured. Set one up in the Printer tab first.' }));
      const copies = Math.max(1, Math.min(parseInt(body.copies, 10) || 1, 10));
      const color = body.color !== false;
      const fileUri = `${FileSystem.cacheDirectory}remote_print_${Date.now()}_${filename}`;
      try {
        await FileSystem.writeAsStringAsync(fileUri, dataBase64, { encoding: FileSystem.EncodingType.Base64 });
        await UsbPrinter.printDirect(cfg.host, fileUri, mimeType, [], copies, cfg.port, color);
        return respond(requestId, 200, 'application/json', json({ ok: true }));
      } catch (e: any) {
        return respond(requestId, 500, 'application/json', json({ ok: false, message: e?.message ?? 'Print failed.' }));
      } finally {
        FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => {});
      }
    }

    if (method === 'POST' && path === '/api/printer/test') {
      const cfg = await getPrinterConfig();
      if (!cfg) return respond(requestId, 400, 'application/json', json({ ok: false, message: 'No printer configured.' }));
      try {
        await UsbPrinter.testPrint(cfg.host, cfg.port);
        return respond(requestId, 200, 'application/json', json({ ok: true }));
      } catch (e: any) {
        return respond(requestId, 500, 'application/json', json({ ok: false, message: e?.message ?? 'Test print failed.' }));
      }
    }
    if (method === 'POST' && path === '/api/printer/ink') {
      const cfg = await getPrinterConfig();
      if (!cfg) return respond(requestId, 400, 'application/json', json({ ok: false, message: 'No printer configured.' }));
      const ink = await UsbPrinter.getInkLevels(cfg.host, cfg.port);
      return respond(requestId, 200, 'application/json', json({ ok: true, ink }));
    }

    if (method === 'GET' && path === '/api/esp32') {
      return respond(requestId, 200, 'application/json', json({ ok: true, ip: await loadESP32IP() }));
    }
    if (method === 'POST' && path === '/api/esp32') {
      if (!body.ip) return respond(requestId, 400, 'application/json', json({ ok: false, message: 'Invalid IP.' }));
      await saveESP32IP(body.ip);
      return respond(requestId, 200, 'application/json', json({ ok: true }));
    }
    if (method === 'POST' && path === '/api/esp32/scan') {
      const devices = await discoverESP32Devices();
      return respond(requestId, 200, 'application/json', json({ ok: true, devices }));
    }
    if (method === 'POST' && path === '/api/esp32/test') {
      const ok = await connectToESP32();
      return respond(requestId, 200, 'application/json', json({ ok: true, connected: ok }));
    }

    return respond(requestId, 404, 'application/json', json({ ok: false, message: 'Unknown endpoint.' }));
  } catch (err: any) {
    return respond(requestId, 500, 'application/json', json({ ok: false, message: err?.message ?? 'Server error' }));
  }
};

const respond = (requestId: string, status: number, contentType: string, body: string) => {
  FileServer.respondAdmin(requestId, status, contentType, body).catch(() => {});
};

// ── Self-contained mobile admin page ──────────────────────────────────────
const ADMIN_PAGE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>EPrint – Remote Admin</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#e8eaf0;color:#1a2a6c;min-height:100vh;padding-bottom:24px}
.hidden{display:none !important}
/* Login */
#login{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}
.login-card{background:#fff;border-radius:20px;padding:32px 26px;width:100%;max-width:380px;box-shadow:0 4px 32px rgba(26,42,108,0.13)}
.logo{display:flex;align-items:baseline;gap:2px;margin-bottom:2px}
.logo-e{font-size:32px;font-weight:900;color:#4a5fa8}
.logo-print{font-size:32px;font-weight:900;color:#f0b429}
.subtitle{font-size:11px;color:#6b7a99;margin-bottom:22px;font-weight:700;text-transform:uppercase;letter-spacing:2px}
label{display:block;font-size:10px;font-weight:700;color:#6b7a99;text-transform:uppercase;letter-spacing:1px;margin-bottom:6px}
input{width:100%;background:#e8eaf0;border:1.5px solid rgba(26,42,108,0.12);border-radius:10px;padding:12px 14px;font-size:15px;font-weight:600;color:#1a2a6c;margin-bottom:14px}
input:focus{outline:none;border-color:#1a2a6c;background:#fff}
button{width:100%;background:#1a2a6c;color:#fff;border:none;border-radius:12px;padding:14px;font-size:15px;font-weight:800;cursor:pointer}
button:disabled{opacity:.5}
.err{color:#ef4444;font-size:13px;font-weight:600;margin-bottom:10px;text-align:center}
/* App shell */
#app header{background:linear-gradient(135deg,#1a2a6c,#0f1a4a);color:#fff;padding:18px 18px 14px;display:flex;justify-content:space-between;align-items:center}
#app header .logo-e,#app header .logo-print{font-size:22px}
#app header .sub{font-size:10px;opacity:.75;font-weight:700;letter-spacing:1px;text-transform:uppercase}
#logout{background:rgba(255,255,255,0.14);color:#fff;border:none;border-radius:10px;padding:8px 14px;font-size:12px;font-weight:700;width:auto}
nav{display:flex;gap:6px;overflow-x:auto;padding:12px 12px 4px;-webkit-overflow-scrolling:touch}
nav button{flex:0 0 auto;width:auto;background:#fff;color:#6b7a99;border-radius:20px;padding:8px 14px;font-size:12px;font-weight:700;box-shadow:0 1px 4px rgba(26,42,108,0.08)}
nav button.active{background:#1a2a6c;color:#fff}
main{padding:14px}
.card{background:#fff;border-radius:16px;padding:16px;margin-bottom:12px;box-shadow:0 2px 10px rgba(26,42,108,0.06)}
.stats-row{display:flex;gap:10px;margin-bottom:4px}
.stat{flex:1;background:#fff;border-radius:14px;padding:14px 10px;text-align:center;border-top:3px solid #f0b429;box-shadow:0 2px 10px rgba(26,42,108,0.06)}
.stat .val{font-size:18px;font-weight:800;color:#1a2a6c}
.stat .lbl{font-size:10px;color:#6b7a99;font-weight:700;text-transform:uppercase;margin-top:2px}
.row{display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid rgba(26,42,108,0.08)}
.row:last-child{border-bottom:none}
.row .name{font-weight:700;font-size:13px}
.row .sub{font-size:11px;color:#6b7a99;margin-top:2px}
.badge{background:rgba(34,197,94,0.12);color:#16a34a;font-size:10px;font-weight:800;padding:3px 8px;border-radius:8px;text-transform:uppercase}
.del{background:#ef4444;color:#fff;border-radius:8px;padding:6px 10px;font-size:11px;font-weight:700;width:auto;margin-left:8px}
.inline{display:flex;gap:8px;align-items:center}
.inline input{margin-bottom:0}
.mini-btn{width:auto;padding:10px 16px;font-size:13px}
.section-label{font-size:11px;font-weight:800;color:#6b7a99;text-transform:uppercase;letter-spacing:1px;margin:16px 0 8px}
.empty{text-align:center;color:#6b7a99;font-size:13px;padding:24px 0}
.toast{position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:#1a2a6c;color:#fff;padding:10px 18px;border-radius:10px;font-size:13px;font-weight:600;box-shadow:0 4px 16px rgba(0,0,0,0.2);z-index:99;opacity:0;transition:opacity .2s}
.toast.show{opacity:1}
</style>
</head>
<body>

<div id="login">
  <div class="login-card">
    <div class="logo"><span class="logo-e">E</span><span class="logo-print">PRINT</span></div>
    <div class="subtitle">Remote Admin</div>
    <div class="err hidden" id="loginErr"></div>
    <label>Username</label>
    <input id="user" autocapitalize="off" autocorrect="off">
    <label>Password</label>
    <input id="pass" type="password">
    <button id="loginBtn" onclick="doLogin()">Login →</button>
  </div>
</div>

<div id="app" class="hidden">
  <header>
    <div>
      <div class="logo"><span class="logo-e">E</span><span class="logo-print">PRINT</span></div>
      <div class="sub">Remote Admin</div>
    </div>
    <button id="logout" onclick="doLogout()">⏻ Logout</button>
  </header>
  <nav id="tabs"></nav>
  <main id="main"></main>
</div>

<div class="toast" id="toast"></div>

<script>
var TOKEN = localStorage.getItem('eprint_admin_token') || '';
var TAB = 'overview';
var QUESTION_FIELDS = ${JSON.stringify(SURVEY_QUESTION_FIELDS)};
var TABS = [
  {k:'overview', l:'📊 Overview'},
  {k:'transactions', l:'🧾 Transactions'},
  {k:'pricing', l:'💰 Pricing'},
  {k:'vouchers', l:'🎟️ Vouchers'},
  {k:'templates', l:'📋 Templates'},
  {k:'printer', l:'🖨️ Printer'},
  {k:'print', l:'📤 Print File'},
  {k:'esp32', l:'💵 Cash Acceptor'},
  {k:'camera', l:'📷 Camera'},
  {k:'survey', l:'📝 Survey'},
  {k:'backup', l:'💾 Backup'},
];
// The plain-HTTP camera port (8082) is for the tablet's own in-app WebView only.
// This page is HTTPS, so its own camera/mic traffic must also be HTTPS — both to
// avoid mixed-content blocking and because getUserMedia() (the mic) requires a
// secure origin. CAMERA_TLS_PORT is a self-signed HTTPS mirror of the same feed.
var CAMERA_TLS_PORT = 8444;

// "September 2, 2026" style everywhere — never the device's ambiguous default numeric format.
function fmtDate(iso){
  if(!iso) return '—';
  var d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', {month:'long', day:'numeric', year:'numeric'});
}
function fmtDateTime(iso){
  if(!iso) return '—';
  var d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-US', {month:'long', day:'numeric', year:'numeric', hour:'numeric', minute:'2-digit'});
}

var TX_PERIOD = 'all';
var TX_PERIODS = [
  {k:'all', l:'All'}, {k:'today', l:'Today'}, {k:'week', l:'This Week'},
  {k:'month', l:'This Month'}, {k:'year', l:'This Year'},
];
function filterTxByPeriod(txs, period){
  if (period === 'all') return txs;
  var now = new Date();
  var startOfToday = new Date(now); startOfToday.setUTCHours(0,0,0,0);
  var boundary;
  if (period === 'today') boundary = startOfToday;
  else if (period === 'week') { boundary = new Date(startOfToday); boundary.setUTCDate(boundary.getUTCDate() - 6); }
  else if (period === 'month') boundary = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  else boundary = new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
  return txs.filter(function(t){ return new Date(t.timestamp) >= boundary; });
}
function setTxPeriod(p){ TX_PERIOD = p; render(); }

function toast(msg){
  var t=document.getElementById('toast');
  t.textContent=msg; t.classList.add('show');
  setTimeout(function(){t.classList.remove('show')},2200);
}

function fetchTimeout(path, opts, ms){
  var ctrl = new AbortController();
  var timer = setTimeout(function(){ ctrl.abort(); }, ms || 12000);
  opts = opts || {};
  opts.signal = ctrl.signal;
  return fetch(path, opts).then(function(r){ clearTimeout(timer); return r; })
    .catch(function(e){
      clearTimeout(timer);
      if (e.name === 'AbortError') throw new Error('Connection timed out. Check your phone is on the same WiFi as the kiosk.');
      throw new Error('Connection error. Check your phone is on the same WiFi as the kiosk.');
    });
}

function api(path, opts){
  opts = opts || {};
  var headers = {'Content-Type':'application/json'};
  if (TOKEN) headers['Authorization'] = 'Bearer ' + TOKEN;
  return fetchTimeout(path, {
    method: opts.method || 'GET',
    headers: headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  }, opts.timeoutMs).then(function(r){
    return r.json().then(function(data){
      if (r.status === 401) { doLogout(); throw new Error(data.message || 'Session expired'); }
      if (!data.ok) throw new Error(data.message || 'Request failed');
      return data;
    });
  });
}

function doLogin(){
  var u=document.getElementById('user').value.trim();
  var p=document.getElementById('pass').value;
  var btn=document.getElementById('loginBtn');
  var err=document.getElementById('loginErr');
  err.classList.add('hidden');
  btn.disabled=true; btn.textContent='Signing in…';
  fetchTimeout('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:u,password:p})}, 12000)
    .then(function(r){return r.json()})
    .then(function(data){
      btn.disabled=false; btn.textContent='Login →';
      if(!data.ok){ err.textContent=data.message||'Login failed.'; err.classList.remove('hidden'); return; }
      TOKEN=data.token; localStorage.setItem('eprint_admin_token', TOKEN);
      showApp();
    })
    .catch(function(e){ btn.disabled=false; btn.textContent='Login →'; err.textContent=e.message||'Connection error.'; err.classList.remove('hidden'); });
}

function doLogout(){
  TOKEN=''; localStorage.removeItem('eprint_admin_token');
  document.getElementById('app').classList.add('hidden');
  document.getElementById('login').classList.remove('hidden');
}

function showApp(){
  document.getElementById('login').classList.add('hidden');
  document.getElementById('app').classList.remove('hidden');
  var nav=document.getElementById('tabs');
  nav.innerHTML='';
  TABS.forEach(function(t){
    var b=document.createElement('button');
    b.textContent=t.l; b.onclick=function(){TAB=t.k;render();};
    b.id='tab-'+t.k;
    nav.appendChild(b);
  });
  render();
}

function render(){
  if (camPollTimer) { clearInterval(camPollTimer); camPollTimer = null; }
  if (micActive) { stopMic(); micActive = false; }
  if (listenActive) { stopListen(); listenActive = false; }
  TABS.forEach(function(t){
    var b=document.getElementById('tab-'+t.k);
    if(b) b.className = (t.k===TAB) ? 'active' : '';
  });
  var main=document.getElementById('main');
  main.innerHTML='<div class="empty">Loading…</div>';
  var renderers = {
    overview: renderOverview, transactions: renderTransactions, pricing: renderPricing,
    vouchers: renderVouchers, templates: renderTemplates, printer: renderPrinter, print: renderPrintFile, esp32: renderEsp32,
    camera: renderCamera, survey: renderSurveyTab, backup: renderBackupTab,
  };
  (renderers[TAB] || renderOverview)(main);
}

function batteryIcon(b){
  if (!b || b.percent < 0) return '🔋';
  if (b.charging) return '⚡';
  if (b.percent <= 20) return '🪫';
  return '🔋';
}
function batteryColor(b){
  if (!b || b.percent < 0) return '#9ca3af';
  if (b.charging || b.percent > 50) return '#22c55e';
  if (b.percent > 20) return '#f0b429';
  return '#ef4444';
}
function batteryText(b){
  if (!b || b.percent < 0) return 'Battery status unavailable on this device.';
  return b.percent + '%' + (b.charging ? ' · Charging' : '');
}
function renderOverview(main){
  Promise.all([api('/api/stats'), api('/api/system'), api('/api/auto-detect'), api('/api/alerts'), api('/api/free-print'), api('/api/sales'), api('/api/battery')]).then(function(r){
    var d = r[0], sys = r[1], auto = r[2], alerts = r[3], freePrint = r[4], sales = r[5].report, battery = r[6].battery;
    window.__lastSales = sales;
    var dailyRows = sales.dailyBreakdown.map(function(day){
      var isBusiest = sales.busiestDay && sales.busiestDay.dow === day.dow;
      return '<div class="row"' + (isBusiest ? ' style="font-weight:800;color:#f0b429"' : '') + '>' +
        '<div class="name">' + day.dayName + (isBusiest ? ' 🏆' : '') + '</div>' +
        '<div class="sub">' + day.jobs + ' jobs · ₱' + day.revenue.toFixed(0) + '</div>' +
      '</div>';
    }).join('');
    main.innerHTML =
      '<div class="stats-row">' +
        '<div class="stat"><div class="val">₱'+d.totalRevenue.toFixed(0)+'</div><div class="lbl">Total</div></div>' +
        '<div class="stat"><div class="val">₱'+d.todayRevenue.toFixed(0)+'</div><div class="lbl">Today</div></div>' +
        '<div class="stat"><div class="val">'+d.totalTx+'</div><div class="lbl">Orders</div></div>' +
        '<div class="stat"><div class="val">'+sales.today.copies+'</div><div class="lbl">Copies Today</div></div>' +
      '</div>' +
      '<div class="section-label">Sales Report</div>' +
      '<div class="stats-row">' +
        '<div class="stat"><div class="val">₱'+sales.today.revenue.toFixed(0)+'</div><div class="lbl">Today</div></div>' +
        '<div class="stat"><div class="val">₱'+sales.week.revenue.toFixed(0)+'</div><div class="lbl">This Week</div></div>' +
        '<div class="stat"><div class="val">₱'+sales.month.revenue.toFixed(0)+'</div><div class="lbl">This Month</div></div>' +
        '<div class="stat"><div class="val">₱'+sales.year.revenue.toFixed(0)+'</div><div class="lbl">This Year</div></div>' +
      '</div>' +
      '<button id="printSalesBtn" style="margin-top:10px" onclick="printSalesReport()">🖨️ Print Sales Report</button>' +
      '<div class="card" style="margin-top:12px"><div class="name" style="margin-bottom:4px">Daily Report (Monday – Sunday)</div>' + dailyRows + '</div>' +
      '<div class="section-label">Kiosk Status</div>' +
      '<div class="card row" style="border-left:4px solid '+(sys.enabled?'#22c55e':'#ef4444')+'">' +
        '<div><div class="name">'+(sys.enabled?'🟢 System Online':'🔴 System Disabled')+'</div>' +
        '<div class="sub">'+(sys.enabled?'Customers can print normally.':'Kiosk shows "Temporarily Unavailable".')+'</div></div>' +
        '<button class="mini-btn" style="background:'+(sys.enabled?'#ef4444':'#22c55e')+'" onclick="toggleSystem('+(!sys.enabled)+')">'+(sys.enabled?'Disable':'Enable')+'</button>' +
      '</div>' +
      '<div class="card row" style="border-left:4px solid '+batteryColor(battery)+'">' +
        '<div><div class="name">'+batteryIcon(battery)+' Tablet Battery</div>' +
        '<div class="sub">'+batteryText(battery)+'</div></div>' +
      '</div>' +
      '<div class="card row" style="border-left:4px solid '+(auto.enabled?'#22c55e':'#9ca3af')+'">' +
        '<div><div class="name">🔍 Auto-Detect Printer &amp; Cash Acceptor</div>' +
        '<div class="sub">'+(auto.enabled?'Checking every 30s — auto-disables the kiosk if either goes offline.':'Off — use manual Disable/Enable above.')+'</div></div>' +
        '<button id="autoDetectBtn" class="mini-btn" style="background:'+(auto.enabled?'#ef4444':'#22c55e')+'" onclick="toggleAutoDetect('+(!auto.enabled)+')">'+(auto.enabled?'Turn Off':'Turn On')+'</button>' +
      '</div>' +
      '<div class="card row" style="border-left:4px solid '+(freePrint.enabled?'#f0b429':'#9ca3af')+'">' +
        '<div><div class="name">🆓 Free Print Mode</div>' +
        '<div class="sub">'+(freePrint.enabled?'A "Free Print" button shows on Payment — skips payment for testing.':'Off — customers must pay normally.')+'</div></div>' +
        '<button class="mini-btn" style="background:'+(freePrint.enabled?'#ef4444':'#22c55e')+'" onclick="toggleFreePrint('+(!freePrint.enabled)+')">'+(freePrint.enabled?'Turn Off':'Turn On')+'</button>' +
      '</div>' +
      '<div class="section-label">Machine Name &amp; SMS Alerts</div>' +
      '<div class="card">' +
        '<label>Machine Name</label><input id="machineName" value="'+(alerts.machineName||'').replace(/"/g,'&quot;')+'" placeholder="EPrint Kiosk">' +
        '<label>Notify Number (SMS alerts)</label><input id="notifyNumber" value="'+(alerts.notifyNumber||'').replace(/"/g,'&quot;')+'" placeholder="09550732496">' +
        '<div class="sub" style="margin:-8px 0 12px">This number can also text the kiosk: SALES, INK LEVEL, REMOTE LINK, or TAILSCALE to get an instant reply back.</div>' +
      '<div class="sub" style="margin:0 0 12px;color:#ef4444">⚠️ On this tablet, keep mobile data OFF whenever WiFi is available — the cellular carrier can conflict with local printer/cash-acceptor access. Tailscale itself can stay connected permanently.</div>' +
        '<button onclick="saveAlerts()">Save</button>' +
      '</div>' +
      '<div class="section-label">Change Admin Password</div>' +
      '<div class="card">' +
        '<label>Current Password</label><input id="curPass" type="password" placeholder="Current password">' +
        '<label>New Password</label><input id="newPass" type="password" placeholder="At least 4 characters">' +
        '<label>Confirm New Password</label><input id="confirmPass" type="password" placeholder="Retype new password">' +
        '<button onclick="doChangePassword()">Change Password</button>' +
      '</div>';
  }).catch(function(e){ main.innerHTML='<div class="empty">'+e.message+'</div>'; });
}
function saveAlerts(){
  var machineName = document.getElementById('machineName').value;
  var notifyNumber = document.getElementById('notifyNumber').value;
  api('/api/alerts',{method:'POST',body:{machineName:machineName,notifyNumber:notifyNumber}})
    .then(function(){ toast('Saved'); }).catch(function(e){ toast(e.message); });
}
function doChangePassword(){
  var cur = document.getElementById('curPass').value;
  var next = document.getElementById('newPass').value;
  var confirm2 = document.getElementById('confirmPass').value;
  if (!cur || !next || !confirm2) { toast('Fill in all three password fields.'); return; }
  if (next !== confirm2) { toast('New password and confirmation do not match.'); return; }
  api('/api/change-password',{method:'POST',body:{currentPassword:cur,newPassword:next}})
    .then(function(){ toast('Password changed'); render(); }).catch(function(e){ toast(e.message); });
}
function toggleSurvey(enable){
  api('/api/survey/enable',{method:'POST',body:{enabled:enable}}).then(function(){ toast(enable?'Survey enabled':'Survey disabled'); render(); }).catch(function(e){ toast(e.message); });
}
function toggleReward(enable){
  api('/api/survey/reward/enable',{method:'POST',body:{enabled:enable}}).then(function(){ toast(enable?'Reward voucher enabled':'Reward voucher disabled'); render(); }).catch(function(e){ toast(e.message); });
}
function saveQuestions(){
  var body = {};
  QUESTION_FIELDS.forEach(function(f){ body[f.key] = document.getElementById('q_'+f.key).value; });
  api('/api/survey/questions',{method:'POST',body:body}).then(function(){ toast('Question wording saved'); render(); }).catch(function(e){ toast(e.message); });
}
function resetQuestions(){
  // Blank values fall back to the built-in defaults server-side.
  QUESTION_FIELDS.forEach(function(f){ document.getElementById('q_'+f.key).value = ''; });
  saveQuestions();
}
function saveSurveyReward(){
  var amt = document.getElementById('rewardAmt').value;
  var days = document.getElementById('rewardDays').value;
  api('/api/survey/reward',{method:'POST',body:{amount:amt,days:days}}).then(function(){ toast('Reward settings saved'); render(); }).catch(function(e){ toast(e.message); });
}
function fmtBackupSize(bytes){
  if (bytes >= 1024*1024) return (bytes/(1024*1024)).toFixed(1)+' MB';
  if (bytes >= 1024) return (bytes/1024).toFixed(1)+' KB';
  return bytes+' B';
}
function renderBackupTab(main){
  api('/api/backups').then(function(r){
    var backups = r.backups;
    var html =
      '<div class="card"><div class="sub">Create a manual backup any time, or wipe transactions/vouchers/templates/subscriptions/survey data (backed up first automatically).</div></div>' +
      '<div class="inline" style="gap:10px">' +
        '<button id="backupBtn" class="mini-btn" style="flex:1;background:#1a2a6c" onclick="doBackup()">Create Backup Now</button>' +
        '<button id="resetBtn" class="mini-btn" style="flex:1;background:#ef4444" onclick="doResetAll()">Reset All Data</button>' +
      '</div>' +
      '<div class="section-label">Backup History ('+backups.length+')</div>';
    if (!backups.length) {
      html += '<div class="empty">No backups yet — tap "Create Backup Now" above</div>';
    } else {
      html += '<div class="card">';
      backups.forEach(function(b){
        html += '<div class="row"><div><div class="name">'+b.fileName+'</div>' +
          '<div class="sub">'+fmtDateTime(new Date(b.modifiedAt).toISOString())+' · '+fmtBackupSize(b.size)+'</div></div></div>';
      });
      html += '</div>';
    }
    main.innerHTML = html;
  }).catch(function(e){ main.innerHTML='<div class="empty">'+e.message+'</div>'; });
}
function backupSummary(b){
  return b.fileName + '\\n\\n' +
    'Transactions: ' + b.counts.transactions + '\\n' +
    'Vouchers: ' + b.counts.vouchers + '\\n' +
    'Templates: ' + b.counts.templates + '\\n' +
    'Subscriptions: ' + b.counts.subscriptions + '\\n' +
    'Survey Responses: ' + b.counts.surveyResponses;
}
function doBackup(){
  var btn=document.getElementById('backupBtn');
  btn.disabled=true; btn.textContent='Backing up…';
  api('/api/backup',{method:'POST',timeoutMs:20000}).then(function(d){
    alert('Backup Created\\n\\n' + backupSummary(d.backup));
    render();
  }).catch(function(e){ toast(e.message); }).finally(function(){ btn.disabled=false; btn.textContent='Create Backup Now'; });
}
function doResetAll(){
  if(!confirm('Reset All Data?\\n\\nThis permanently deletes all transactions, vouchers, templates, subscriptions, and survey responses. Pricing, settings, and your admin login are kept.\\n\\nA backup of everything is saved automatically first, so nothing is lost for good.\\n\\nContinue?')) return;
  var btn=document.getElementById('resetBtn');
  btn.disabled=true; btn.textContent='Resetting…';
  api('/api/backup/reset',{method:'POST',timeoutMs:20000}).then(function(d){
    alert('Backup & Reset Complete\\n\\n' + backupSummary(d.backup));
    render();
  }).catch(function(e){ toast(e.message); }).finally(function(){ btn.disabled=false; btn.textContent='Reset All Data'; });
}
function printSalesReport(){
  var btn=document.getElementById('printSalesBtn');
  btn.disabled=true; btn.textContent='Printing…';
  api('/api/sales/print',{method:'POST',timeoutMs:20000}).then(function(){ toast('Sales report sent to printer'); })
    .catch(function(e){ toast(e.message); }).finally(function(){ btn.disabled=false; btn.textContent='🖨️ Print Sales Report'; });
}
function toggleAutoDetect(enable){
  var btn=document.getElementById('autoDetectBtn');
  btn.disabled=true; btn.textContent='...';
  api('/api/auto-detect',{method:'POST',body:{enabled:enable},timeoutMs:25000}).then(function(r){
    if (enable && r.result) {
      alert(
        (r.result.systemEnabled ? 'Auto-Detect On — Everything looks good.' : 'Auto-Detect On — Kiosk auto-disabled.') + '\\n\\n' +
        'Printer: ' + (r.result.printerReady?'OK':'FAILED') + ' - ' + r.result.printerMessage + '\\n' +
        'Cash Acceptor: ' + (r.result.esp32Ready?'OK':'FAILED') + ' - ' + r.result.esp32Message
      );
    } else {
      toast('Auto-detect turned off');
    }
    render();
  }).catch(function(e){ toast(e.message); btn.disabled=false; });
}
function toggleSystem(enable){
  if(!enable && !confirm('Disable the kiosk? Customers will not be able to start any job until you re-enable it.')) return;
  api('/api/system',{method:'POST',body:{enabled:enable}}).then(function(){ toast(enable?'System enabled':'System disabled'); render(); }).catch(function(e){ toast(e.message); });
}
function toggleFreePrint(enable){
  api('/api/free-print',{method:'POST',body:{enabled:enable}}).then(function(){ toast(enable?'Free Print Mode on':'Free Print Mode off'); render(); }).catch(function(e){ toast(e.message); });
}

function renderTransactions(main){
  api('/api/transactions').then(function(d){
    var pills = TX_PERIODS.map(function(p){
      return '<button class="mini-btn" style="background:'+(TX_PERIOD===p.k?'#1a2a6c':'#9ca3af')+'" onclick="setTxPeriod(\\''+p.k+'\\')">'+p.l+'</button>';
    }).join('');
    var pillsRow = '<div class="inline" style="flex-wrap:wrap;margin-bottom:8px">'+pills+'</div>';
    var filtered = filterTxByPeriod(d.transactions, TX_PERIOD);
    if(!filtered.length){ main.innerHTML = pillsRow + '<div class="empty">No transactions'+(TX_PERIOD==='all'?' yet':' for this period')+'</div>'; return; }
    var html = pillsRow + '<div class="card">';
    filtered.forEach(function(t){
      html += '<div class="row"><div><div class="name">₱'+t.totalAmount.toFixed(2)+' · '+t.paymentMethod+'</div>' +
        '<div class="sub">'+fmtDateTime(t.timestamp)+' · '+t.copies+' copies · '+t.paperSize+'</div></div>' +
        '<span class="badge">'+t.paymentStatus+'</span></div>';
    });
    html+='</div>';
    main.innerHTML = html;
  }).catch(function(e){ main.innerHTML='<div class="empty">'+e.message+'</div>'; });
}

function renderPricing(main){
  Promise.all([api('/api/pricing'), api('/api/photo-pricing')]).then(function(r){
    var d = r[0], photo = r[1];
    var html='<div class="card">';
    d.pricing.forEach(function(p,i){
      var id='price_'+i;
      html += '<div class="row"><div><div class="name">'+p.paperSize+' · '+p.colorMode+'</div></div>' +
        '<div class="inline"><input id="'+id+'" value="'+p.pricePerPage+'" style="width:70px" inputmode="decimal">' +
        '<button class="mini-btn" onclick="savePrice(\\''+p.paperSize+'\\',\\''+p.colorMode+'\\',\\''+id+'\\')">Save</button></div></div>';
    });
    html+='</div>';
    html += '<div class="section-label">2×2 / 1×1 / Passport Photo Formats</div>';
    photo.packages.forEach(function(pkg){
      var bwId = 'photoPriceBw_'+pkg.id, colorId = 'photoPriceColor_'+pkg.id;
      html += '<div class="card"><div class="name">'+pkg.label+'</div><div class="sub" style="margin-bottom:8px">'+pkg.desc+'</div>' +
        '<div class="row"><div class="sub">Black &amp; White</div>' +
        '<div class="inline"><input id="'+bwId+'" value="'+photo.pricesBw[pkg.id]+'" style="width:70px" inputmode="decimal">' +
        '<button class="mini-btn" onclick="savePhotoPrice(\\''+pkg.id+'\\',\\'bw\\',\\''+bwId+'\\')">Save</button></div></div>' +
        '<div class="row"><div class="sub">Color</div>' +
        '<div class="inline"><input id="'+colorId+'" value="'+photo.pricesColor[pkg.id]+'" style="width:70px" inputmode="decimal">' +
        '<button class="mini-btn" onclick="savePhotoPrice(\\''+pkg.id+'\\',\\'color\\',\\''+colorId+'\\')">Save</button></div></div>' +
      '</div>';
    });
    main.innerHTML = html;
  }).catch(function(e){ main.innerHTML='<div class="empty">'+e.message+'</div>'; });
}
function savePrice(paperSize, colorMode, inputId){
  var price = parseFloat(document.getElementById(inputId).value);
  api('/api/pricing',{method:'POST',body:{paperSize:paperSize,colorMode:colorMode,price:price}})
    .then(function(){ toast('Price updated'); }).catch(function(e){ toast(e.message); });
}
function savePhotoPrice(id, mode, inputId){
  var price = parseFloat(document.getElementById(inputId).value);
  api('/api/photo-pricing',{method:'POST',body:{id:id,mode:mode,price:price}})
    .then(function(){ toast('Price updated'); }).catch(function(e){ toast(e.message); });
}

var VOUCHER_FILTER = 'all';
var VOUCHER_FILTERS = [
  {k:'all', l:'All'}, {k:'active', l:'Active'}, {k:'expired', l:'Expired'},
  {k:'used', l:'Used'}, {k:'survey', l:'Survey'},
];
function filterVouchers(vs, filter){
  if (filter === 'all') return vs;
  if (filter === 'survey') return vs.filter(function(v){ return v.source === 'survey'; });
  return vs.filter(function(v){ return v.status === filter; });
}
function setVoucherFilter(f){ VOUCHER_FILTER = f; render(); }

function renderVouchers(main){
  api('/api/vouchers').then(function(d){
    var html = '<div class="card">' +
      '<label>Amount (₱)</label><input id="voucherAmt" placeholder="0.00" inputmode="decimal">' +
      '<div class="inline">' +
        '<div style="flex:1"><label>Quantity</label><input id="voucherQty" value="1" inputmode="numeric"></div>' +
        '<div style="flex:1"><label>Expiry (days, 0=never)</label><input id="voucherDays" value="0" inputmode="numeric"></div>' +
      '</div>' +
      '<button onclick="genVoucher()">Generate</button>' +
    '</div>';

    var pills = VOUCHER_FILTERS.map(function(f){
      return '<button class="mini-btn" style="background:'+(VOUCHER_FILTER===f.k?'#1a2a6c':'#9ca3af')+'" onclick="setVoucherFilter(\\''+f.k+'\\')">'+f.l+'</button>';
    }).join('');
    html += '<div class="inline" style="flex-wrap:wrap;margin:10px 0">'+pills+'</div>';

    var filtered = filterVouchers(d.vouchers, VOUCHER_FILTER);
    if(!filtered.length){ html += '<div class="empty">No vouchers here</div>'; }
    else {
      html += '<div class="card">';
      filtered.forEach(function(v){
        var expiryTxt = v.expiresAt ? ((v.status === 'expired' ? 'Expired ' : 'Expires ')+fmtDate(v.expiresAt)) : 'Never expires';
        var surveyTag = v.source === 'survey' ? ' <span class="badge" style="background:rgba(124,58,237,0.12);color:#7c3aed">SURVEY</span>' : '';
        html += '<div class="row"><div><div class="name">'+v.code+surveyTag+'</div><div class="sub">₱'+v.amount.toFixed(2)+' · '+v.status+'</div>' +
          '<div class="sub">Created '+fmtDate(v.createdAt)+' · '+expiryTxt+'</div></div>' +
          '<div class="inline"><span class="badge">'+v.status+'</span><button class="del" onclick="delVoucher(\\''+v.code+'\\')">✕</button></div></div>';
      });
      html += '</div>';
    }
    main.innerHTML = html;
  }).catch(function(e){ main.innerHTML='<div class="empty">'+e.message+'</div>'; });
}
function genVoucher(){
  var amt = parseFloat(document.getElementById('voucherAmt').value);
  if(!amt || amt<=0){ toast('Enter a valid amount'); return; }
  var qty = parseInt(document.getElementById('voucherQty').value, 10);
  if (!qty || qty < 1) qty = 1;
  var days = parseInt(document.getElementById('voucherDays').value, 10);
  if (!days || days < 0) days = 0;
  api('/api/vouchers',{method:'POST',body:{amount:amt,quantity:qty,expiryDays:days}})
    .then(function(d){ toast(d.vouchers.length+' voucher'+(d.vouchers.length>1?'s':'')+' created'); render(); })
    .catch(function(e){ toast(e.message); });
}
function delVoucher(code){
  if(!confirm('Delete voucher '+code+'?')) return;
  api('/api/vouchers/delete',{method:'POST',body:{code:code}}).then(function(){ toast('Deleted'); render(); }).catch(function(e){ toast(e.message); });
}

function renderTemplates(main){
  Promise.all([api('/api/template-settings'), api('/api/templates'), api('/api/subscriptions')]).then(function(r){
    var settings = r[0], templates = r[1].templates, subs = r[2].subscriptions;
    var html =
      '<div class="card">' +
        '<label>Template Expiry (hours)</label><input id="expiryHours" value="'+settings.expiryHours+'" inputmode="decimal">' +
        '<label>Subscription Price (₱)</label><input id="subPrice" value="'+settings.subscriptionPrice+'" inputmode="decimal">' +
        '<button onclick="saveTemplateSettings()">Save</button>' +
      '</div>' +
      '<div class="section-label">All Templates ('+templates.length+')</div>';
    if(!templates.length){ html += '<div class="empty">No templates saved</div>'; }
    else {
      html += '<div class="card">';
      templates.forEach(function(t){
        html += '<div class="row"><div><div class="name">'+t.name+'</div>' +
          '<div class="sub">'+(t.accountId?('Account: '+t.accountId):'Guest')+'</div></div>' +
          '<div class="inline"><span class="badge">'+(t.isPermanent?'PERM':'TEMP')+'</span>' +
          '<button class="del" onclick="delTemplate('+t.id+')">✕</button></div></div>';
      });
      html += '</div>';
    }
    html += '<div class="section-label">Subscriptions ('+subs.length+')</div>';
    if(!subs.length){ html += '<div class="empty">No subscriptions yet</div>'; }
    else {
      html += '<div class="card">';
      subs.forEach(function(s){
        html += '<div class="row"><div><div class="name">'+s.accountId+'</div>' +
          '<div class="sub">'+fmtDate(s.createdAt)+'</div></div>' +
          '<span class="badge">'+s.status.toUpperCase()+'</span></div>';
      });
      html += '</div>';
    }
    main.innerHTML = html;
  }).catch(function(e){ main.innerHTML='<div class="empty">'+e.message+'</div>'; });
}
function saveTemplateSettings(){
  var expiryHours = document.getElementById('expiryHours').value;
  var subPrice = document.getElementById('subPrice').value;
  api('/api/template-settings',{method:'POST',body:{expiryHours:expiryHours,subscriptionPrice:subPrice}})
    .then(function(){ toast('Saved'); render(); }).catch(function(e){ toast(e.message); });
}
function delTemplate(id){
  if(!confirm('Delete this template?')) return;
  api('/api/templates/delete',{method:'POST',body:{id:id}}).then(function(){ toast('Deleted'); render(); }).catch(function(e){ toast(e.message); });
}

function renderPrinter(main){
  api('/api/printer').then(function(d){
    var p = d.printer;
    main.innerHTML =
      '<div class="card"><div class="row"><div><div class="name">Active Printer</div>' +
      '<div class="sub">'+(p ? (p.name||p.host)+' — '+p.host+':'+p.port : 'Not configured')+'</div></div>' +
      '<button class="mini-btn" id="testPrintBtn" style="background:#1a2a6c" onclick="doTestPrint()"'+(p?'':' disabled')+'>Test Print</button></div></div>' +
      '<button id="checkInkBtn" onclick="checkInkLevels()"'+(p?'':' disabled')+'>🧪 Check Ink / Toner Levels</button>' +
      '<div id="inkLevels"></div>' +
      '<div class="section-label">Scan for Printers</div>' +
      '<div class="card">' +
        '<button id="scanPrinterBtn" onclick="scanPrinters()">🔍 Scan Network</button>' +
        '<div id="printerResults"></div>' +
      '</div>' +
      '<div class="section-label">Manual Setup</div>' +
      '<div class="card">' +
      '<label>Printer IP Address</label><input id="pHost" value="'+(p?p.host:'')+'" placeholder="192.168.1.50">' +
      '<label>Port</label><input id="pPort" value="'+(p?p.port:631)+'" placeholder="631" inputmode="numeric">' +
      '<button onclick="savePrinter()">Save Printer</button></div>';
  }).catch(function(e){ main.innerHTML='<div class="empty">'+e.message+'</div>'; });
}
function savePrinter(){
  var host=document.getElementById('pHost').value.trim();
  var port=parseInt(document.getElementById('pPort').value,10);
  if(!host||!port){ toast('Enter host and port'); return; }
  api('/api/printer',{method:'POST',body:{host:host,port:port,name:host}}).then(function(){ toast('Printer saved'); render(); }).catch(function(e){ toast(e.message); });
}
function scanPrinters(){
  var btn=document.getElementById('scanPrinterBtn');
  btn.disabled=true; btn.textContent='Scanning…';
  api('/api/printer/scan',{method:'POST',timeoutMs:8000}).then(function(d){
    var box=document.getElementById('printerResults');
    if(!d.printers.length){ box.innerHTML='<div class="empty">No printers found</div>'; return; }
    var html='';
    d.printers.forEach(function(p,i){
      html += '<div class="row"><div><div class="name">'+(p.name||p.host)+'</div><div class="sub">'+p.host+':'+p.port+'</div></div>' +
        '<button class="mini-btn" onclick=\\'selectPrinter('+i+')\\'>Use</button></div>';
    });
    box.innerHTML = html;
    window.__scannedPrinters = d.printers;
  }).catch(function(e){ toast(e.message); }).finally(function(){ btn.disabled=false; btn.textContent='🔍 Scan Network'; });
}
function selectPrinter(i){
  var p = window.__scannedPrinters[i];
  api('/api/printer',{method:'POST',body:{host:p.host,port:p.port,name:p.name||p.host}})
    .then(function(){ toast('Printer saved'); render(); }).catch(function(e){ toast(e.message); });
}
function doTestPrint(){
  var btn=document.getElementById('testPrintBtn');
  btn.disabled=true; btn.textContent='Printing…';
  api('/api/printer/test',{method:'POST',timeoutMs:15000}).then(function(){ toast('Test page sent'); })
    .catch(function(e){ toast(e.message); }).finally(function(){ btn.disabled=false; btn.textContent='Test Print'; });
}
function checkInkLevels(){
  var btn=document.getElementById('checkInkBtn');
  var box=document.getElementById('inkLevels');
  btn.disabled=true; btn.textContent='Checking…';
  api('/api/printer/ink',{method:'POST',timeoutMs:15000}).then(function(d){
    var ink = d.ink;
    if (!ink.supported || !ink.markers.length) { box.innerHTML = '<div class="empty">This printer doesn\\'t report ink/toner levels.</div>'; return; }
    box.innerHTML = '<div class="card">' + ink.markers.map(function(m){
      var color = m.level <= 15 ? '#ef4444' : (m.level <= 35 ? '#f0b429' : '#22c55e');
      return '<div style="margin-bottom:10px">' +
        '<div class="row" style="padding:0 0 4px;border:none"><div class="name">' + m.name + ' (' + m.color + ')</div><div class="name">' + m.level + '%</div></div>' +
        '<div style="height:10px;border-radius:5px;background:rgba(26,42,108,0.1);overflow:hidden">' +
        '<div style="width:' + Math.max(0,Math.min(100,m.level)) + '%;height:100%;background:' + color + '"></div></div>' +
      '</div>';
    }).join('') + '</div>';
  }).catch(function(e){ box.innerHTML = '<div class="empty">' + e.message + '</div>'; })
    .finally(function(){ btn.disabled=false; btn.textContent='🧪 Check Ink / Toner Levels'; });
}

function renderPrintFile(main){
  api('/api/printer').then(function(d){
    var p = d.printer;
    main.innerHTML =
      '<div class="card"><div class="row"><div><div class="name">Active Printer</div>' +
      '<div class="sub">'+(p ? (p.name||p.host)+' — '+p.host+':'+p.port : 'Not configured — set one up in the Printer tab first')+'</div></div></div></div>' +
      '<div class="section-label">Upload a File to Print</div>' +
      '<div class="card">' +
        '<label>File (PDF or image)</label><input id="printFileInput" type="file" accept="application/pdf,image/*" style="margin-bottom:14px">' +
        '<div class="inline">' +
          '<div style="flex:1"><label>Copies</label><input id="printCopies" value="1" inputmode="numeric"></div>' +
          '<div style="flex:1"><label>Color</label>' +
            '<select id="printColor" style="width:100%;background:#e8eaf0;border:1.5px solid rgba(26,42,108,0.12);border-radius:10px;padding:12px 14px;font-size:15px;font-weight:600;color:#1a2a6c;margin-bottom:14px">' +
              '<option value="1">Color</option><option value="0">Black &amp; White</option>' +
            '</select></div>' +
        '</div>' +
        '<button id="uploadPrintBtn" onclick="doUploadPrint()"'+(p?'':' disabled')+'>🖨️ Upload &amp; Print</button>' +
      '</div>' +
      '<div class="sub">Sent straight to the printer above — no in-app print options (paper size, page range) apply here. Meant for quickly testing that printing works over this connection.</div>';
  }).catch(function(e){ main.innerHTML='<div class="empty">'+e.message+'</div>'; });
}
function doUploadPrint(){
  var input = document.getElementById('printFileInput');
  var file = input.files && input.files[0];
  if (!file) { toast('Choose a file first'); return; }
  var copies = parseInt(document.getElementById('printCopies').value, 10) || 1;
  var color = document.getElementById('printColor').value === '1';
  var btn = document.getElementById('uploadPrintBtn');
  btn.disabled = true; btn.textContent = 'Uploading…';
  var reader = new FileReader();
  reader.onload = function(){
    var dataUrl = reader.result;
    var base64 = dataUrl.substring(dataUrl.indexOf(',') + 1);
    btn.textContent = 'Printing…';
    api('/api/print', {
      method: 'POST',
      timeoutMs: 90000,
      body: { filename: file.name, mimeType: file.type || 'application/pdf', dataBase64: base64, copies: copies, color: color },
    }).then(function(){
      toast('Sent to printer');
      input.value = '';
    }).catch(function(e){ toast(e.message); })
      .finally(function(){ btn.disabled = false; btn.textContent = '🖨️ Upload & Print'; });
  };
  reader.onerror = function(){ toast('Could not read file'); btn.disabled = false; btn.textContent = '🖨️ Upload & Print'; };
  reader.readAsDataURL(file);
}

function renderEsp32(main){
  api('/api/esp32').then(function(d){
    main.innerHTML =
      '<div class="card"><div class="row"><div><div class="name">Cash Acceptor (ESP32)</div>' +
      '<div class="sub">'+(d.ip ? d.ip+':8765' : 'Not configured')+'</div></div>' +
      '<button class="mini-btn" id="testEsp32Btn" style="background:#1a2a6c" onclick="doTestEsp32()"'+(d.ip?'':' disabled')+'>Test</button></div></div>' +
      '<div class="section-label">Scan for Cash Acceptor</div>' +
      '<div class="card">' +
        '<button id="scanEsp32Btn" onclick="scanEsp32()">🔍 Scan Network</button>' +
        '<div id="esp32Results"></div>' +
      '</div>' +
      '<div class="section-label">Manual Setup</div>' +
      '<div class="card">' +
      '<label>ESP32 IP Address</label><input id="eIp" value="'+(d.ip||'')+'" placeholder="192.168.0.100">' +
      '<button onclick="saveEsp32()">Save Cash Acceptor</button></div>';
  }).catch(function(e){ main.innerHTML='<div class="empty">'+e.message+'</div>'; });
}
function saveEsp32(){
  var ip=document.getElementById('eIp').value.trim();
  if(!ip){ toast('Enter an IP'); return; }
  api('/api/esp32',{method:'POST',body:{ip:ip}}).then(function(){ toast('Saved'); render(); }).catch(function(e){ toast(e.message); });
}
function scanEsp32(){
  var btn=document.getElementById('scanEsp32Btn');
  btn.disabled=true; btn.textContent='Scanning…';
  api('/api/esp32/scan',{method:'POST',timeoutMs:15000}).then(function(d){
    var box=document.getElementById('esp32Results');
    if(!d.devices.length){ box.innerHTML='<div class="empty">No cash acceptor found</div>'; return; }
    var html='';
    d.devices.forEach(function(ip){
      html += '<div class="row"><div><div class="name">'+ip+'</div></div>' +
        '<button class="mini-btn" onclick=\\'selectEsp32("'+ip+'")\\'>Use</button></div>';
    });
    box.innerHTML = html;
  }).catch(function(e){ toast(e.message); }).finally(function(){ btn.disabled=false; btn.textContent='🔍 Scan Network'; });
}
function selectEsp32(ip){
  api('/api/esp32',{method:'POST',body:{ip:ip}}).then(function(){ toast('Cash acceptor saved'); render(); }).catch(function(e){ toast(e.message); });
}
function doTestEsp32(){
  var btn=document.getElementById('testEsp32Btn');
  btn.disabled=true; btn.textContent='Testing…';
  api('/api/esp32/test',{method:'POST',timeoutMs:10000}).then(function(d){
    toast(d.connected ? 'Connected' : 'Connection failed');
  }).catch(function(e){ toast(e.message); }).finally(function(){ btn.disabled=false; btn.textContent='Test'; });
}

var camPollTimer = null;
function renderCamera(main){
  var host = location.hostname;
  var camOrigin = 'https://' + host + ':' + CAMERA_TLS_PORT;
  main.innerHTML =
    '<div class="card" style="padding:10px;background:rgba(240,180,41,0.1);border:1px solid rgba(240,180,41,0.4)">' +
      '<div class="sub">First time here? The camera/mic feed is a separate secure connection from this page — your ' +
      'browser needs to trust it once. <a href="' + camOrigin + '" target="_blank" style="color:#1a2a6c;font-weight:700">Tap here</a>, ' +
      'accept the "not private" warning (expected — it\\'s a local self-signed certificate, never leaves your network), then come back to this tab.</div>' +
    '</div>' +
    '<div class="card" style="padding:8px">' +
      '<img id="camImg" style="width:100%;border-radius:10px;display:block;background:#111" ' +
        'onerror="document.getElementById(\\'camErr\\').style.display=\\'block\\'" ' +
        'onload="document.getElementById(\\'camErr\\').style.display=\\'none\\'">' +
      '<div id="camErr" class="empty" style="display:none">Camera feed unavailable — trust the camera connection above first, or it may be in use elsewhere on the tablet.</div>' +
    '</div>' +
    '<div class="inline" style="gap:10px;margin-top:10px">' +
      '<button id="micBtn" style="flex:1;background:#1e3a8a" onclick="toggleMic()">🎤 Speak to Kiosk</button>' +
      '<button id="listenBtn" style="flex:1;background:#1e3a8a" onclick="toggleListen()">🎧 Listen to Kiosk</button>' +
    '</div>' +
    '<div id="micStatus" class="sub" style="text-align:center;margin-top:4px"></div>' +
    '<div class="section-label" style="margin-top:16px">About</div>' +
    '<div class="card"><div class="sub">Live MJPEG video from the tablet\\'s front camera, always on. Speak into your phone to have it play from the kiosk speaker, or listen in on the kiosk\\'s microphone — only one side at a time.</div></div>';
  var img = document.getElementById('camImg');
  var connect = function(){
    // A fresh query string forces a new connection — the MJPEG stream itself
    // then keeps pushing frames continuously over that one connection, no
    // per-frame polling needed.
    img.src = camOrigin + '/stream?t=' + Date.now();
  };
  connect();
  // If the stream connection ever drops (server restart), retry periodically
  // rather than polling for individual frames.
  camPollTimer = setInterval(function(){
    if (document.getElementById('camErr').style.display === 'block') connect();
  }, 5000);
}

// ── Speak to kiosk: mic → tablet speaker, via native /speak ──────────────────
var micActive = false, micProc = null, micStream = null, micCtx = null;
function toggleMic(){
  var btn = document.getElementById('micBtn'), st = document.getElementById('micStatus');
  if (micActive) { stopMic(); btn.textContent = '🎤 Speak to Kiosk'; btn.style.background = '#1e3a8a'; st.textContent = ''; micActive = false; return; }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    alert('Your browser is blocking microphone access on this page. Make sure you loaded this page as https:// (not http://), and that you\\'ve accepted its security warning already (you must, to see this page at all).');
    return;
  }
  if (listenActive) toggleListen();
  var host = location.hostname;
  navigator.mediaDevices.getUserMedia({ audio: { sampleRate: 16000, channelCount: 1, echoCancellation: true, noiseSuppression: true } })
    .then(function(stream){
      micStream = stream;
      micCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 16000 });
      var src = micCtx.createMediaStreamSource(micStream);
      micProc = micCtx.createScriptProcessor(4096, 1, 1);
      src.connect(micProc); micProc.connect(micCtx.destination);
      micProc.onaudioprocess = function(e){
        if (!micActive) return;
        var f32 = e.inputBuffer.getChannelData(0);
        var i16 = new Int16Array(f32.length);
        for (var i = 0; i < f32.length; i++) i16[i] = Math.max(-32768, Math.min(32767, f32[i] * 32768));
        fetch('https://' + host + ':' + CAMERA_TLS_PORT + '/speak', {
          method: 'POST', body: i16.buffer,
          headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(i16.buffer.byteLength) },
        }).catch(function(){});
      };
      micActive = true;
      btn.textContent = '🔴 Stop Speaking'; btn.style.background = '#dc2626';
      st.textContent = 'Mic on — tablet speaker active';
    })
    .catch(function(e){ alert('Microphone error: ' + e.message + '\\n\\nAllow microphone access in your browser.'); });
}
function stopMic(){
  try { micProc && micProc.disconnect(); } catch (e) {}
  try { micStream && micStream.getTracks().forEach(function(t){ t.stop(); }); } catch (e) {}
  try { micCtx && micCtx.close(); } catch (e) {}
  micProc = null; micStream = null; micCtx = null;
}
window.addEventListener('beforeunload', stopMic);

// ── Listen to kiosk: tablet mic → phone speaker, via native /mic ─────────────
var listenActive = false, listenReader = null, listenCtx = null, listenNextTime = 0;
function toggleListen(){
  var btn = document.getElementById('listenBtn'), st = document.getElementById('micStatus');
  if (listenActive) { stopListen(); btn.textContent = '🎧 Listen to Kiosk'; btn.style.background = '#1e3a8a'; st.textContent = ''; listenActive = false; return; }
  if (micActive) toggleMic();
  var host = location.hostname;
  listenActive = true;
  btn.textContent = '🔴 Stop Listening'; btn.style.background = '#dc2626';
  st.textContent = 'Listening to kiosk mic…';
  listenCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 16000 });
  listenNextTime = listenCtx.currentTime;
  fetch('https://' + host + ':' + CAMERA_TLS_PORT + '/mic').then(function(resp){
    listenReader = resp.body.getReader();
    function pump(){
      if (!listenActive) { try { listenReader.cancel(); } catch (e) {} return; }
      listenReader.read().then(function(res){
        if (res.done || !listenActive) return;
        var chunk = res.value;
        var i16 = new Int16Array(chunk.buffer, chunk.byteOffset, chunk.byteLength >> 1);
        var f32 = new Float32Array(i16.length);
        for (var i = 0; i < i16.length; i++) f32[i] = i16[i] / 32768;
        var abuf = listenCtx.createBuffer(1, f32.length, 16000);
        abuf.copyToChannel(f32, 0);
        var src = listenCtx.createBufferSource();
        src.buffer = abuf; src.connect(listenCtx.destination);
        var startAt = Math.max(listenCtx.currentTime, listenNextTime);
        src.start(startAt);
        listenNextTime = startAt + abuf.duration;
        pump();
      }).catch(function(){});
    }
    pump();
  }).catch(function(e){
    toast('Listen failed: ' + e.message);
    stopListen(); listenActive = false;
    btn.textContent = '🎧 Listen to Kiosk'; btn.style.background = '#1e3a8a'; st.textContent = '';
  });
}
function stopListen(){
  try { listenReader && listenReader.cancel(); } catch (e) {}
  try { listenCtx && listenCtx.close(); } catch (e) {}
  listenReader = null; listenCtx = null;
}
window.addEventListener('beforeunload', stopListen);

function renderSurveyTab(main){
  Promise.all([api('/api/survey'), api('/api/survey/responses')]).then(function(r){
    var survey = r[0], s = survey.stats, resp = r[1].responses;
    var html =
      '<div class="card row" style="border-left:4px solid '+(survey.enabled?'#22c55e':'#9ca3af')+'">' +
        '<div><div class="name">📝 Post-Print Survey</div>' +
        '<div class="sub">'+(survey.enabled?'Shown after each print job, before Completed.':'Off — customers go straight to Completed.')+'</div></div>' +
        '<button class="mini-btn" style="background:'+(survey.enabled?'#ef4444':'#22c55e')+'" onclick="toggleSurvey('+(!survey.enabled)+')">'+(survey.enabled?'Turn Off':'Turn On')+'</button>' +
      '</div>' +
      '<div class="section-label">Question Wording</div>' +
      '<div class="card">' +
        QUESTION_FIELDS.map(function(f){
          return '<label>'+f.label+'</label><input id="q_'+f.key+'" value="'+(survey.questions[f.key]||'').replace(/"/g,'&quot;')+'">';
        }).join('') +
      '</div>' +
      '<div class="inline" style="gap:10px">' +
        '<button style="flex:1" onclick="saveQuestions()">Save Wording</button>' +
        '<button style="flex:1;background:#6b7a99" onclick="resetQuestions()">Reset to Default</button>' +
      '</div>' +
      '<div class="card row" style="border-left:4px solid '+(survey.rewardEnabled?'#22c55e':'#9ca3af')+'">' +
        '<div><div class="name">🎟️ Reward Voucher</div>' +
        '<div class="sub">'+(survey.rewardEnabled?'Customers get a voucher for completing the survey.':'Off — survey runs without a reward voucher.')+'</div></div>' +
        '<button class="mini-btn" style="background:'+(survey.rewardEnabled?'#ef4444':'#22c55e')+'" onclick="toggleReward('+(!survey.rewardEnabled)+')">'+(survey.rewardEnabled?'Turn Off':'Turn On')+'</button>' +
      '</div>' +
      '<div class="card"'+(survey.rewardEnabled?'':' style="opacity:.5"')+'><div class="row"><div><div class="name">Reward Voucher Settings</div>' +
        '<div class="sub">Amount and expiry given per response</div></div></div>' +
        '<label>Amount (₱)</label><input id="rewardAmt" value="'+survey.rewardAmount+'" inputmode="decimal"'+(survey.rewardEnabled?'':' disabled')+'>' +
        '<label>Expires after (days, 0 = never)</label><input id="rewardDays" value="'+survey.rewardExpiryDays+'" inputmode="numeric"'+(survey.rewardEnabled?'':' disabled')+'>' +
        '<button onclick="saveSurveyReward()"'+(survey.rewardEnabled?'':' disabled')+'>Save Reward Settings</button></div>' +
      '<button id="printReportBtn" onclick="doPrintReport()">🖨️ Print Daily Report</button>';
    if (s.total > 0) {
      html += '<div class="stats-row" style="margin-top:12px">' +
        '<div class="stat"><div class="val">'+s.avgSpeed.toFixed(1)+'</div><div class="lbl">Avg Speed</div></div>' +
        '<div class="stat"><div class="val">'+s.avgQuality.toFixed(1)+'</div><div class="lbl">Avg Quality</div></div>' +
        '<div class="stat"><div class="val">'+s.avgEase.toFixed(1)+'</div><div class="lbl">Avg Ease</div></div>' +
        '<div class="stat"><div class="val">'+s.wouldReturnPct.toFixed(0)+'%</div><div class="lbl">Would Return</div></div>' +
      '</div>';
    }
    if (s.reliabilityBreakdown.length) {
      html += '<div class="section-label">Machine Reliability Breakdown</div><div class="card">';
      s.reliabilityBreakdown.forEach(function(b){
        html += '<div class="row"><div class="name">'+b.reliability+'</div><div>'+b.count+'</div></div>';
      });
      html += '</div>';
    }
    html += '<div class="section-label">All Responses ('+resp.length+')</div>';
    if (!resp.length) { html += '<div class="empty">No survey responses yet</div>'; }
    else {
      html += '<div class="card">';
      resp.forEach(function(r){
        html += '<div class="row"><div><div class="name">'+fmtDateTime(r.createdAt)+'</div>' +
          '<div class="sub">Speed '+r.speedRating+'★ · Quality '+r.printQualityRating+'★ · Ease '+r.easeOfUseRating+'★ · '+r.paymentMethod+' · '+r.reliability+' · '+r.recommend +
          (r.comment ? ' · "'+r.comment+'"' : '') + '</div></div>' +
          (r.voucherCode ? '<span class="badge">'+r.voucherCode+'</span>' : '') +
        '</div>';
      });
      html += '</div>';
    }
    main.innerHTML = html;
  }).catch(function(e){ main.innerHTML='<div class="empty">'+e.message+'</div>'; });
}
function doPrintReport(){
  var btn=document.getElementById('printReportBtn');
  btn.disabled=true; btn.textContent='Printing…';
  api('/api/survey/print',{method:'POST',timeoutMs:20000}).then(function(){
    toast('Report sent to kiosk printer');
  }).catch(function(e){ toast(e.message); }).finally(function(){ btn.disabled=false; btn.textContent='🖨️ Print Daily Report'; });
}

if (TOKEN) { showApp(); }
</script>
</body>
</html>`;
