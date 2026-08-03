package expo.modules.usbprinter

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo

/**
 * Accessibility service that:
 *  1. Auto-taps "Print" in the Android print dialog (armed by UsbPrinterModule)
 *  2. Auto-taps "Accept" on any incoming Bluetooth file transfer dialog
 *     (com.android.bluetooth) — always active, no arm flag needed.
 *
 * This keeps the kiosk UI clean: no system dialogs, no notifications to tap.
 */
class PrintAutoClickService : AccessibilityService() {

    companion object {
        /** Set to true by UsbPrinterModule before calling printManager.print() */
        @Volatile var armed = false
    }

    override fun onServiceConnected() {
        serviceInfo = AccessibilityServiceInfo().apply {
            eventTypes = AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED or
                         AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED or
                         AccessibilityEvent.TYPE_NOTIFICATION_STATE_CHANGED
            feedbackType        = AccessibilityServiceInfo.FEEDBACK_GENERIC
            flags               = AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS or
                                  AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
            notificationTimeout = 100
            packageNames        = null   // watch all packages
        }
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent) {
        val pkg = event.packageName?.toString() ?: return

        // ── Auto-accept incoming Bluetooth file transfers ──────────────────
        // com.android.bluetooth shows a dialog when a remote device pushes a file.
        // We auto-click "Accept" so the kiosk never shows a system popup.
        val isBluetoothPkg = pkg == "com.android.bluetooth" ||
                             pkg.contains("bluetooth", ignoreCase = true)

        if (isBluetoothPkg &&
            (event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED ||
             event.eventType == AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED)) {
            tryClickBtAccept()
            return
        }

        // ── Auto-tap "Print" in print dialog (armed only) ──────────────────
        if (!armed) return

        val isPrintDialog = pkg == "com.android.printspooler" ||
                            pkg.contains("epson",  ignoreCase = true) ||
                            pkg.contains("mopria", ignoreCase = true) ||
                            pkg.contains("print",  ignoreCase = true)

        if (isPrintDialog &&
            (event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED ||
             event.eventType == AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED)) {
            tryClickPrint()
        }
    }

    // ── Bluetooth accept ────────────────────────────────────────────────────

    private fun tryClickBtAccept() {
        val root = rootInActiveWindow ?: return

        // Strategy 1: exact "Accept" button
        if (clickByText(root, "Accept", resetArm = false)) return

        // Strategy 2: "ACCEPT" (all-caps on some ROMs)
        if (clickByText(root, "ACCEPT", resetArm = false)) return

        // Strategy 3: case-insensitive fallback
        clickByText(root, "accept", caseSensitive = false, resetArm = false)
    }

    // ── Print auto-click ────────────────────────────────────────────────────

    private fun tryClickPrint() {
        val root = rootInActiveWindow ?: return

        // Strategy 1: find button with exact text "Print"
        if (clickByText(root, "Print")) return

        // Strategy 2: find by common view IDs used in printspooler
        val ids = listOf(
            "com.android.printspooler:id/print_button",
            "com.android.printspooler:id/fab_print_button",
        )
        for (id in ids) {
            val nodes = root.findAccessibilityNodeInfosByViewId(id)
            if (nodes.isNotEmpty() && performClick(nodes[0], resetArm = true)) return
        }

        // Strategy 3: case-insensitive fallback (Epson custom dialog)
        clickByText(root, "print", caseSensitive = false)
    }

    // ── Helpers ─────────────────────────────────────────────────────────────

    private fun clickByText(
        root: AccessibilityNodeInfo,
        text: String,
        caseSensitive: Boolean = true,
        resetArm: Boolean = true,
    ): Boolean {
        val nodes = root.findAccessibilityNodeInfosByText(text)
        for (node in nodes) {
            val label = node.text?.toString() ?: continue
            val matches = if (caseSensitive) label == text else label.equals(text, ignoreCase = true)
            if (!matches) continue
            if (performClick(node, resetArm)) return true
            val parent = node.parent
            if (parent != null && performClick(parent, resetArm)) return true
        }
        return false
    }

    private fun performClick(node: AccessibilityNodeInfo, resetArm: Boolean = true): Boolean {
        if (node.isEnabled && node.isClickable) {
            node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            if (resetArm) armed = false
            return true
        }
        return false
    }

    override fun onInterrupt() {}
}
