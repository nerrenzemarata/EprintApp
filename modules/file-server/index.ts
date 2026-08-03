import { requireNativeModule, EventEmitter } from 'expo-modules-core';

const FileServerNative = requireNativeModule('FileServer');
const emitter = new EventEmitter(FileServerNative);

export interface FsFile {
  name: string;
  uri: string;
  size: number;
  type: string;
}

export interface FsRemotePrint extends FsFile {
  color: boolean;
  copies: number;
  orientation: 'portrait' | 'landscape';
}

export interface FsProgress {
  received: number;
  total: number;
  name: string;
}

export interface HotspotInfo {
  ssid: string;
  password: string;
  ip: string;
}

export interface AdminRequestEvent {
  requestId: string;
  method: string;
  path: string;
  query: string;
  body: string;
  auth: string;
}

export const FileServer = {
  /**
   * Start HTTP server on given port with a session token.
   * Only requests carrying ?t=<token> are accepted.
   */
  start(port: number, token: string): Promise<boolean> {
    return FileServerNative.start(port, token);
  },

  stop(): Promise<boolean> {
    return FileServerNative.stop();
  },

  /**
   * Start Android local-only hotspot.
   * Android generates a fresh random SSID + password every call.
   * Returns { ssid, password, ip } — ip is the tablet's hotspot gateway address.
   */
  startHotspot(): Promise<HotspotInfo> {
    return FileServerNative.startHotspot();
  },

  stopHotspot(): Promise<void> {
    return FileServerNative.stopHotspot();
  },

  /** Returns the tablet's current IP (hotspot gateway or WiFi client). */
  getLocalIp(): Promise<string> {
    return FileServerNative.getLocalIp();
  },

  /** Sends an SMS via the tablet's own SIM. Requires SEND_SMS permission to already be granted. */
  sendSms(phoneNumber: string, message: string): Promise<boolean> {
    return FileServerNative.sendSms(phoneNumber, message);
  },

  onFileReceived(cb: (file: FsFile) => void) {
    return emitter.addListener('onFileReceived', cb);
  },

  onProgress(cb: (e: FsProgress) => void) {
    return emitter.addListener('onProgress', cb);
  },

  onError(cb: (e: { message: string }) => void) {
    return emitter.addListener('onError', cb);
  },

  onRemotePrint(cb: (file: FsRemotePrint) => void) {
    return emitter.addListener('onRemotePrint', cb);
  },

  /**
   * Capture a single photo using the front camera.
   * No HTTP server needed — opens camera, waits for AE/AF to settle (~1.2s), saves JPEG.
   * Returns a file:// URI pointing to the saved JPEG in the app cache directory.
   */
  takePhoto(): Promise<string> {
    return FileServerNative.takePhoto();
  },

  /**
   * Start a live MJPEG camera server on `port`.
   * Open http://[tablet-ip]:[port]/cam in any browser on the same WiFi to watch live.
   */
  startCameraServer(port: number): Promise<boolean> {
    return FileServerNative.startCameraServer(port);
  },

  stopCameraServer(): Promise<boolean> {
    return FileServerNative.stopCameraServer();
  },

  /**
   * Start the remote-admin HTTP server on `port`. Each incoming request is
   * forwarded to JS via onAdminRequest — the listener must call respondAdmin()
   * with the computed response, or the request times out after 15s.
   */
  startAdminServer(port: number): Promise<boolean> {
    return FileServerNative.startAdminServer(port);
  },

  stopAdminServer(): Promise<boolean> {
    return FileServerNative.stopAdminServer();
  },

  respondAdmin(requestId: string, status: number, contentType: string, body: string): Promise<boolean> {
    return FileServerNative.respondAdmin(requestId, status, contentType, body);
  },

  onAdminRequest(cb: (e: AdminRequestEvent) => void) {
    return emitter.addListener('onAdminRequest', cb);
  },
};
