import * as Print from 'expo-print';
import * as FileSystem from 'expo-file-system/legacy';
import { UsbPrinter } from '../../modules/usb-printer';
import { getPrinterConfig } from './printerConfig';
import { getSalesReport, getTotalRevenue, SalesReport } from '../database';
import { formatDateTime } from '../utils/formatDate';

const periodRow = (label: string, s: SalesReport['today']) =>
  `<tr><td>${label}</td><td class="num">${s.jobs}</td><td class="num">${s.copies}</td><td class="num">₱${s.revenue.toFixed(2)}</td></tr>`;

export const generateSalesReportHtml = async (): Promise<string> => {
  const [report, totalRevenue] = await Promise.all([getSalesReport(), getTotalRevenue()]);

  const periodRows = [
    periodRow('Today', report.today),
    periodRow('This Week', report.week),
    periodRow('This Month', report.month),
    periodRow('This Year', report.year),
  ].join('');

  const dailyRows = report.dailyBreakdown.map(d =>
    `<tr class="${report.busiestDay && d.dow === report.busiestDay.dow ? 'busiest' : ''}">
      <td>${d.dayName}${report.busiestDay && d.dow === report.busiestDay.dow ? ' 🏆' : ''}</td>
      <td class="num">${d.jobs}</td>
      <td class="num">₱${d.revenue.toFixed(2)}</td>
    </tr>`
  ).join('');

  return `<!DOCTYPE html>
  <html><head><meta charset="utf-8"><style>
    body{font-family:-apple-system,sans-serif;color:#1a2a6c;padding:20px}
    h1{font-size:20px;margin-bottom:4px}
    h2{font-size:15px;margin-top:20px;margin-bottom:6px;border-bottom:2px solid #1a2a6c;padding-bottom:4px}
    table{width:100%;border-collapse:collapse;font-size:11px;margin-bottom:10px}
    th,td{border:1px solid #ccc;padding:4px 6px;text-align:left}
    td.num,th.num{text-align:right}
    tr.busiest{background:#fff6d9;font-weight:700}
    .totalBox{margin-top:6px;border:2px solid #1a2a6c;border-radius:6px;padding:10px;text-align:center}
    .totalLabel{font-size:11px;color:#6b7a99;text-transform:uppercase;letter-spacing:1px}
    .totalVal{font-size:24px;font-weight:800}
  </style></head><body>
    <h1>EPrint Kiosk — Sales Report</h1>
    <div>${formatDateTime(new Date().toISOString())}</div>

    <h2>Sales</h2>
    <table><tr><th>Period</th><th class="num">Jobs</th><th class="num">Copies</th><th class="num">Revenue</th></tr>${periodRows}</table>
    <div class="totalBox">
      <div class="totalLabel">Total Revenue (All Time)</div>
      <div class="totalVal">₱${totalRevenue.toFixed(2)}</div>
    </div>

    <h2>Daily Report (Monday – Sunday, all-time)</h2>
    <table><tr><th>Day</th><th class="num">Jobs</th><th class="num">Revenue</th></tr>
    ${dailyRows}</table>
    <div>${report.busiestDay ? `Busiest day: <b>${report.busiestDay.dayName}</b> (${report.busiestDay.jobs} jobs)` : 'Not enough data yet to determine the busiest day.'}</div>
  </body></html>`;
};

/** Renders the report to PDF and sends it straight to the configured kiosk printer. */
export const printSalesReport = async (): Promise<void> => {
  const printerConfig = await getPrinterConfig();
  if (!printerConfig) throw new Error('No printer configured. Set one up in Admin → Printer.');
  const html = await generateSalesReportHtml();
  const { uri } = await Print.printToFileAsync({ html });
  try {
    await UsbPrinter.printDirect(printerConfig.host, uri, 'application/pdf', [], 1, printerConfig.port, false);
  } finally {
    FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
  }
};

/** Plain-text summary for the SMS "SALES" command reply — matches the old tablet's format. */
export const generateSalesTextSummary = async (): Promise<string> => {
  const [report, totalRevenue] = await Promise.all([getSalesReport(), getTotalRevenue()]);
  return [
    `Total: PHP ${totalRevenue.toFixed(2)}`,
    `Today: PHP ${report.today.revenue.toFixed(2)} (${report.today.jobs} jobs)`,
    `This Week: PHP ${report.week.revenue.toFixed(2)} (${report.week.jobs} jobs)`,
    `This Month: PHP ${report.month.revenue.toFixed(2)} (${report.month.jobs} jobs)`,
    `This Year: PHP ${report.year.revenue.toFixed(2)} (${report.year.jobs} jobs)`,
  ].join('\n');
};
