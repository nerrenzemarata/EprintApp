import { requireNativeModule, EventEmitter } from 'expo-modules-core';

const UsbPrinterNative = requireNativeModule('UsbPrinter');
const emitter = new EventEmitter(UsbPrinterNative);

export interface UsbPrinterInfo {
  found: boolean;
  name: string;
  vendorId?: number;
  productId?: number;
  message?: string;
}

export interface DiscoveredPrinter {
  name: string;
  host: string;
  port: number;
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

  /** Browses the local network via mDNS (_ipp._tcp) for IPP printers — same discovery Mopria/AirPrint use. */
  discoverNetworkPrinters(timeoutMs: number = 4000): Promise<DiscoveredPrinter[]> {
    return UsbPrinterNative.discoverNetworkPrinters(timeoutMs);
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
   * Prints directly to the printer via IPP — no PrintManager, no system
   * dialog, no Print Spooler. Negotiates document format with the printer
   * first (prefers application/pdf, falls back to PWG raster).
   * @param pageIndices 0-based page indices to print. Empty array = all pages.
   */
  printDirect(host: string, uri: string, mimeType: string, pageIndices: number[], copies: number, port: number = 631, color: boolean = true): Promise<void> {
    return UsbPrinterNative.printDirect(host, uri, mimeType, pageIndices, copies, port, color);
  },

  /** Sends a one-page test document via IPP to confirm the printer is reachable and prints. */
  testPrint(host: string, port: number = 631): Promise<void> {
    return UsbPrinterNative.testPrint(host, port);
  },

  /**
   * Lightweight readiness check — a single Get-Printer-Attributes round trip.
   * Never prints anything, so it's safe to call repeatedly (e.g. from an
   * admin "auto-detect" toggle) without wasting paper/ink.
   */
  checkPrinterStatus(host: string, port: number = 631): Promise<{
    reachable: boolean;
    ready: boolean;
    reasons: string[];
    message: string;
  }> {
    return UsbPrinterNative.checkPrinterStatus(host, port);
  },

  /** Reads standard IPP marker (ink/toner) attributes. `supported: false` means the printer doesn't report levels — not an error. */
  getInkLevels(host: string, port: number = 631): Promise<{
    supported: boolean;
    markers: Array<{ name: string; color: string; type: string; level: number }>;
    /** Present only when supported is false — what IPP and SNMP each reported, for diagnosing why. */
    reason?: string;
  }> {
    return UsbPrinterNative.getInkLevels(host, port);
  },

  /** Fired after each copy finishes sending during printDirect — real per-copy progress, not a timed estimate. */
  onPrintProgress(cb: (e: { copy: number; totalCopies: number }) => void) {
    return emitter.addListener('onPrintProgress', cb);
  },
};
