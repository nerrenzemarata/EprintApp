# Kiosk Tablet Notes

## Floating "Accessibility" button (Wifi/brightness panel) won't go away

**Symptom:** A floating button appears only while EPrint is open (kiosk/lock-task
pinned) and disappears on the home screen. Tapping it opens a panel with quick
toggles for Wifi, brightness, etc. Looks like Android's built-in Accessibility
Menu, but it is not.

**Root cause:** Confirmed via `adb shell dumpsys accessibility` (showed zero
bound accessibility services, `services:{}`) that this is unrelated to
Android's real Accessibility framework. It's an ODM-bundled "floating ball"
assistant app baked into this tablet's ROM (Yookie-branded, generic Android 14
hardware, no official firmware/support) — package `com.shcy.floatball`.

**Fix (run once per tablet, via ADB with the tablet connected over USB):**

```
adb shell pm disable-user --user 0 com.shcy.floatball
```

Fallback if that command is refused:

```
adb shell pm uninstall -k --user 0 com.shcy.floatball
```

**Important:** This is a device-level setting, not something the app can fix
or that gets packaged into the APK. If the tablet is ever factory-reset,
replaced, or a new unit is added, redo this step once after setup.

If a future tablet uses a different ODM package name, find it with:

```
adb shell pm list packages | findstr /i "float smart assist edge touch panel gesture sidebar dock toolbar globalaction quickpanel"
```
