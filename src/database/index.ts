import * as SQLite from 'expo-sqlite';
import * as FileSystem from 'expo-file-system/legacy';
import { Transaction, Voucher, Pricing, Template, Subscription, SurveyResponse } from '../types';
import { syncTransaction, syncSubscription, syncVoucher, syncHeartbeat, fetchRemotePricing } from '../services/supabaseSync';

// Fast Refresh during development re-runs App.tsx's init effect (a fresh JS
// module instance resets `db` to null) without ever closing the *previous*
// native SQLite connection — repeatedly reopening the same file this way is
// what corrupted the database earlier in development. Caching the real
// connection (and the in-flight open) on `global`, which survives Fast
// Refresh, means only the very first load ever actually opens the file.
declare global {
  // eslint-disable-next-line no-var
  var __eprintDb: SQLite.SQLiteDatabase | undefined;
  // eslint-disable-next-line no-var
  var __eprintDbInitPromise: Promise<void> | undefined;
}

let db: SQLite.SQLiteDatabase | null = null;

export const initDatabase = async () => {
  if (globalThis.__eprintDb) {
    db = globalThis.__eprintDb;
    return;
  }
  if (!globalThis.__eprintDbInitPromise) {
    globalThis.__eprintDbInitPromise = _initDatabaseOnce();
  }
  await globalThis.__eprintDbInitPromise;
  db = globalThis.__eprintDb!;
};

const _initDatabaseOnce = async () => {
  db = await SQLite.openDatabaseAsync('eprint.db');
  globalThis.__eprintDb = db;

  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL,
      fileCount INTEGER DEFAULT 0,
      totalPages INTEGER DEFAULT 0,
      colorPages INTEGER DEFAULT 0,
      bwPages INTEGER DEFAULT 0,
      paperSize TEXT DEFAULT 'A4',
      copies INTEGER DEFAULT 1,
      totalAmount REAL DEFAULT 0,
      paymentMethod TEXT DEFAULT 'cash',
      paymentStatus TEXT DEFAULT 'completed',
      files TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS vouchers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT UNIQUE NOT NULL,
      amount REAL NOT NULL,
      status TEXT DEFAULT 'active',
      createdAt TEXT NOT NULL,
      expiresAt TEXT,
      source TEXT DEFAULT 'admin'
    );

    CREATE TABLE IF NOT EXISTS pricing (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      paperSize TEXT NOT NULL,
      colorMode TEXT NOT NULL,
      pricePerPage REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admin_users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      uri TEXT NOT NULL,
      size INTEGER DEFAULT 0,
      type TEXT DEFAULT 'application/pdf',
      createdAt TEXT NOT NULL,
      expiresAt TEXT,
      isPermanent INTEGER DEFAULT 0,
      accountId TEXT,
      isPublic INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      accountId TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      status TEXT DEFAULT 'active',
      plan TEXT DEFAULT 'standard',
      remainingBw INTEGER DEFAULT 30,
      remainingColor INTEGER DEFAULT 30
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS survey_responses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      speedRating INTEGER NOT NULL DEFAULT 0,
      printQualityRating INTEGER NOT NULL DEFAULT 0,
      easeOfUseRating INTEGER NOT NULL DEFAULT 0,
      paymentMethod TEXT DEFAULT '',
      reliability TEXT DEFAULT '',
      recommend TEXT DEFAULT '',
      comment TEXT DEFAULT '',
      voucherCode TEXT,
      createdAt TEXT NOT NULL
    );
  `);

  // Seed default pricing if empty
  const pricingCount = await db.getFirstAsync<{ count: number }>('SELECT COUNT(*) as count FROM pricing');
  if (pricingCount?.count === 0) {
    await db.execAsync(`
      INSERT INTO pricing (paperSize, colorMode, pricePerPage) VALUES ('A4', 'bw', 2);
      INSERT INTO pricing (paperSize, colorMode, pricePerPage) VALUES ('A4', 'color', 8);
    `);
  }

  // Seed default admin if empty
  const adminCount = await db.getFirstAsync<{ count: number }>('SELECT COUNT(*) as count FROM admin_users');
  if (adminCount?.count === 0) {
    await db.execAsync(`INSERT INTO admin_users (username, password) VALUES ('admin', 'admin123')`);
  }

  // Seed default settings if empty
  const settingsCount = await db.getFirstAsync<{ count: number }>('SELECT COUNT(*) as count FROM settings');
  if (settingsCount?.count === 0) {
    await db.execAsync(`
      INSERT INTO settings (key, value) VALUES ('template_expiry_hours', '2');
      INSERT INTO settings (key, value) VALUES ('subscription_price', '99');
      INSERT INTO settings (key, value) VALUES ('survey_enabled', '1');
      INSERT INTO settings (key, value) VALUES ('survey_reward_enabled', '1');
      INSERT INTO settings (key, value) VALUES ('survey_reward_amount', '10');
      INSERT INTO settings (key, value) VALUES ('survey_reward_expiry_days', '0');
      INSERT INTO settings (key, value) VALUES ('free_print_enabled', '0');
      INSERT INTO settings (key, value) VALUES ('screen_saver_mode', '0');
    `);
  }

  // Migrations for existing installs
  try { await db.execAsync(`ALTER TABLE templates ADD COLUMN isPublic INTEGER DEFAULT 0`); } catch (_) {}
  try { await db.execAsync(`ALTER TABLE subscriptions ADD COLUMN plan TEXT DEFAULT 'standard'`); } catch (_) {}
  try { await db.execAsync(`ALTER TABLE subscriptions ADD COLUMN remainingBw INTEGER DEFAULT 30`); } catch (_) {}
  try { await db.execAsync(`ALTER TABLE subscriptions ADD COLUMN remainingColor INTEGER DEFAULT 30`); } catch (_) {}
  try { await db.execAsync(`ALTER TABLE vouchers ADD COLUMN source TEXT DEFAULT 'admin'`); } catch (_) {}
  await db.execAsync(`
    INSERT OR IGNORE INTO settings (key, value) VALUES ('survey_enabled', '1');
    INSERT OR IGNORE INTO settings (key, value) VALUES ('survey_reward_enabled', '1');
    INSERT OR IGNORE INTO settings (key, value) VALUES ('survey_reward_amount', '10');
    INSERT OR IGNORE INTO settings (key, value) VALUES ('survey_reward_expiry_days', '0');
    INSERT OR IGNORE INTO settings (key, value) VALUES ('free_print_enabled', '0');
    INSERT OR IGNORE INTO settings (key, value) VALUES ('screen_saver_mode', '0');
  `);

  // ── Auto-cleanup to prevent SQLITE_FULL ─────────────────────────────────
  // Keep only the 500 most recent transactions; delete the rest
  await db.runAsync(`
    DELETE FROM transactions
    WHERE id NOT IN (
      SELECT id FROM transactions ORDER BY id DESC LIMIT 500
    )
  `);

  // Delete expired templates
  await db.runAsync(`
    DELETE FROM templates
    WHERE isPermanent = 0
      AND expiresAt IS NOT NULL
      AND expiresAt < datetime('now')
  `);

  // Expire vouchers past their expiresAt (vouchers with no expiresAt never expire)
  await db.runAsync(`
    UPDATE vouchers SET status = 'expired'
    WHERE status = 'active' AND expiresAt IS NOT NULL AND expiresAt < datetime('now')
  `);

  // Reclaim freed pages so the file actually shrinks on disk
  await db.execAsync('VACUUM');

  // Pull latest pricing from Supabase in background — never blocks startup
  applyRemotePricing().catch(() => {});
  // Heartbeat with local IP so admin can find camera feed at http://[ip]:8081/cam
  import('../../modules/file-server').then(({ FileServer }) => {
    FileServer.getLocalIp().then((ip: string) => syncHeartbeat(ip)).catch(() => syncHeartbeat());
  }).catch(() => syncHeartbeat());
};

// ── Remote pricing sync ───────────────────────────────────────────────────────
/** Fetches pricing from Supabase and updates local SQLite. Never throws. */
async function applyRemotePricing(): Promise<void> {
  if (!db) return;
  const rows = await fetchRemotePricing();
  if (!rows || rows.length === 0) return;
  for (const row of rows) {
    await db.runAsync(
      'UPDATE pricing SET pricePerPage = ? WHERE paperSize = ? AND colorMode = ?',
      [row.pricePerPage, row.paperSize, row.colorMode],
    );
  }
}

// ── Settings ─────────────────────────────────────────────────────────────────
export const getSetting = async (key: string, fallback: string): Promise<string> => {
  if (!db) return fallback;
  const row = await db.getFirstAsync<{ value: string }>('SELECT value FROM settings WHERE key = ?', [key]);
  return row?.value ?? fallback;
};

export const setSetting = async (key: string, value: string): Promise<void> => {
  if (!db) return;
  await db.runAsync('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, value]);
};

// ── Templates ─────────────────────────────────────────────────────────────────
export const saveTemplate = async (
  name: string,
  uri: string,
  size: number,
  type: string,
  accountId?: string,
): Promise<number> => {
  if (!db) throw new Error('Database not initialized');

  // Ensure templates directory exists
  const dir = `${FileSystem.documentDirectory}templates/`;
  const dirInfo = await FileSystem.getInfoAsync(dir);
  if (!dirInfo.exists) {
    await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  }

  // Copy file to permanent storage
  const ext = name.includes('.') ? name.substring(name.lastIndexOf('.')) : '';
  const destName = `${Date.now()}_${Math.random().toString(36).substring(2, 8)}${ext}`;
  const destUri = `${dir}${destName}`;
  await FileSystem.copyAsync({ from: uri, to: destUri });

  const createdAt = new Date().toISOString();
  let expiresAt: string | null = null;
  let isPermanent = 0;

  if (accountId) {
    isPermanent = 1;
    expiresAt = null;
  } else {
    const hoursStr = await getSetting('template_expiry_hours', '2');
    const hours = parseFloat(hoursStr) || 2;
    const expires = new Date(Date.now() + hours * 3600 * 1000);
    expiresAt = expires.toISOString();
  }

  const result = await db.runAsync(
    `INSERT INTO templates (name, uri, size, type, createdAt, expiresAt, isPermanent, accountId)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [name, destUri, size, type, createdAt, expiresAt, isPermanent, accountId ?? null],
  );
  return result.lastInsertRowId;
};

export const getTemplates = async (accountId?: string): Promise<Template[]> => {
  if (!db) return [];
  const now = new Date().toISOString();
  // Guest sees: public subscriber templates + guest (no-account) templates not expired
  // Subscriber sees: their own private templates + public templates + guest templates not expired
  const rows = await db.getAllAsync<Template>(
    `SELECT * FROM templates
     WHERE (
       -- Public subscriber files (visible to everyone)
       (accountId IS NOT NULL AND isPublic = 1)
       -- Guest uploads (no account, not expired)
       OR (accountId IS NULL AND (isPermanent = 1 OR expiresAt IS NULL OR expiresAt > ?))
       -- Subscriber's own private files (only when logged in)
       OR (accountId = ? AND ? IS NOT NULL AND isPublic = 0)
     )
     ORDER BY createdAt DESC`,
    [now, accountId ?? null, accountId ?? null],
  );
  return rows;
};

export const toggleTemplateVisibility = async (id: number, isPublic: boolean): Promise<void> => {
  if (!db) return;
  await db.runAsync('UPDATE templates SET isPublic = ? WHERE id = ?', [isPublic ? 1 : 0, id]);
};

export const deleteTemplate = async (id: number): Promise<void> => {
  if (!db) return;
  const row = await db.getFirstAsync<{ uri: string }>('SELECT uri FROM templates WHERE id = ?', [id]);
  if (row?.uri) {
    try { await FileSystem.deleteAsync(row.uri, { idempotent: true }); } catch (_) {}
  }
  await db.runAsync('DELETE FROM templates WHERE id = ?', [id]);
};

export const makeTemplatePermanent = async (id: number, accountId: string): Promise<void> => {
  if (!db) return;
  await db.runAsync(
    'UPDATE templates SET isPermanent = 1, expiresAt = NULL, accountId = ? WHERE id = ?',
    [accountId, id],
  );
};

export const purgeExpiredTemplates = async (): Promise<void> => {
  if (!db) return;
  const now = new Date().toISOString();
  const expired = await db.getAllAsync<{ id: number; uri: string }>(
    `SELECT id, uri FROM templates WHERE isPermanent = 0 AND expiresAt IS NOT NULL AND expiresAt < ?`,
    [now],
  );
  for (const row of expired) {
    try { await FileSystem.deleteAsync(row.uri, { idempotent: true }); } catch (_) {}
    await db.runAsync('DELETE FROM templates WHERE id = ?', [row.id]);
  }
};

// ── Subscription plans ────────────────────────────────────────────────────────
export const SUBSCRIPTION_PLANS = [
  {
    key: 'standard',
    name: 'Standard',
    price: 299,
    bw: 30,
    color: 30,
    total: 60,
    tagline: 'Perfect for occasional printing',
    accent: '#1a2a6c',
  },
  {
    key: 'pro',
    name: 'EPrint Pro',
    price: 499,
    bw: 50,
    color: 50,
    total: 100,
    tagline: 'Great for regular users',
    accent: '#f0b429',
  },
  {
    key: 'enterprise',
    name: 'Enterprise',
    price: 1199,
    bw: 100,
    color: 150,
    total: 250,
    tagline: 'For heavy printing needs',
    accent: '#7c3aed',
  },
] as const;

export type PlanKey = typeof SUBSCRIPTION_PLANS[number]['key'];

// ── Subscriptions ─────────────────────────────────────────────────────────────
function randomAlphaNum(length: number): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
}

export const createSubscription = async (
  planKey: PlanKey = 'standard',
): Promise<{ accountId: string; password: string; plan: string }> => {
  if (!db) throw new Error('Database not initialized');
  const plan = SUBSCRIPTION_PLANS.find(p => p.key === planKey) ?? SUBSCRIPTION_PLANS[0];
  const accountId = `USR-${randomAlphaNum(6)}`;
  const password = randomAlphaNum(8);
  const createdAt = new Date().toISOString();
  await db.runAsync(
    `INSERT INTO subscriptions (accountId, password, createdAt, status, plan, remainingBw, remainingColor)
     VALUES (?, ?, ?, 'active', ?, ?, ?)`,
    [accountId, password, createdAt, plan.key, plan.bw, plan.color],
  );
  // Fire-and-forget
  syncSubscription({ accountId, plan: plan.key, status: 'active', remainingBw: plan.bw, remainingColor: plan.color, createdAt });
  return { accountId, password, plan: plan.name };
};

export const validateSubscription = async (accountId: string, password: string): Promise<boolean> => {
  if (!db) return false;
  const row = await db.getFirstAsync<{ id: number }>(
    `SELECT id FROM subscriptions WHERE accountId = ? AND password = ? AND status = 'active'`,
    [accountId, password],
  );
  return !!row;
};

export const getSubscriptionInfo = async (
  accountId: string,
): Promise<{ plan: string; remainingBw: number; remainingColor: number } | null> => {
  if (!db) return null;
  const row = await db.getFirstAsync<{ plan: string; remainingBw: number; remainingColor: number }>(
    `SELECT plan, remainingBw, remainingColor FROM subscriptions WHERE accountId = ? AND status = 'active'`,
    [accountId],
  );
  return row ?? null;
};

export const deductSubscriptionCopies = async (
  accountId: string,
  bwPages: number,
  colorPages: number,
): Promise<void> => {
  if (!db) return;
  await db.runAsync(
    `UPDATE subscriptions
     SET remainingBw    = MAX(0, remainingBw - ?),
         remainingColor = MAX(0, remainingColor - ?)
     WHERE accountId = ? AND status = 'active'`,
    [bwPages, colorPages, accountId],
  );
};

// ── Admin ─────────────────────────────────────────────────────────────────────
export const getAllTemplates = async (): Promise<Template[]> => {
  if (!db) return [];
  return await db.getAllAsync<Template>('SELECT * FROM templates ORDER BY createdAt DESC');
};

export const getAllSubscriptions = async (): Promise<Subscription[]> => {
  if (!db) return [];
  return await db.getAllAsync<Subscription>('SELECT * FROM subscriptions ORDER BY id DESC');
};

export const saveTransaction = async (tx: Transaction) => {
  if (!db) return;
  await db.runAsync(
    `INSERT INTO transactions (timestamp, fileCount, totalPages, colorPages, bwPages, paperSize, copies, totalAmount, paymentMethod, paymentStatus, files)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [tx.timestamp, tx.fileCount, tx.totalPages, tx.colorPages, tx.bwPages, tx.paperSize, tx.copies, tx.totalAmount, tx.paymentMethod, tx.paymentStatus, tx.files]
  );
  // Fire-and-forget — never blocks printing flow
  syncTransaction(tx);
};

export const getTransactions = async (): Promise<Transaction[]> => {
  if (!db) return [];
  return await db.getAllAsync<Transaction>('SELECT * FROM transactions ORDER BY id DESC LIMIT 100');
};

export const getPricing = async (paperSize: string, colorMode: 'bw' | 'color'): Promise<number> => {
  if (!db) return colorMode === 'color' ? 8 : 2;
  const row = await db.getFirstAsync<Pricing>('SELECT pricePerPage FROM pricing WHERE paperSize = ? AND colorMode = ?', [paperSize, colorMode]);
  return row?.pricePerPage ?? (colorMode === 'color' ? 8 : 2);
};

export const getAllPricing = async (): Promise<Pricing[]> => {
  if (!db) return [];
  return await db.getAllAsync<Pricing>('SELECT * FROM pricing');
};

export const updatePricing = async (paperSize: string, colorMode: string, price: number) => {
  if (!db) return;
  await db.runAsync('UPDATE pricing SET pricePerPage = ? WHERE paperSize = ? AND colorMode = ?', [price, paperSize, colorMode]);
};

/** expiresInDays: omit or 0 for a voucher that never expires. */
export const createVoucher = async (amount: number, expiresInDays?: number, source: string = 'admin'): Promise<Voucher> => {
  if (!db) throw new Error('Database not initialized');
  const code = `PRINT-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;
  const createdAt = new Date().toISOString();
  const expiresAt = expiresInDays && expiresInDays > 0
    ? new Date(Date.now() + expiresInDays * 24 * 3600 * 1000).toISOString()
    : null;
  await db.runAsync(
    'INSERT INTO vouchers (code, amount, status, createdAt, expiresAt, source) VALUES (?, ?, ?, ?, ?, ?)',
    [code, amount, 'active', createdAt, expiresAt, source],
  );
  // Fire-and-forget
  syncVoucher({ code, amount, status: 'active', createdAt });
  return { code, amount, status: 'active', createdAt, expiresAt: expiresAt ?? undefined, source };
};

/** Generates `count` vouchers in one call — used by Admin's bulk voucher generator. */
export const createVouchers = async (count: number, amount: number, expiresInDays?: number, source: string = 'admin'): Promise<Voucher[]> => {
  const vouchers: Voucher[] = [];
  for (let i = 0; i < count; i++) {
    vouchers.push(await createVoucher(amount, expiresInDays, source));
  }
  return vouchers;
};

export const validateVoucher = async (code: string): Promise<{ valid: boolean; voucher?: Voucher; message?: string }> => {
  if (!db) return { valid: false, message: 'Database error' };
  const voucher = await db.getFirstAsync<Voucher>('SELECT * FROM vouchers WHERE code = ?', [code.toUpperCase()]);
  if (!voucher) return { valid: false, message: 'Voucher not found' };
  if (voucher.status !== 'active') return { valid: false, message: 'Voucher already used' };
  return { valid: true, voucher };
};

export const redeemVoucher = async (code: string): Promise<boolean> => {
  if (!db) return false;
  await db.runAsync("UPDATE vouchers SET status = 'used' WHERE code = ?", [code.toUpperCase()]);
  return true;
};

export const getAllVouchers = async (): Promise<Voucher[]> => {
  if (!db) return [];
  return await db.getAllAsync<Voucher>('SELECT * FROM vouchers ORDER BY id DESC');
};

export const deleteVoucher = async (code: string) => {
  if (!db) return;
  await db.runAsync('DELETE FROM vouchers WHERE code = ?', [code.toUpperCase()]);
};

export const validateAdmin = async (username: string, password: string): Promise<boolean> => {
  if (!db) return false;
  const user = await db.getFirstAsync<{ id: number }>('SELECT id FROM admin_users WHERE username = ? AND password = ?', [username, password]);
  return !!user;
};

/** This app only has a single admin account — used to prefill the Change Password form. */
export const getAdminUsername = async (): Promise<string> => {
  if (!db) return '';
  const row = await db.getFirstAsync<{ username: string }>('SELECT username FROM admin_users LIMIT 1');
  return row?.username ?? '';
};

export const updateAdminPassword = async (
  username: string, currentPassword: string, newPassword: string
): Promise<{ ok: boolean; message?: string }> => {
  if (!db) return { ok: false, message: 'Database not initialized.' };
  const valid = await validateAdmin(username, currentPassword);
  if (!valid) return { ok: false, message: 'Current password is incorrect.' };
  if (!newPassword || newPassword.length < 4) return { ok: false, message: 'New password must be at least 4 characters.' };
  await db.runAsync('UPDATE admin_users SET password = ? WHERE username = ?', [newPassword, username]);
  return { ok: true };
};

export const getTotalRevenue = async (): Promise<number> => {
  if (!db) return 0;
  const row = await db.getFirstAsync<{ total: number }>('SELECT SUM(totalAmount) as total FROM transactions WHERE paymentStatus = "completed"');
  return row?.total ?? 0;
};

// ── Survey ─────────────────────────────────────────────────────────────────────
export const saveSurveyResponse = async (r: {
  speedRating: number;
  printQualityRating: number;
  easeOfUseRating: number;
  paymentMethod: string;
  reliability: string;
  recommend: string;
  comment: string;
  voucherCode?: string;
}): Promise<void> => {
  if (!db) return;
  await db.runAsync(
    `INSERT INTO survey_responses
       (speedRating, printQualityRating, easeOfUseRating, paymentMethod, reliability, recommend, comment, voucherCode, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [r.speedRating, r.printQualityRating, r.easeOfUseRating, r.paymentMethod, r.reliability, r.recommend, r.comment, r.voucherCode ?? null, new Date().toISOString()],
  );
};

export const getSurveyResponses = async (limit = 100): Promise<SurveyResponse[]> => {
  if (!db) return [];
  return await db.getAllAsync<SurveyResponse>('SELECT * FROM survey_responses ORDER BY id DESC LIMIT ?', [limit]);
};

export const getSurveyStats = async (): Promise<{
  total: number;
  avgSpeed: number;
  avgQuality: number;
  avgEase: number;
  wouldReturnPct: number;
  reliabilityBreakdown: { reliability: string; count: number }[];
}> => {
  if (!db) return { total: 0, avgSpeed: 0, avgQuality: 0, avgEase: 0, wouldReturnPct: 0, reliabilityBreakdown: [] };
  const row = await db.getFirstAsync<{ total: number; avgSpeed: number; avgQuality: number; avgEase: number; returnCount: number }>(
    `SELECT
       COUNT(*) as total,
       AVG(speedRating) as avgSpeed,
       AVG(printQualityRating) as avgQuality,
       AVG(easeOfUseRating) as avgEase,
       SUM(CASE WHEN recommend = 'yes' THEN 1 ELSE 0 END) as returnCount
     FROM survey_responses`
  );
  const breakdown = await db.getAllAsync<{ reliability: string; count: number }>(
    `SELECT reliability, COUNT(*) as count FROM survey_responses WHERE reliability != '' GROUP BY reliability ORDER BY count DESC`
  );
  const total = row?.total ?? 0;
  return {
    total,
    avgSpeed: row?.avgSpeed ?? 0,
    avgQuality: row?.avgQuality ?? 0,
    avgEase: row?.avgEase ?? 0,
    wouldReturnPct: total > 0 ? ((row?.returnCount ?? 0) / total) * 100 : 0,
    reliabilityBreakdown: breakdown,
  };
};

export const getRevenueByDayOfWeek = async (): Promise<{ dow: number; jobs: number; revenue: number }[]> => {
  if (!db) return [];
  return await db.getAllAsync<{ dow: number; jobs: number; revenue: number }>(
    `SELECT CAST(strftime('%w', timestamp) as INTEGER) as dow, COUNT(*) as jobs, SUM(totalAmount) as revenue
     FROM transactions
     WHERE paymentStatus = 'completed'
     GROUP BY dow
     ORDER BY dow`
  );
};

export const getTodayRevenue = async (): Promise<number> => {
  if (!db) return 0;
  const today = new Date().toISOString().split('T')[0];
  const row = await db.getFirstAsync<{ total: number }>(`SELECT SUM(totalAmount) as total FROM transactions WHERE paymentStatus = "completed" AND timestamp LIKE '${today}%'`);
  return row?.total ?? 0;
};

// ── Sales report (Today / Week / Month / Year + Monday–Sunday breakdown) ──
export interface SalesPeriodStats {
  jobs: number;
  revenue: number;
  copies: number;
}

export interface SalesDayStats {
  dow: number;
  dayName: string;
  jobs: number;
  revenue: number;
}

export interface SalesReport {
  today: SalesPeriodStats;
  week: SalesPeriodStats;
  month: SalesPeriodStats;
  year: SalesPeriodStats;
  /** Monday-first (Mon..Sun), zero-filled for days with no jobs */
  dailyBreakdown: SalesDayStats[];
  busiestDay: SalesDayStats | null;
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const salesPeriodStats = async (fromIso: string): Promise<SalesPeriodStats> => {
  if (!db) return { jobs: 0, revenue: 0, copies: 0 };
  const row = await db.getFirstAsync<{ jobs: number; revenue: number; copies: number }>(
    `SELECT COUNT(*) as jobs, SUM(totalAmount) as revenue, SUM(copies) as copies
     FROM transactions WHERE paymentStatus = 'completed' AND timestamp >= ?`,
    [fromIso]
  );
  return { jobs: row?.jobs ?? 0, revenue: row?.revenue ?? 0, copies: row?.copies ?? 0 };
};

export const getSalesReport = async (): Promise<SalesReport> => {
  const now = new Date();
  const startOfToday = new Date(now); startOfToday.setUTCHours(0, 0, 0, 0);
  const startOfWeek  = new Date(startOfToday); startOfWeek.setUTCDate(startOfWeek.getUTCDate() - 6);
  const startOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const startOfYear  = new Date(Date.UTC(now.getUTCFullYear(), 0, 1));

  const [today, week, month, year, dowRows] = await Promise.all([
    salesPeriodStats(startOfToday.toISOString()),
    salesPeriodStats(startOfWeek.toISOString()),
    salesPeriodStats(startOfMonth.toISOString()),
    salesPeriodStats(startOfYear.toISOString()),
    getRevenueByDayOfWeek(),
  ]);

  const dowMap = new Map(dowRows.map(r => [r.dow, r]));
  const sundayFirst: SalesDayStats[] = Array.from({ length: 7 }, (_, dow) => {
    const r = dowMap.get(dow);
    return { dow, dayName: DAY_NAMES[dow], jobs: r?.jobs ?? 0, revenue: r?.revenue ?? 0 };
  });
  const dailyBreakdown = [...sundayFirst.slice(1), sundayFirst[0]]; // Monday..Sunday
  const busiestDay = dailyBreakdown.reduce<SalesDayStats | null>(
    (best, d) => (!best || d.jobs > best.jobs) ? d : best, null
  );

  return {
    today, week, month, year, dailyBreakdown,
    busiestDay: busiestDay && busiestDay.jobs > 0 ? busiestDay : null,
  };
};

// ── Backup & Reset ────────────────────────────────────────────────────────────
export interface BackupCounts {
  transactions: number;
  vouchers: number;
  templates: number;
  subscriptions: number;
  surveyResponses: number;
}

export interface BackupInfo {
  fileName: string;
  createdAt: string;
  counts: BackupCounts;
}

const DB_FILE_NAME = 'eprint.db';
const backupsDir = () => `${FileSystem.documentDirectory}SQLite/backups/`;

const ensureBackupsDir = async (): Promise<string> => {
  const dir = backupsDir();
  const info = await FileSystem.getInfoAsync(dir);
  if (!info.exists) await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  return dir;
};

const getTableCounts = async (): Promise<BackupCounts> => {
  if (!db) return { transactions: 0, vouchers: 0, templates: 0, subscriptions: 0, surveyResponses: 0 };
  const count = async (table: string) =>
    (await db!.getFirstAsync<{ c: number }>(`SELECT COUNT(*) as c FROM ${table}`))?.c ?? 0;
  const [transactions, vouchers, templates, subscriptions, surveyResponses] = await Promise.all([
    count('transactions'), count('vouchers'), count('templates'), count('subscriptions'), count('survey_responses'),
  ]);
  return { transactions, vouchers, templates, subscriptions, surveyResponses };
};

/** Copies the live SQLite file to a timestamped file under SQLite/backups/. */
export const createBackup = async (): Promise<BackupInfo> => {
  if (!db) throw new Error('Database not initialized');
  // Flush WAL so the copied file reflects everything written so far.
  try { await db.execAsync('PRAGMA wal_checkpoint(TRUNCATE)'); } catch (_) {}

  const dir = await ensureBackupsDir();
  const createdAt = new Date().toISOString();
  const fileName = `eprint_backup_${createdAt.replace(/[:.]/g, '-')}.db`;
  const srcPath = `${FileSystem.documentDirectory}SQLite/${DB_FILE_NAME}`;
  await FileSystem.copyAsync({ from: srcPath, to: `${dir}${fileName}` });

  const counts = await getTableCounts();
  return { fileName, createdAt, counts };
};

export const getBackups = async (): Promise<{ fileName: string; size: number; modifiedAt: number }[]> => {
  const dir = await ensureBackupsDir();
  const names = await FileSystem.readDirectoryAsync(dir);
  const infos = await Promise.all(names.map(async name => {
    const info = await FileSystem.getInfoAsync(`${dir}${name}`);
    return {
      fileName: name,
      size: info.exists && !info.isDirectory ? (info as any).size ?? 0 : 0,
      modifiedAt: info.exists ? ((info as any).modificationTime ?? 0) * 1000 : 0,
    };
  }));
  return infos.sort((a, b) => b.modifiedAt - a.modifiedAt);
};

/** Backs up everything first, then wipes transactional/customer data. Pricing, settings, and the admin login are untouched. */
export const resetAllData = async (): Promise<{ backup: BackupInfo }> => {
  if (!db) throw new Error('Database not initialized');
  const backup = await createBackup();
  await db.execAsync(`
    DELETE FROM transactions;
    DELETE FROM vouchers;
    DELETE FROM templates;
    DELETE FROM subscriptions;
    DELETE FROM survey_responses;
  `);
  await db.execAsync('VACUUM');
  return { backup };
};

/**
 * Restores the live database from a previously created backup file.
 *
 * Deliberately does NOT reopen the connection afterward — the comment on
 * `db` above documents that reopening the same SQLite file in-place (during
 * Fast Refresh) has corrupted this database before. A restore replaces the
 * file out from under a connection that's still holding it open in-process,
 * which carries the same risk; closing it and leaving `db`/`__eprintDb` null
 * forces the next `initDatabase()` call (i.e. the next full app launch) to
 * open the restored file fresh instead of trying to hot-swap it live.
 * Callers must have the customer close and reopen the app after this
 * resolves.
 *
 * Takes a fresh backup of the current (about-to-be-overwritten) state first,
 * so restoring is itself always undoable.
 */
export const restoreBackup = async (fileName: string): Promise<void> => {
  if (!db) throw new Error('Database not initialized');

  const dir = backupsDir();
  const srcPath = `${dir}${fileName}`;
  const srcInfo = await FileSystem.getInfoAsync(srcPath);
  if (!srcInfo.exists) throw new Error('Backup file not found.');

  await createBackup();

  try { await db.execAsync('PRAGMA wal_checkpoint(TRUNCATE)'); } catch (_) {}
  await db.closeAsync();
  db = null;
  globalThis.__eprintDb = undefined;
  globalThis.__eprintDbInitPromise = undefined;

  const destPath = `${FileSystem.documentDirectory}SQLite/${DB_FILE_NAME}`;
  await FileSystem.deleteAsync(destPath, { idempotent: true });
  await FileSystem.deleteAsync(`${destPath}-wal`, { idempotent: true });
  await FileSystem.deleteAsync(`${destPath}-shm`, { idempotent: true });
  await FileSystem.copyAsync({ from: srcPath, to: destPath });
};
