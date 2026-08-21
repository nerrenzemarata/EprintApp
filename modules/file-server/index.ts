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

  /**
   * Returns the tablet's Tailscale IP (100.x.x.x) if the Tailscale app is
   * installed and connected, else "0.0.0.0". Reachable from anywhere with
   * internet (e.g. cellular data), not just the same WiFi/hotspot.
   */
  getTailscaleIp(): Promise<string> {
    return FileServerNative.getTailscaleIp();
  },

  /**
   * Keeps the printer/ESP32 (local LAN) traffic going out over WiFi even
   * while an always-on VPN like Tailscale is connected — otherwise the VPN's
   * catch-all default route swallows those connections and they time out.
   * Call once at boot; safe to call more than once. Doesn't affect the admin
   * HTTPS server, which stays reachable over Tailscale as normal (this only
   * changes which network *new outbound* connections use).
   */
  bindWifiForLocalTraffic(): Promise<boolean> {
    return FileServerNative.bindWifiForLocalTraffic();
  },

  /** Reinforces auto-reconnect to a specific SSID (Android 10+ only — no-op elsewhere). */
  suggestWifiNetwork(ssid: string, password: string): Promise<boolean> {
    return FileServerNative.suggestWifiNetwork(ssid, password);
  },

  /** Sends an SMS via the tablet's own SIM. Requires SEND_SMS permission to already be granted. */
  sendSms(phoneNumber: string, message: string): Promise<boolean> {
    return FileServerNative.sendSms(phoneNumber, message);
  },

  /** Starts listening for incoming SMS — matching messages fire onSmsCommand. Requires RECEIVE_SMS. */
  startSmsListener(): Promise<boolean> {
    return FileServerNative.startSmsListener();
  },

  stopSmsListener(): Promise<boolean> {
    return FileServerNative.stopSmsListener();
  },

  /** Fired for every incoming SMS while the listener is running — JS decides what counts as a command. */
  onSmsCommand(cb: (e: { from: string; body: string }) => void) {
    return emitter.addListener('onSmsCommand', cb);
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
