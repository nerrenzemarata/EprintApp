import { requireNativeModule } from 'expo-modules-core';

const KioskNative = requireNativeModule('Kiosk');

export const Kiosk = {
  /** True if this app is currently the Android Device Owner */
  isDeviceOwner(): Promise<boolean> {
    return KioskNative.isDeviceOwner();
  },

  /** True if the app is currently in lock task (kiosk) mode */
  isInLockTaskMode(): Promise<boolean> {
    return KioskNative.isInLockTaskMode();
  },

  /**
   * Enter kiosk mode — hides nav bar, disables Home/Recents buttons.
   * Only works if this app is set as Device Owner via:
   *   adb shell dpm set-device-owner com.nerrenzem.EPrint/expo.modules.kiosk.DeviceAdminReceiver
   */
  startLockTask(): Promise<boolean> {
    return KioskNative.startLockTask();
  },

  /**
   * Exit kiosk mode — restores nav bar and Home/Recents buttons.
   * Call this when admin logs in.
   */
  stopLockTask(): Promise<boolean> {
    return KioskNative.stopLockTask();
  },

  /** True if MANAGE_EXTERNAL_STORAGE is granted (needed to browse all files on Android 11+) */
  hasAllFilesAccess(): Promise<boolean> {
    return KioskNative.hasAllFilesAccess();
  },

  /** Opens the system Settings page where the user can grant "All files access" */
  requestAllFilesAccess(): Promise<void> {
    return KioskNative.requestAllFilesAccess();
  },
};
