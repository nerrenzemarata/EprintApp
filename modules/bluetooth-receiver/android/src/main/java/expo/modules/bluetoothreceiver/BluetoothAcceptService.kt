package expo.modules.bluetoothreceiver

import android.app.Notification
import android.app.PendingIntent
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Log

private const val TAG = "EPrintBtAccept"

/**
 * Intercepts Bluetooth OPP notifications from any package whose name contains "bluetooth".
 *
 * Two notification kinds:
 *  1. "Incoming file"  — has an Accept-style action  → store PendingIntents, fire onIncoming
 *  2. "File received"  — no Accept action, has filename, and we already accepted a transfer
 *                       → fire onFileComplete
 *
 * NOTE: action labels vary wildly across ROMs ("Accept", "Accept File", "ACCEPT", "Yes" …).
 * We use contains() so "Accept File" is still recognised as an accept action.
 */
class BluetoothAcceptService : NotificationListenerService() {

    companion object {
        @Volatile var onIncoming:     ((name: String, totalBytes: Long) -> Unit)? = null
        @Volatile var onFileComplete: ((name: String) -> Unit)?                   = null

        @Volatile var pendingAccept:  PendingIntent? = null
        @Volatile var pendingDecline: PendingIntent? = null

        /** Set to true once the user taps Accept; prevents completion notification from
         *  firing onFileComplete before a transfer is even in progress. */
        @Volatile var transferAccepted: Boolean = false

        fun clear() {
            pendingAccept    = null
            pendingDecline   = null
            transferAccepted = false
        }
    }

    override fun onListenerConnected() {
        super.onListenerConnected()
        Log.d(TAG, "onListenerConnected — notification access is active")
    }

    override fun onListenerDisconnected() {
        super.onListenerDisconnected()
        Log.w(TAG, "onListenerDisconnected — notification access was revoked or service was killed")
    }

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        val pkg = sbn.packageName ?: return
        if (!pkg.contains("bluetooth", ignoreCase = true)) return

        val actions = sbn.notification?.actions ?: emptyArray()
        val extras  = sbn.notification?.extras
        val title   = extras?.getCharSequence(Notification.EXTRA_TITLE)?.toString() ?: ""
        val body    = extras?.getCharSequence(Notification.EXTRA_TEXT)?.toString()  ?: ""
        val actionLabels = actions.map { it.title?.toString() ?: "?" }

        Log.d(TAG, "notification from pkg=$pkg title=\"$title\" body=\"$body\" actions=$actionLabels")

        var acceptAction:  Notification.Action? = null
        var declineAction: Notification.Action? = null

        for (action in actions) {
            val lbl = action.title?.toString()?.lowercase()?.trim() ?: ""
            when {
                // "accept", "accept file", "yes", "accept transfer", etc.
                lbl.contains("accept") || lbl == "yes" -> acceptAction  = action
                // "decline", "decline file", "no", "reject", etc.
                lbl.contains("decline") || lbl.contains("reject") || lbl == "no" -> declineAction = action
            }
        }

        // ── 1. Incoming file — show in-app Accept / Decline ───────────────────
        if (acceptAction != null) {
            pendingAccept  = acceptAction.actionIntent
            pendingDecline = declineAction?.actionIntent

            val fileName   = extractFileName(title, body)
            val totalBytes = extractFileSize("$title $body")
            Log.d(TAG, "=> treated as INCOMING (accept action found): fileName=$fileName totalBytes=$totalBytes")

            try { cancelNotification(sbn.key) } catch (e: Exception) { Log.w(TAG, "cancelNotification failed", e) }
            onIncoming?.invoke(fileName, totalBytes)
            return
        }

        // ── 2. File received — only if we already accepted a transfer ─────────
        // Guard: if transferAccepted is false, this notification appeared before the
        // user tapped Accept (or it's some unrelated BT notification).
        if (!transferAccepted) {
            Log.d(TAG, "=> no accept action, and transferAccepted=false — ignoring")
            return
        }

        val lc = "$title $body".lowercase()
        if (lc.contains("sending") && !lc.contains("receiv")) {
            Log.d(TAG, "=> looks like an OUTGOING share notification — ignoring")
            return
        }

        val fileName = extractFileName(title, body)
        if (fileName.isNotEmpty() && fileName != "file" && fileName.contains(".")) {
            Log.d(TAG, "=> treated as FILE COMPLETE: fileName=$fileName")
            try { cancelNotification(sbn.key) } catch (e: Exception) { Log.w(TAG, "cancelNotification failed", e) }
            onFileComplete?.invoke(fileName)
        } else {
            Log.d(TAG, "=> transferAccepted=true but no parseable filename found in this notification — ignoring")
        }
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

    private fun extractFileName(title: String, body: String): String {
        val combined = "$title $body"
        val pattern  = Regex(
            """[\w\-()\[\] ]+\.(pdf|doc|docx|jpg|jpeg|png|txt|xls|xlsx|ppt|pptx)""",
            RegexOption.IGNORE_CASE
        )
        return pattern.find(combined)?.value?.trim()
            ?: title.trim().ifEmpty { body.trim() }.ifEmpty { "file" }
    }

    private fun extractFileSize(text: String): Long {
        Regex("""(\d+(?:\.\d+)?)\s*MB""", RegexOption.IGNORE_CASE).find(text)?.let {
            return (it.groupValues[1].toDouble() * 1_048_576).toLong()
        }
        Regex("""(\d+(?:\.\d+)?)\s*KB""", RegexOption.IGNORE_CASE).find(text)?.let {
            return (it.groupValues[1].toDouble() * 1_024).toLong()
        }
        return 0L
    }
}
