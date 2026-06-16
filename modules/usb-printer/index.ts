import { requireNativeModule } from 'expo-modules-core';

const UsbPrinterNative = requireNativeModule('UsbPrinter');

export interface UsbPrinterInfo {
  found: boolean;
  name: string;
  vendorId?: number;
  productId?: number;
  message?: string;
}

export interface PrintOptions {
  copies?: number;
  dpi?: number;
  paperWidth?: number;
  paperHeight?: number;
}

export const UsbPrinter = {
  findPrinter(): Promise<UsbPrinterInfo> {
    return UsbPrinterNative.findPrinter();
  },

  listAllDevices(): Promise<Array<{ name: string; vendorId: number; productId: number; deviceClass: number; interfaces: Array<{ class: number; subclass: number }> }>> {
    return UsbPrinterNative.listAllDevices();
  },

  requestPermission(): Promise<boolean> {
    return UsbPrinterNative.requestPermission();
  },

  printFile(uri: string, mimeType: string, options: PrintOptions = {}): Promise<void> {
    return UsbPrinterNative.printFile(
      uri,
      mimeType,
      options.copies     ?? 1,
      options.dpi        ?? 180,
      options.paperWidth  ?? 210,
      options.paperHeight ?? 297,
    );
  },

  printViaNetwork(
    host: string,
    uri: string,
    mimeType: string,
    options: {
      copies?: number;
      pageIndices?: number[];
      color?: boolean;
      orientation?: 'portrait' | 'landscape';
      fitToPage?: boolean;
    } = {},
  ): Promise<void> {
    return UsbPrinterNative.printViaNetwork(host, uri, mimeType, {
      copies:      options.copies      ?? 1,
      pageIndices: options.pageIndices ?? [],
      color:       options.color       ?? true,
      orientation: options.orientation ?? 'portrait',
      fitToPage:   options.fitToPage   ?? true,
    });
  },

  /** Returns the number of pages in a PDF. Returns 1 for images or on error. */
  getPageCount(uri: string): Promise<number> {
    return UsbPrinterNative.getPageCount(uri);
  },

  /** Renders a single PDF page (0-based index) to a JPEG and returns its file:// URI. */
  renderPageToImage(uri: string, pageIndex: number): Promise<string> {
    return UsbPrinterNative.renderPageToImage(uri, pageIndex);
  },

  /** Returns true if the PrintAutoClickService accessibility service is enabled. */
  isAutoClickEnabled(): Promise<boolean> {
    return UsbPrinterNative.isAutoClickEnabled();
  },

  /** Opens Android Accessibility Settings so the user can enable auto-click. */
  openAutoClickSettings(): Promise<void> {
    return UsbPrinterNative.openAutoClickSettings();
  },

  /**
   * Prints directly to the printer via IPP — no system dialog.
   * @param pageIndices 0-based page indices to print. Empty array = all pages.
   */
  printDirect(host: string, uri: string, mimeType: string, pageIndices: number[], copies: number): Promise<void> {
    return UsbPrinterNative.printDirect(host, uri, mimeType, pageIndices, copies);
  },
};
