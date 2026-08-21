/*
 * Reads the tablet's own battery status. Used by both the in-app Admin
 * Dashboard (src/screens/admin/AdminDashboardScreen.tsx) and the remote web
 * admin (src/services/adminServer.ts) — the latter runs entirely on the
 * tablet too (adminServer just serves the HTML to a phone's browser), so
 * this always reports the kiosk's battery, never the viewing phone's.
 */

import * as Battery from 'expo-battery';

export interface BatteryStatus {
  percent: number;   // 0-100, rounded. -1 if unavailable (e.g. desk-mounted tablet with no battery API).
  charging: boolean;
}

export const getBatteryStatus = async (): Promise<BatteryStatus> => {
  const [level, state] = await Promise.all([
    Battery.getBatteryLevelAsync(),
    Battery.getBatteryStateAsync(),
  ]);
  return {
    percent: level < 0 ? -1 : Math.round(level * 100),
    charging: state === Battery.BatteryState.CHARGING || state === Battery.BatteryState.FULL,
  };
};
