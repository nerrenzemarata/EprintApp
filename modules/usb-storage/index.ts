import * as FileSystem from 'expo-file-system';

// Try to load native module — fails gracefully if not yet compiled
let UsbStorageNative: any = null;
let NativeEmitter: any    = null;

try {
  const core = require('expo-modules-core');
  UsbStorageNative = core.requireNativeModule('UsbStorage');
  NativeEmitter    = new core.EventEmitter(UsbStorageNative);
} catch (_) {}

export interface UsbFile {
  name: string;
  path: string;
  size: number;
  mimeType: string;
}

// PDF only from USB drives, by design — see the native UsbStorageModule for why.
const PRINTABLE_EXT: Record<string, string> = {
  pdf: 'application/pdf',
};

function extOf(name: string) {
  return name.split('.').pop()?.toLowerCase() ?? '';
}

/** Pure-JS fallback: scan /storage/ for removable volumes and list printable files. */
async function jsGetFiles(): Promise<UsbFile[]> {
  const results: UsbFile[] = [];
  const roots = ['/storage', '/mnt/media_rw'];

  for (const root of roots) {
    try {
      const dirs = await FileSystem.readDirectoryAsync(`file://${root}/`);
      for (const dir of dirs) {
        if (dir === 'emulated' || dir === 'self') continue;
        const volumePath = `${root}/${dir}`;
        await scanDir(volumePath, results, 0);
        if (results.length > 0) return results; // found files, stop
      }
    } catch (_) {}
  }
  return results;
}

async function scanDir(dirPath: string, out: UsbFile[], depth: number) {
  if (depth > 3) return;
  try {
    const entries = await FileSystem.readDirectoryAsync(`file://${dirPath}/`);
    for (const entry of entries) {
      if (entry.startsWith('.')) continue;
      const fullPath = `${dirPath}/${entry}`;
      const ext = extOf(entry);
      if (PRINTABLE_EXT[ext]) {
        const info = await FileSystem.getInfoAsync(`file://${fullPath}`).catch(() => null);
        out.push({
          name:     entry,
          path:     fullPath,
          size:     (info as any)?.size ?? 0,
          mimeType: PRINTABLE_EXT[ext],
        });
      } else {
        // Try as directory
        try {
          await FileSystem.readDirectoryAsync(`file://${fullPath}/`);
          await scanDir(fullPath, out, depth + 1);
        } catch (_) {}
      }
    }
  } catch (_) {}
}

async function jsCopyToCache(path: string): Promise<string> {
  const fileName = path.split('/').pop() ?? 'file';
  const dest = `${FileSystem.cacheDirectory}usb_${Date.now()}_${fileName}`;
  await FileSystem.copyAsync({ from: `file://${path}`, to: dest });
  return dest;
}

export const UsbStorage = {
  async getFiles(): Promise<UsbFile[]> {
    if (UsbStorageNative) return UsbStorageNative.getFiles();
    return jsGetFiles();
  },

  async copyToCache(path: string): Promise<string> {
    if (UsbStorageNative) return UsbStorageNative.copyToCache(path);
    return jsCopyToCache(path);
  },

  async isUsbMounted(): Promise<boolean> {
    if (UsbStorageNative) return UsbStorageNative.isUsbMounted();
    // JS fallback: check if any removable volume is readable
    const files = await jsGetFiles();
    return files.length > 0;
  },

  addUsbMountedListener(listener: (data: { files: UsbFile[] }) => void) {
    if (NativeEmitter) return NativeEmitter.addListener('onUsbMounted', listener);
    return { remove: () => {} };
  },

  addUsbUnmountedListener(listener: () => void) {
    if (NativeEmitter) return NativeEmitter.addListener('onUsbUnmounted', listener);
    return { remove: () => {} };
  },
};
