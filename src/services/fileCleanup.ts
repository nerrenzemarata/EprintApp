/*
 * Cleans up files that QR upload / Bluetooth transfer / USB drop leave in the
 * app cache directory. PrintingScreen already deletes a file the instant it's
 * successfully printed — this covers the gap: files a customer uploaded but
 * never printed (backed out, walked away, app was closed mid-flow).
 *
 * Age-gated rather than tied to any specific screen event, so it can never
 * delete a file that's part of an in-progress transaction — templates are
 * unaffected since they're saved under documentDirectory/templates/, not here.
 */

import * as FileSystem from 'expo-file-system/legacy';

const MAX_AGE_MS = 15 * 60 * 1000; // 15 minutes

export const sweepAbandonedUploads = async (): Promise<void> => {
  const dir = FileSystem.cacheDirectory;
  if (!dir) return;
  try {
    const names = await FileSystem.readDirectoryAsync(dir);
    const now = Date.now();
    await Promise.all(names.map(async (name) => {
      const uri = dir + name;
      try {
        const info = await FileSystem.getInfoAsync(uri);
        if (!info.exists || info.isDirectory) return;
        const modifiedMs = (info.modificationTime ?? 0) * 1000;
        if (now - modifiedMs > MAX_AGE_MS) {
          await FileSystem.deleteAsync(uri, { idempotent: true });
        }
      } catch (_) {}
    }));
  } catch (_) {}
};
