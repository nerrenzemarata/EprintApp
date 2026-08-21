/*
 * Lets staff text the kiosk's own SIM short commands and get an SMS reply
 * back — no need to be on the same WiFi as the remote admin panel.
 *   SALES        -> Total/Today/Week/Month/Year revenue summary
 *   INK LEVEL    -> current printer ink levels
 *   REMOTE LINK  -> the remote admin address (same WiFi only), space-
 *                   obfuscated so carrier/SMS app link filters don't
 *                   silently swallow the message
 *   TAILSCALE    -> the remote admin address over Tailscale VPN — works from
 *                   anywhere with internet, not just the same WiFi
 *
 * Reply formatting deliberately matches what the old tablet used to send —
 * recovered from the user's own SMS history — so staff see the same style
 * they're already used to.
 *
 * Only replies to the configured notify number (src/services/smsAlerts.ts) —
 * a stranger who knows the kiosk's SIM number shouldn't be able to fish for
 * revenue figures or the admin panel address.
 */

import { FileServer } from '../../modules/file-server';
import { UsbPrinter } from '../../modules/usb-printer';
import { getPrinterConfig } from './printerConfig';
import { getNotifyNumber, getMachineName } from './smsAlerts';
import { generateSalesTextSummary } from './salesReport';
import { ADMIN_PORT } from './adminServer';

const normalizePhone = (s: string): string => (s || '').replace(/\D/g, '').slice(-10);

const isAuthorizedSender = async (from: string): Promise<boolean> => {
  const notify = await getNotifyNumber();
  const a = normalizePhone(from);
  const b = normalizePhone(notify);
  return a.length > 0 && a === b;
};

const header = (title: string, machineName: string) => `EPrint ${title} [${machineName}]`;

// Breaks up the structural characters ("." and ":") that make an address
// pattern-match as a link/IP, without mangling every digit — matches what
// the old tablet actually sent.
const spaceOutAddress = (s: string): string => s.replace(/[.:]/g, c => ` ${c} `).replace(/\s+/g, ' ').trim();

const KNOWN_COLORS = ['photo black', 'light cyan', 'light magenta', 'black', 'cyan', 'magenta', 'yellow'];
const prettyColorName = (name: string, color: string): string => {
  const hay = `${color} ${name}`.toLowerCase();
  const hit = KNOWN_COLORS.find(c => hay.includes(c));
  if (hit) return hit.replace(/\b\w/g, c => c.toUpperCase());
  return name.trim() || 'Ink';
};

const handleSales = async (machineName: string): Promise<string> => {
  try {
    return `${header('Sales Report', machineName)}\n${await generateSalesTextSummary()}`;
  } catch (e: any) {
    return `Could not build sales report: ${e?.message ?? 'unknown error'}`;
  }
};

const handleInkLevel = async (machineName: string): Promise<string> => {
  try {
    const printerConfig = await getPrinterConfig();
    if (!printerConfig) return 'No printer configured.';
    const result = await UsbPrinter.getInkLevels(printerConfig.host, printerConfig.port);
    if (!result.supported || result.markers.length === 0) {
      return `Printer doesn't report ink levels.${result.reason ? `\n${result.reason}` : ''}`;
    }
    const lines = result.markers.map(m => `${prettyColorName(m.name, m.color)}: ${m.level}%`);
    return `${header('Ink Levels', machineName)}\n${lines.join('\n')}`;
  } catch (e: any) {
    return `Could not read ink levels: ${e?.message ?? 'unknown error'}`;
  }
};

const handleRemoteLink = async (machineName: string): Promise<string> => {
  try {
    const ip = await FileServer.getLocalIp();
    if (!ip || ip === '0.0.0.0') return 'Kiosk is not on WiFi right now.';
    const address = spaceOutAddress(`${ip}:${ADMIN_PORT}`);
    return `${header('Remote Admin', machineName)}\n${address}\nRemove the spaces and type it into your phone's browser (same WiFi as the kiosk).`;
  } catch (e: any) {
    return `Could not get remote link: ${e?.message ?? 'unknown error'}`;
  }
};

const handleTailscaleLink = async (machineName: string): Promise<string> => {
  try {
    const ip = await FileServer.getTailscaleIp();
    if (!ip || ip === '0.0.0.0') return 'Tailscale is not connected on the kiosk right now.';
    const address = spaceOutAddress(`${ip}:${ADMIN_PORT}`);
    return `${header('Tailscale Remote Admin', machineName)}\n${address}\nRemove the spaces and type it into your phone's browser (works from anywhere with internet, Tailscale must be running on your phone too).`;
  } catch (e: any) {
    return `Could not get Tailscale link: ${e?.message ?? 'unknown error'}`;
  }
};

let started = false;

/** Call once at app boot. Safe to call more than once — no-ops after the first. */
export const startSmsCommandListener = () => {
  if (started) return;
  started = true;

  FileServer.startSmsListener()
    .then(() => console.log('[smsCommands] listener started'))
    .catch(e => console.log('[smsCommands] failed to start listener:', e?.message ?? e));

  FileServer.onSmsCommand(async (e) => {
    const body = (e.body || '').replace(/\s+/g, ' ').trim().toUpperCase();
    console.log('[smsCommands] incoming from', e.from, 'body:', JSON.stringify(e.body));
    if (!body) return;

    const machineName = await getMachineName();
    let reply: string | null = null;
    if (body === 'SALES') reply = await handleSales(machineName);
    else if (body === 'INK LEVEL' || body === 'INKLEVEL') reply = await handleInkLevel(machineName);
    else if (body === 'REMOTE LINK' || body === 'REMOTELINK') reply = await handleRemoteLink(machineName);
    else if (body === 'TAILSCALE' || body === 'TAILSCALE LINK' || body === 'TAILSCALELINK') reply = await handleTailscaleLink(machineName);
    if (!reply) { console.log('[smsCommands] not a recognized command:', JSON.stringify(body)); return; }

    const authorized = await isAuthorizedSender(e.from);
    const notify = await getNotifyNumber();
    console.log('[smsCommands] authorized?', authorized, '— from:', normalizePhone(e.from), 'notify:', normalizePhone(notify));
    if (!authorized) return; // known command, unauthorized sender — ignore silently

    try {
      await FileServer.sendSms(e.from, reply);
      console.log('[smsCommands] reply sent to', e.from);
    } catch (err: any) {
      console.log('[smsCommands] sendSms failed:', err?.message ?? err);
    }
  });
};
