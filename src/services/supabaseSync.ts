/**
 * Supabase sync service.
 *
 * ALL calls here are fire-and-forget and silently swallow errors.
 * The Android app NEVER waits on these — it works 100% offline.
 * If EXPO_PUBLIC_SUPABASE_URL is not set, every function is a no-op.
 */

const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';
const TABLET_ID = process.env.EXPO_PUBLIC_TABLET_ID ?? 'tablet-1';

const configured = () => !!SUPABASE_URL && !!SUPABASE_ANON_KEY;

const baseHeaders = {
  'Content-Type': 'application/json',
  apikey: SUPABASE_ANON_KEY,
  Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
  Prefer: 'return=minimal',
};

async function post(table: string, body: object, prefer = 'return=minimal'): Promise<void> {
  await fetch(`${SUPABASE_URL}/rest/v1/${table}`, {
    method: 'POST',
    headers: { ...baseHeaders, Prefer: prefer },
    body: JSON.stringify(body),
  });
}

// ── Public API ────────────────────────────────────────────────────────────────

/** Push a completed transaction. Fire-and-forget. */
export function syncTransaction(tx: {
  timestamp: string;
  fileCount: number;
  totalPages: number;
  colorPages: number;
  bwPages: number;
  paperSize: string;
  copies: number;
  totalAmount: number;
  paymentMethod: string;
  paymentStatus: string;
  files: string;
}): void {
  if (!configured()) return;
  post('transactions', { ...tx, tablet_id: TABLET_ID }).catch(() => {});
}

/** Push subscription upsert. Fire-and-forget. */
export function syncSubscription(sub: {
  accountId: string;
  plan: string;
  status: string;
  remainingBw: number;
  remainingColor: number;
  createdAt: string;
}): void {
  if (!configured()) return;
  post('subscriptions', { ...sub, tablet_id: TABLET_ID }, 'resolution=merge-duplicates,return=minimal').catch(() => {});
}

/** Push voucher upsert. Fire-and-forget. */
export function syncVoucher(v: {
  code: string;
  amount: number;
  status: string;
  createdAt: string;
}): void {
  if (!configured()) return;
  post('vouchers', { ...v, tablet_id: TABLET_ID }, 'resolution=merge-duplicates,return=minimal').catch(() => {});
}

/** Send heartbeat with local IP so admin can find the camera feed. Fire-and-forget. */
export function syncHeartbeat(localIp?: string): void {
  if (!configured()) return;
  post('devices', {
    id: TABLET_ID,
    lastSeen: new Date().toISOString(),
    ...(localIp ? { local_ip: localIp } : {}),
  }, 'resolution=merge-duplicates,return=minimal').catch(() => {});
}

/**
 * Fetch latest pricing from Supabase.
 * Returns null if offline or not configured — caller falls back to local SQLite.
 */
export async function fetchRemotePricing(): Promise<
  Array<{ paperSize: string; colorMode: string; pricePerPage: number }> | null
> {
  if (!configured()) return null;
  try {
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/pricing?select=paperSize,colorMode,pricePerPage`,
      {
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        },
        signal: AbortSignal.timeout(5000), // 5s max — never hangs the app
      },
    );
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}
