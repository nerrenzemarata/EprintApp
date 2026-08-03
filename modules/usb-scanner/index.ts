import { requireNativeModule } from 'expo-modules-core';

const UsbScannerNative = requireNativeModule('UsbScanner');

export interface ScannerInfo {
  found: boolean;
  name: string;
  vendorId?: number;
  productId?: number;
  message?: string;
}

export interface ScanOptions {
  colorMode?: 'color' | 'grayscale';
  resolution?: 150 | 300;
  paperWidth?: number;
  paperHeight?: number;
}

export interface ScanResult {
  uri: string;
  width: number;
  height: number;
  pages: number;
}

export const UsbScanner = {
  findScanner(): Promise<ScannerInfo> {
    return UsbScannerNative.findScanner();
  },

  requestPermission(): Promise<boolean> {
    return UsbScannerNative.requestPermission();
  },

  scan(options: ScanOptions = {}): Promise<ScanResult> {
    return UsbScannerNative.scan(
      options.colorMode   ?? 'color',
      options.resolution  ?? 150,
      options.paperWidth  ?? 210,
      options.paperHeight ?? 297,
    );
  },

  // eSCL scan over HTTPS — bypasses self-signed cert using native OkHttp
  scanViaNetwork(host: string, colorMode: 'color' | 'grayscale'): Promise<string> {
    return UsbScannerNative.scanViaNetwork(host, colorMode);
  },
};
