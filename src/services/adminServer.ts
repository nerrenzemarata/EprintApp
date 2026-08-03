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

import { FileServer, AdminRequestEvent } from '../../modules/file-server';
import {
  getTransactions, getTotalRevenue, getTodayRevenue,
  getAllPricing, updatePricing,
  createVoucher, getAllVouchers, deleteVoucher,
  getAllTemplates, getAllSubscriptions, deleteTemplate,
  validateAdmin, getSetting, setSetting,
} from '../database';
import { getPrinterConfig, setPrinterConfig } from './printerConfig';
import { loadESP32IP, saveESP32IP } from '../bluetooth/ESP32Service';
import { checkAndAutoToggleSystem, isAutoDetectEnabled, setAutoDetectEnabled } from './readinessCheck';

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
    if (method === 'POST' && path === '/api/check-readiness') {
      const result = await checkAndAutoToggleSystem();
      return respond(requestId, 200, 'application/json', json({ ok: true, ...result }));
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

    if (method === 'GET' && path === '/api/vouchers') {
      return respond(requestId, 200, 'application/json', json({ ok: true, vouchers: await getAllVouchers() }));
    }
    if (method === 'POST' && path === '/api/vouchers') {
      const amount = parseFloat(body.amount);
      if (isNaN(amount) || amount <= 0) return respond(requestId, 400, 'application/json', json({ ok: false, message: 'Invalid amount.' }));
      const voucher = await createVoucher(amount);
      return respond(requestId, 200, 'application/json', json({ ok: true, voucher }));
    }
    if (method === 'POST' && path === '/api/vouchers/delete') {
      if (!body.code) return respond(requestId, 400, 'application/json', json({ ok: false, message: 'Missing code.' }));
      await deleteVoucher(body.code);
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

    if (method === 'GET' && path === '/api/esp32') {
      return respond(requestId, 200, 'application/json', json({ ok: true, ip: await loadESP32IP() }));
    }
    if (method === 'POST' && path === '/api/esp32') {
      if (!body.ip) return respond(requestId, 400, 'application/json', json({ ok: false, message: 'Invalid IP.' }));
      await saveESP32IP(body.ip);
      return respond(requestId, 200, 'application/json', json({ ok: true }));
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
var TABS = [
  {k:'overview', l:'📊 Overview'},
  {k:'transactions', l:'🧾 Transactions'},
  {k:'pricing', l:'💰 Pricing'},
  {k:'vouchers', l:'🎟️ Vouchers'},
  {k:'templates', l:'📋 Templates'},
  {k:'printer', l:'🖨️ Printer'},
  {k:'esp32', l:'💵 Cash Acceptor'},
  {k:'camera', l:'📷 Camera'},
];
var CAMERA_PORT = 8082;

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
  TABS.forEach(function(t){
    var b=document.getElementById('tab-'+t.k);
    if(b) b.className = (t.k===TAB) ? 'active' : '';
  });
  var main=document.getElementById('main');
  main.innerHTML='<div class="empty">Loading…</div>';
  var renderers = {
    overview: renderOverview, transactions: renderTransactions, pricing: renderPricing,
    vouchers: renderVouchers, templates: renderTemplates, printer: renderPrinter, esp32: renderEsp32,
    camera: renderCamera,
  };
  (renderers[TAB] || renderOverview)(main);
}

function renderOverview(main){
  Promise.all([api('/api/stats'), api('/api/system'), api('/api/auto-detect')]).then(function(r){
    var d = r[0], sys = r[1], auto = r[2];
    main.innerHTML =
      '<div class="stats-row">' +
        '<div class="stat"><div class="val">₱'+d.totalRevenue.toFixed(0)+'</div><div class="lbl">Total</div></div>' +
        '<div class="stat"><div class="val">₱'+d.todayRevenue.toFixed(0)+'</div><div class="lbl">Today</div></div>' +
        '<div class="stat"><div class="val">'+d.totalTx+'</div><div class="lbl">Orders</div></div>' +
      '</div>' +
      '<div class="section-label">Kiosk Status</div>' +
      '<div class="card row" style="border-left:4px solid '+(sys.enabled?'#22c55e':'#ef4444')+'">' +
        '<div><div class="name">'+(sys.enabled?'🟢 System Online':'🔴 System Disabled')+'</div>' +
        '<div class="sub">'+(sys.enabled?'Customers can print normally.':'Kiosk shows "Temporarily Unavailable".')+'</div></div>' +
        '<button class="mini-btn" style="background:'+(sys.enabled?'#ef4444':'#22c55e')+'" onclick="toggleSystem('+(!sys.enabled)+')">'+(sys.enabled?'Disable':'Enable')+'</button>' +
      '</div>' +
      '<div class="card row" style="border-left:4px solid '+(auto.enabled?'#22c55e':'#9ca3af')+'">' +
        '<div><div class="name">🔍 Auto-Detect Printer &amp; Cash Acceptor</div>' +
        '<div class="sub">'+(auto.enabled?'Checking every 30s — auto-disables the kiosk if either goes offline.':'Off — use manual Disable/Enable above.')+'</div></div>' +
        '<button id="autoDetectBtn" class="mini-btn" style="background:'+(auto.enabled?'#ef4444':'#22c55e')+'" onclick="toggleAutoDetect('+(!auto.enabled)+')">'+(auto.enabled?'Turn Off':'Turn On')+'</button>' +
      '</div>';
  }).catch(function(e){ main.innerHTML='<div class="empty">'+e.message+'</div>'; });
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

function renderTransactions(main){
  api('/api/transactions').then(function(d){
    if(!d.transactions.length){ main.innerHTML='<div class="empty">No transactions yet</div>'; return; }
    var html='<div class="card">';
    d.transactions.forEach(function(t){
      html += '<div class="row"><div><div class="name">₱'+t.totalAmount.toFixed(2)+' · '+t.paymentMethod+'</div>' +
        '<div class="sub">'+new Date(t.timestamp).toLocaleString()+' · '+t.copies+' copies · '+t.paperSize+'</div></div>' +
        '<span class="badge">'+t.paymentStatus+'</span></div>';
    });
    html+='</div>';
    main.innerHTML = html;
  }).catch(function(e){ main.innerHTML='<div class="empty">'+e.message+'</div>'; });
}

function renderPricing(main){
  api('/api/pricing').then(function(d){
    var html='<div class="card">';
    d.pricing.forEach(function(p,i){
      var id='price_'+i;
      html += '<div class="row"><div><div class="name">'+p.paperSize+' · '+p.colorMode+'</div></div>' +
        '<div class="inline"><input id="'+id+'" value="'+p.pricePerPage+'" style="width:70px" inputmode="decimal">' +
        '<button class="mini-btn" onclick="savePrice(\\''+p.paperSize+'\\',\\''+p.colorMode+'\\',\\''+id+'\\')">Save</button></div></div>';
    });
    html+='</div>';
    main.innerHTML = html;
  }).catch(function(e){ main.innerHTML='<div class="empty">'+e.message+'</div>'; });
}
function savePrice(paperSize, colorMode, inputId){
  var price = parseFloat(document.getElementById(inputId).value);
  api('/api/pricing',{method:'POST',body:{paperSize:paperSize,colorMode:colorMode,price:price}})
    .then(function(){ toast('Price updated'); }).catch(function(e){ toast(e.message); });
}

function renderVouchers(main){
  api('/api/vouchers').then(function(d){
    var html = '<div class="card"><div class="inline">' +
      '<input id="voucherAmt" placeholder="Amount" inputmode="decimal">' +
      '<button class="mini-btn" onclick="genVoucher()">Generate</button></div></div>';
    if(!d.vouchers.length){ html += '<div class="empty">No vouchers yet</div>'; }
    else {
      html += '<div class="card">';
      d.vouchers.forEach(function(v){
        html += '<div class="row"><div><div class="name">'+v.code+'</div><div class="sub">₱'+v.amount.toFixed(2)+' · '+v.status+'</div></div>' +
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
  api('/api/vouchers',{method:'POST',body:{amount:amt}}).then(function(){ toast('Voucher created'); render(); }).catch(function(e){ toast(e.message); });
}
function delVoucher(code){
  if(!confirm('Delete voucher '+code+'?')) return;
  api('/api/vouchers/delete',{method:'POST',body:{code:code}}).then(function(){ toast('Deleted'); render(); }).catch(function(e){ toast(e.message); });
}

function renderTemplates(main){
  api('/api/templates').then(function(d){
    if(!d.templates.length){ main.innerHTML='<div class="empty">No templates saved</div>'; return; }
    var html='<div class="card">';
    d.templates.forEach(function(t){
      html += '<div class="row"><div><div class="name">'+t.name+'</div>' +
        '<div class="sub">'+(t.accountId?('Account: '+t.accountId):'Guest')+'</div></div>' +
        '<div class="inline"><span class="badge">'+(t.isPermanent?'PERM':'TEMP')+'</span>' +
        '<button class="del" onclick="delTemplate('+t.id+')">✕</button></div></div>';
    });
    html+='</div>';
    main.innerHTML = html;
  }).catch(function(e){ main.innerHTML='<div class="empty">'+e.message+'</div>'; });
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
      '<div class="sub">'+(p ? (p.name||p.host)+' — '+p.host+':'+p.port : 'Not configured')+'</div></div></div></div>' +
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

function renderEsp32(main){
  api('/api/esp32').then(function(d){
    main.innerHTML =
      '<div class="card"><div class="row"><div><div class="name">Cash Acceptor (ESP32)</div>' +
      '<div class="sub">'+(d.ip ? d.ip+':8765' : 'Not configured')+'</div></div></div></div>' +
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

var camPollTimer = null;
function renderCamera(main){
  main.innerHTML =
    '<div class="card" style="padding:8px">' +
      '<img id="camImg" style="width:100%;border-radius:10px;display:block;background:#111" ' +
        'onerror="document.getElementById(\\'camErr\\').style.display=\\'block\\'" ' +
        'onload="document.getElementById(\\'camErr\\').style.display=\\'none\\'">' +
      '<div id="camErr" class="empty" style="display:none">Camera feed unavailable — the kiosk may be away from its Home screen, or the camera permission was denied on the tablet.</div>' +
    '</div>' +
    '<div class="section-label" style="margin-top:16px">About</div>' +
    '<div class="card"><div class="sub">Live view from the tablet\\'s front camera, refreshed automatically about once a second. Only active while the kiosk is idle on its Home screen (paused while an admin is using the Admin screens directly on the tablet).</div></div>';
  var host = location.hostname;
  var img = document.getElementById('camImg');
  var poll = function(){
    img.src = 'http://' + host + ':' + CAMERA_PORT + '/snapshot?t=' + Date.now();
  };
  poll();
  camPollTimer = setInterval(poll, 800);
}

if (TOKEN) { showApp(); }
</script>
</body>
</html>`;
