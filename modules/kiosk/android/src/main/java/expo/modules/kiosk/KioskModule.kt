package expo.modules.kiosk

import android.app.Activity
import android.app.ActivityManager
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.Settings
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class KioskModule : Module() {
  private fun hideSystemBars(activity: Activity) {
    WindowCompat.setDecorFitsSystemWindows(activity.window, false)
    val controller = WindowInsetsControllerCompat(activity.window, activity.window.decorView)
    controller.hide(WindowInsetsCompat.Type.systemBars())
    controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
  }

  override fun definition() = ModuleDefinition {
    Name("Kiosk")

    AsyncFunction("isDeviceOwner") {
      val ctx = appContext.reactContext ?: return@AsyncFunction false
      val dpm = ctx.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
      val component = ComponentName(ctx, DeviceAdminReceiver::class.java)
      dpm.isDeviceOwnerApp(ctx.packageName) && dpm.isAdminActive(component)
    }

    AsyncFunction("isInLockTaskMode") {
      val ctx = appContext.reactContext ?: return@AsyncFunction false
      val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
      am.lockTaskModeState != ActivityManager.LOCK_TASK_MODE_NONE
    }

    AsyncFunction("startLockTask") {
      val activity = appContext.currentActivity ?: return@AsyncFunction false
      val ctx = appContext.reactContext ?: return@AsyncFunction false
      val dpm = ctx.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
      if (!dpm.isDeviceOwnerApp(ctx.packageName)) return@AsyncFunction false
      val component = ComponentName(ctx, DeviceAdminReceiver::class.java)
      dpm.setLockTaskPackages(component, arrayOf(ctx.packageName))
      activity.startLockTask()
      // Re-locking after an Admin session is pure JS navigation within the
      // same Activity — Android's onWindowFocusChanged (which is what
      // normally reapplies the hidden nav/status bars) never fires for that,
      // so without this, re-entering kiosk mode after logout leaves the
      // system bars visible even though Home/Recents are still blocked.
      hideSystemBars(activity)
      true
    }

    AsyncFunction("stopLockTask") {
      val activity = appContext.currentActivity ?: return@AsyncFunction false
      activity.stopLockTask()
      true
    }

    // Returns true if MANAGE_EXTERNAL_STORAGE is granted (Android 11+)
    AsyncFunction("hasAllFilesAccess") {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        Environment.isExternalStorageManager()
      } else {
        true // Below Android 11, READ_EXTERNAL_STORAGE is enough
      }
    }

    // Opens the "All files access" settings page for this app
    AsyncFunction("requestAllFilesAccess") {
      val activity = appContext.currentActivity ?: return@AsyncFunction null
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        val intent = Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION).apply {
          data = Uri.parse("package:${activity.packageName}")
        }
        activity.startActivity(intent)
      }
      null
    }
  }
}
