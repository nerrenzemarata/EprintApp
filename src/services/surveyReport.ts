import * as Print from 'expo-print';
import * as FileSystem from 'expo-file-system/legacy';
import { UsbPrinter } from '../../modules/usb-printer';
import { getPrinterConfig } from './printerConfig';
import { getRevenueByDayOfWeek, getSurveyStats, getSurveyResponses } from '../database';
import { formatDate, formatDateTime } from '../utils/formatDate';

const DOW_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export const generateSurveyReportHtml = async (): Promise<string> => {
  const [byDow, stats, responses] = await Promise.all([
    getRevenueByDayOfWeek(), getSurveyStats(), getSurveyResponses(200),
  ]);

  const dailyRows = byDow.map(r =>
    `<tr><td>${DOW_NAMES[r.dow]}</td><td class="num">${r.jobs}</td><td class="num">₱${r.revenue.toFixed(2)}</td></tr>`
  ).join('');

  const avgOverall = (stats.avgSpeed + stats.avgQuality + stats.avgEase) / 3;

  const reliabilityRows = stats.reliabilityBreakdown.map(r =>
    `<tr><td>${r.reliability}</td><td class="num">${r.count}</td></tr>`
  ).join('');

  const responseRows = responses.map(r => `<tr>
    <td>${formatDate(r.createdAt)}</td>
    <td>${r.speedRating}</td>
    <td>${r.printQualityRating}</td>
    <td>${r.easeOfUseRating}</td>
    <td>${r.paymentMethod}</td>
    <td>${r.reliability}</td>
    <td>${r.recommend}</td>
    <td>${(r.comment || '').replace(/</g, '&lt;')}</td>
    <td>${r.voucherCode ?? ''}</td>
  </tr>`).join('');

  return `<!DOCTYPE html>
  <html><head><meta charset="utf-8"><style>
    body{font-family:-apple-system,sans-serif;color:#1a2a6c;padding:20px}
    h1{font-size:20px;margin-bottom:4px}
    h2{font-size:15px;margin-top:20px;margin-bottom:6px;border-bottom:2px solid #1a2a6c;padding-bottom:4px}
    table{width:100%;border-collapse:collapse;font-size:11px;margin-bottom:10px}
    th,td{border:1px solid #ccc;padding:4px 6px;text-align:left}
    td.num,th.num{text-align:right}
    .statsRow{display:flex;gap:10px;margin:10px 0}
    .stat{flex:1;border:1px solid #ccc;border-radius:6px;padding:8px;text-align:center}
    .statLabel{font-size:10px;color:#6b7a99;text-transform:uppercase}
    .statVal{font-size:18px;font-weight:800}
  </style></head><body>
    <h1>EPrint Kiosk Report</h1>
    <div>${formatDateTime(new Date().toISOString())}</div>

    <h2>Daily report (All-Time by Day of Week)</h2>
    <table><tr><th>Day</th><th class="num">Jobs</th><th class="num">Revenue</th></tr>${dailyRows || '<tr><td colspan="3">No completed transactions yet</td></tr>'}</table>

    <h2>Survey Summary</h2>
    <div class="statsRow">
      <div class="stat"><div class="statLabel">Avg Speed</div><div class="statVal">${stats.avgSpeed.toFixed(1)}</div></div>
      <div class="stat"><div class="statLabel">Avg Quality</div><div class="statVal">${stats.avgQuality.toFixed(1)}</div></div>
      <div class="stat"><div class="statLabel">Avg Ease of Use</div><div class="statVal">${stats.avgEase.toFixed(1)}</div></div>
      <div class="stat"><div class="statLabel">Avg Overall</div><div class="statVal">${avgOverall.toFixed(1)}</div></div>
      <div class="stat"><div class="statLabel">Would Return</div><div class="statVal">${stats.wouldReturnPct.toFixed(0)}%</div></div>
    </div>

    <h2>Machine Reliability Breakdown</h2>
    <table><tr><th>Reliability</th><th class="num">Count</th></tr>${reliabilityRows || '<tr><td colspan="2">No data yet</td></tr>'}</table>

    <h2>All Responses</h2>
    <table><tr><th>Date</th><th>Speed</th><th>Quality</th><th>Ease</th><th>Payment</th><th>Reliability</th><th>Recommend</th><th>Comment</th><th>Voucher</th></tr>
    ${responseRows || '<tr><td colspan="9">No responses yet</td></tr>'}</table>
  </body></html>`;
};

/** Renders the report to PDF and sends it straight to the configured kiosk printer. */
export const printSurveyReport = async (): Promise<void> => {
  const printerConfig = await getPrinterConfig();
  if (!printerConfig) throw new Error('No printer configured. Set one up in Admin → Printer.');
  const html = await generateSurveyReportHtml();
  const { uri } = await Print.printToFileAsync({ html });
  try {
    await UsbPrinter.printDirect(printerConfig.host, uri, 'application/pdf', [], 1, printerConfig.port, false);
  } finally {
    FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
  }
};
