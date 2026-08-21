import { requireNativeModule, EventEmitter } from 'expo-modules-core';

const BluetoothReceiverNative = requireNativeModule('BluetoothReceiver');
const emitter = new EventEmitter(BluetoothReceiverNative);

export interface BtFile {
  name: string;
  uri: string;
  size: number;
  type: string;
}

export const BluetoothReceiver = {
  checkBtPermissions(): Promise<boolean> {
    return BluetoothReceiverNative.checkBtPermissions();
  },
  requestBtPermissions(): Promise<boolean> {
    return BluetoothReceiverNative.requestBtPermissions();
  },
  isStorageManagerEnabled(): Promise<boolean> {
    return BluetoothReceiverNative.isStorageManagerEnabled();
  },
  openStorageSettings(): Promise<boolean> {
    return BluetoothReceiverNative.openStorageSettings();
  },
  /** True if EPrint is in the system Notification Listener list */
  isNotificationAccessEnabled(): Promise<boolean> {
    return BluetoothReceiverNative.isNotificationAccessEnabled();
  },
  /** Opens Settings → Notification access so user can enable BluetoothAcceptService */
  openNotificationSettings(): Promise<boolean> {
    return BluetoothReceiverNative.openNotificationSettings();
  },
  getDeviceName(): Promise<string> {
    return BluetoothReceiverNative.getDeviceName();
  },
  isEnabled(): Promise<boolean> {
    return BluetoothReceiverNative.isEnabled();
  },
  /** Tries to turn Bluetooth on without the user going into Settings — silent enable first, then a one-tap system dialog as fallback. */
  enableBluetooth(): Promise<boolean> {
    return BluetoothReceiverNative.enableBluetooth();
  },
  /** Turns Bluetooth back off — call when leaving the Bluetooth screen so the radio isn't left on/discoverable at all times. */
  disableBluetooth(): Promise<boolean> {
    return BluetoothReceiverNative.disableBluetooth();
  },
  requestDiscoverable(seconds = 300): Promise<boolean> {
    return BluetoothReceiverNative.requestDiscoverable(seconds);
  },
  /** True if the adapter is already visible to other devices — lets callers skip re-showing the consent dialog */
  isDiscoverable(): Promise<boolean> {
    return BluetoothReceiverNative.isDiscoverable();
  },
  startWatching(): Promise<boolean> {
    return BluetoothReceiverNative.startWatching();
  },
  stopWatching(): Promise<boolean> {
    return BluetoothReceiverNative.stopWatching();
  },
  /** User accepted the incoming transfer in the app */
  acceptTransfer(): Promise<boolean> {
    return BluetoothReceiverNative.acceptTransfer();
  },
  /** User declined the incoming transfer in the app */
  declineTransfer(): Promise<boolean> {
    return BluetoothReceiverNative.declineTransfer();
  },

  /** Fired when a remote device wants to send a file — show Accept/Decline UI */
  onIncomingTransfer(cb: (e: { name: string; totalBytes: number }) => void) {
    return emitter.addListener('onIncomingTransfer', cb);
  },
  /** Fired after user accepts — file is now being received */
  onFileDetected(cb: (e: { name: string; totalBytes: number }) => void) {
    return emitter.addListener('onFileDetected', cb);
  },
  /** Progress during transfer (0.0 – 1.0, only when OBEX server handles it) */
  onFileProgress(cb: (e: { progress: number; received: number; total: number }) => void) {
    return emitter.addListener('onFileProgress', cb);
  },
  /** Fired when file is fully received */
  onFileReceived(cb: (file: BtFile) => void) {
    return emitter.addListener('onFileReceived', cb);
  },
  onError(cb: (e: { message: string }) => void) {
    return emitter.addListener('onError', cb);
  },
};
