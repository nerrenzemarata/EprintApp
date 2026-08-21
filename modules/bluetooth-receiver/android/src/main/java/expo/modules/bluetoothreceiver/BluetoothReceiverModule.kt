package expo.modules.bluetoothreceiver

import android.Manifest
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothServerSocket
import android.bluetooth.BluetoothSocket
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.FileObserver
import android.provider.Settings
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.content.ContextCompat.RECEIVER_NOT_EXPORTED
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.Promise
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.TimeUnit

class BluetoothReceiverModule : Module() {

    companion object {
        private val OPP_UUID = UUID.fromString("00001105-0000-1000-8000-00805F9B34FB")
    }

    // ── OBEX server state ──────────────────────────────────────────────────────
    private var serverThread: Thread? = null
    private var serverSocket: BluetoothServerSocket? = null
    @Volatile private var isServerRunning  = false
    private val acceptQueue = SynchronousQueue<Boolean>()
    @Volatile private var waitingForAccept = false
    @Volatile private var obexReceiving    = false

    // ── System notification path state ──────────────────────────────────────
    // When the sender uses the phone's normal Share → Bluetooth flow, Android's
    // own Bluetooth Share service (not our OBEX server below) handles the actual
    // transfer, and we only see it via BluetoothAcceptService intercepting its
    // notifications. That gives us name/totalBytes up front but no byte-level
    // progress callbacks — startProgressPolling() fills that gap by watching the
    // file grow on disk after Accept is sent.
    @Volatile private var lastIncomingName: String = ""
    @Volatile private var lastIncomingTotalBytes: Long = 0L

    // ── Pairing auto-accept ──────────────────────────────────────────────────
    // A kiosk has no one to tap "Pair" on its screen. Sending phones use their
    // own OS Bluetooth Share flow, which requires bonding before it will push a
    // file — this is enforced entirely on the SENDER's side and can't be
    // skipped from here. What we CAN do is make sure the kiosk's own end of
    // that pairing prompt never needs a human: auto-confirm it the instant it
    // fires. This needs BLUETOOTH_PRIVILEGED, which regular apps can't be
    // granted — it's declared defensively and this is a best-effort no-op
    // (falls back to the normal system pairing dialog) on builds that don't
    // grant it, e.g. because this app isn't a Device Owner on this device.
    private var pairingReceiver: BroadcastReceiver? = null

    // ── FileObserver / completion tracking ────────────────────────────────────
    // Folder name/case varies by OEM Bluetooth Share implementation (confirmed on
    // this device: lowercase "bluetooth", not "Bluetooth" — Linux filesystems are
    // case-sensitive, so watching the wrong case means the file is never found and
    // onFileReceived never fires, leaving the UI stuck on "Receiving...".
    private val WATCH_DIRS = listOf(
        "/storage/emulated/0/Download",
        "/storage/emulated/0/Bluetooth",
        "/storage/emulated/0/bluetooth",
        "/storage/emulated/0/Download/Bluetooth",
        "/storage/emulated/0/Download/bluetooth",
    )
    private val fileObservers = mutableListOf<FileObserver>()

    /** Filenames already emitted — prevents double-fire across all paths. */
    private val emittedNames = ConcurrentHashMap.newKeySet<String>()

    /** Debounce: last System.currentTimeMillis() a CLOSE_WRITE fired for each filename. */
    private val closeWriteLastMs = ConcurrentHashMap<String, Long>()

    /** Tracks which filenames have an active CLOSE_WRITE monitor thread. */
    private val closeWriteMonitoring = ConcurrentHashMap.newKeySet<String>()

    // ──────────────────────────────────────────────────────────────────────────

    private fun getBluetoothAdapter(): BluetoothAdapter? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val ctx = appContext.reactContext ?: return null
            (ctx.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter
        } else {
            @Suppress("DEPRECATION") BluetoothAdapter.getDefaultAdapter()
        }

    override fun definition() = ModuleDefinition {
        Name("BluetoothReceiver")
        Events("onFileReceived", "onFileDetected", "onFileProgress", "onIncomingTransfer", "onError")

        // ── Bluetooth permissions (Android 12+) ────────────────────────────
        AsyncFunction("checkBtPermissions") { promise: Promise ->
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val ctx = appContext.reactContext ?: throw Exception("No context")
                val ok = ContextCompat.checkSelfPermission(ctx, Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED &&
                         ContextCompat.checkSelfPermission(ctx, Manifest.permission.BLUETOOTH_ADVERTISE) == PackageManager.PERMISSION_GRANTED
                promise.resolve(ok)
            } else promise.resolve(true)
        }

        AsyncFunction("requestBtPermissions") { promise: Promise ->
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val activity = appContext.currentActivity ?: throw Exception("No activity")
                ActivityCompat.requestPermissions(
                    activity,
                    arrayOf(Manifest.permission.BLUETOOTH_CONNECT, Manifest.permission.BLUETOOTH_ADVERTISE, Manifest.permission.BLUETOOTH_SCAN),
                    9001
                )
            }
            promise.resolve(true)
        }

        // ── MANAGE_EXTERNAL_STORAGE ────────────────────────────────────────
        AsyncFunction("isStorageManagerEnabled") { promise: Promise ->
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R)
                promise.resolve(Environment.isExternalStorageManager())
            else promise.resolve(true)
        }

        AsyncFunction("openStorageSettings") { promise: Promise ->
            val ctx = appContext.reactContext ?: throw Exception("No context")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                ctx.startActivity(Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION).apply {
                    data = Uri.parse("package:${ctx.packageName}")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                })
            }
            promise.resolve(true)
        }

        // ── Notification listener access ───────────────────────────────────
        AsyncFunction("isNotificationAccessEnabled") { promise: Promise ->
            val ctx = appContext.reactContext ?: throw Exception("No context")
            val s = Settings.Secure.getString(ctx.contentResolver, "enabled_notification_listeners")
            promise.resolve(s?.contains(ctx.packageName) == true)
        }

        AsyncFunction("openNotificationSettings") { promise: Promise ->
            val ctx = appContext.reactContext ?: throw Exception("No context")
            ctx.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            })
            promise.resolve(true)
        }

        // ── Bluetooth info ─────────────────────────────────────────────────
        AsyncFunction("getDeviceName") { promise: Promise ->
            promise.resolve(getBluetoothAdapter()?.name ?: "EPrint Kiosk")
        }
        AsyncFunction("isEnabled") { promise: Promise ->
            promise.resolve(getBluetoothAdapter()?.isEnabled == true)
        }
        // Kiosk has no one around to open Settings and flip Bluetooth on manually.
        // Try a silent enable first (works without any dialog on many devices/OS
        // versions when the app holds BLUETOOTH_ADMIN, which this app always does).
        // If that doesn't take within a few seconds (newer Android increasingly
        // blocks silent radio toggling), fall back to the one-tap system
        // "Allow Bluetooth?" dialog — still zero manual Settings navigation.
        AsyncFunction("enableBluetooth") { promise: Promise ->
            try {
                val adapter = getBluetoothAdapter()
                if (adapter == null) { promise.resolve(false); return@AsyncFunction }
                if (adapter.isEnabled) { promise.resolve(true); return@AsyncFunction }

                @Suppress("DEPRECATION")
                try { adapter.enable() } catch (_: Exception) {}

                var waited = 0
                while (!adapter.isEnabled && waited < 3000) {
                    Thread.sleep(200)
                    waited += 200
                }

                if (adapter.isEnabled) {
                    promise.resolve(true)
                    return@AsyncFunction
                }

                val ctx = appContext.reactContext
                if (ctx == null) { promise.resolve(false); return@AsyncFunction }
                ctx.startActivity(Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                })

                // The request-enable dialog is async (user taps Allow) — give it a
                // few more seconds in case it resolves quickly, otherwise the
                // caller should just re-check isEnabled() after showing its own UI.
                waited = 0
                while (!adapter.isEnabled && waited < 5000) {
                    Thread.sleep(300)
                    waited += 300
                }
                promise.resolve(adapter.isEnabled)
            } catch (e: Exception) {
                promise.reject("BT_ENABLE_ERR", e.message ?: "Could not enable Bluetooth", e)
            }
        }
        // Security posture for a public kiosk: Bluetooth should only be radiating
        // while the Bluetooth screen is actually in use, not sitting on/discoverable
        // at all times. Called when leaving that screen.
        AsyncFunction("disableBluetooth") { promise: Promise ->
            try {
                val adapter = getBluetoothAdapter()
                if (adapter == null || !adapter.isEnabled) { promise.resolve(true); return@AsyncFunction }
                @Suppress("DEPRECATION")
                adapter.disable()
                promise.resolve(true)
            } catch (e: Exception) {
                promise.reject("BT_DISABLE_ERR", e.message ?: "Could not disable Bluetooth", e)
            }
        }
        AsyncFunction("requestDiscoverable") { seconds: Int, promise: Promise ->
            try {
                val ctx = appContext.reactContext ?: throw Exception("No context")
                ctx.startActivity(Intent(BluetoothAdapter.ACTION_REQUEST_DISCOVERABLE).apply {
                    putExtra(BluetoothAdapter.EXTRA_DISCOVERABLE_DURATION, seconds)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                })
                promise.resolve(true)
            } catch (e: Exception) { promise.reject("BT_ERR", e.message ?: "Error", e) }
        }
        // Lets the caller skip re-showing the "make visible" consent dialog
        // when the adapter is already discoverable (e.g. from a prior visit,
        // requested with an indefinite duration and never turned off).
        AsyncFunction("isDiscoverable") { promise: Promise ->
            try {
                val adapter = getBluetoothAdapter()
                @Suppress("DEPRECATION")
                promise.resolve(adapter?.scanMode == BluetoothAdapter.SCAN_MODE_CONNECTABLE_DISCOVERABLE)
            } catch (e: Exception) {
                promise.resolve(false)
            }
        }

        // ── Start ──────────────────────────────────────────────────────────
        AsyncFunction("startWatching") { promise: Promise ->
            try {
                stopAll()

                // Set the device Bluetooth name so other phones see "EPrint Bluetooth"
                try { getBluetoothAdapter()?.name = "EPrint Bluetooth" } catch (_: Exception) {}

                BluetoothAcceptService.onIncoming = { name, totalBytes ->
                    lastIncomingName = name
                    lastIncomingTotalBytes = totalBytes
                    sendEvent("onIncomingTransfer", mapOf("name" to name, "totalBytes" to totalBytes))
                }

                BluetoothAcceptService.onFileComplete = { name ->
                    if (emittedNames.add(name)) {
                        val ctx = appContext.reactContext
                        if (ctx != null) {
                            Thread {
                                Thread.sleep(500)
                                emitFileByName(ctx, name)
                            }.apply { isDaemon = true; start() }
                        }
                    }
                }

                registerPairingAutoAccept()
                startObexServer()
                startFileObservers()
                promise.resolve(true)
            } catch (e: Exception) {
                promise.reject("WATCH_ERR", e.message ?: "Start failed", e)
            }
        }

        AsyncFunction("stopWatching") { promise: Promise -> stopAll(); promise.resolve(true) }

        // ── Accept ─────────────────────────────────────────────────────────
        AsyncFunction("acceptTransfer") { promise: Promise ->
            if (waitingForAccept) acceptQueue.offer(true, 2, TimeUnit.SECONDS)
            val viaSystemNotification = BluetoothAcceptService.pendingAccept != null
            BluetoothAcceptService.transferAccepted = true   // allow completion notification
            try { BluetoothAcceptService.pendingAccept?.send() } catch (_: Exception) {}
            BluetoothAcceptService.pendingAccept = null
            // Only the system-notification path needs polling — our own OBEX
            // server already reports real byte-level progress directly.
            if (viaSystemNotification) startProgressPolling(lastIncomingName, lastIncomingTotalBytes)
            promise.resolve(true)
        }

        // ── Decline ────────────────────────────────────────────────────────
        AsyncFunction("declineTransfer") { promise: Promise ->
            if (waitingForAccept) acceptQueue.offer(false, 2, TimeUnit.SECONDS)
            BluetoothAcceptService.transferAccepted = false
            try { BluetoothAcceptService.pendingDecline?.send() } catch (_: Exception) {}
            BluetoothAcceptService.clear()
            promise.resolve(true)
        }
    }

    // ── OBEX OPP Server ───────────────────────────────────────────────────────

    private fun startObexServer() {
        val adapter = getBluetoothAdapter() ?: throw Exception("Bluetooth not available")
        isServerRunning = true
        serverThread = Thread {
            try {
                serverSocket = adapter.listenUsingInsecureRfcommWithServiceRecord("EPrint OPP", OPP_UUID)
                while (isServerRunning) {
                    val socket = try { serverSocket?.accept(5000) }
                                 catch (_: Exception) { if (!isServerRunning) break; null } ?: continue
                    Thread { handleObexConnection(socket) }.apply { isDaemon = true; start() }
                }
            } catch (e: Exception) {
                if (isServerRunning) sendEvent("onError", mapOf("message" to (e.message ?: "OPP error")))
            } finally { try { serverSocket?.close() } catch (_: Exception) {} }
        }.apply { isDaemon = true; start() }
    }

    private fun handleObexConnection(socket: BluetoothSocket) {
        try {
            val input = socket.inputStream; val output = socket.outputStream
            var fileName = ""; var connected = true; var firstPut = true
            var totalBytes = 0L; val body = ByteArrayOutputStream()

            while (connected) {
                val opcode = input.read(); if (opcode == -1) break
                val lenHi  = input.read(); val lenLo = input.read()
                if (lenHi == -1 || lenLo == -1) break
                val dataLen = ((lenHi shl 8) or lenLo - 3).coerceAtLeast(0)
                val payload = ByteArray(dataLen); var got = 0
                while (got < dataLen) { val n = input.read(payload, got, dataLen - got); if (n == -1) break; got += n }

                when (opcode and 0xFF) {
                    0x80 -> { output.write(byteArrayOf(0xA0.toByte(), 0x00, 0x07, 0x10, 0x00, 0xFF.toByte(), 0xFF.toByte())); output.flush() }
                    0x81 -> { output.write(byteArrayOf(0xA0.toByte(), 0x00, 0x03)); output.flush(); connected = false }
                    0x02, 0x82 -> {
                        val isFinal = (opcode and 0xFF) == 0x82
                        parseObexHeaders(payload, onLength = { totalBytes = it }) { name, chunk ->
                            if (name != null && name.isNotEmpty()) fileName = name
                            if (chunk != null) body.write(chunk)
                        }
                        if (firstPut && fileName.isNotEmpty()) {
                            firstPut = false
                            sendEvent("onIncomingTransfer", mapOf("name" to fileName, "totalBytes" to totalBytes))
                            waitingForAccept = true
                            val accepted = acceptQueue.poll(60, TimeUnit.SECONDS) ?: false
                            waitingForAccept = false
                            if (!accepted) { output.write(byteArrayOf(0xC3.toByte(), 0x00, 0x03)); output.flush(); connected = false; continue }
                            obexReceiving = true
                            sendEvent("onFileDetected", mapOf("name" to fileName, "totalBytes" to totalBytes))
                        }
                        if (totalBytes > 0) {
                            val pct = (body.size().toDouble() / totalBytes).coerceIn(0.0, 1.0)
                            sendEvent("onFileProgress", mapOf("progress" to pct, "received" to body.size().toLong(), "total" to totalBytes))
                        }
                        if (!isFinal) { output.write(byteArrayOf(0x90.toByte(), 0x00, 0x03)); output.flush() }
                        else {
                            output.write(byteArrayOf(0xA0.toByte(), 0x00, 0x03)); output.flush()
                            obexReceiving = false; emittedNames.add(fileName)
                            saveAndEmit(fileName, body.toByteArray()); connected = false
                        }
                    }
                }
            }
        } catch (_: Exception) {}
        finally { obexReceiving = false; waitingForAccept = false; try { socket.close() } catch (_: Exception) {} }
    }

    // ── Progress polling (system-notification path only) ──────────────────────
    // Android's own Bluetooth Share service writes the incoming file to one of
    // WATCH_DIRS progressively as bytes arrive, but never tells us how far
    // along it is. Poll the file's growing size on disk as a stand-in for real
    // byte-level progress callbacks.
    private fun startProgressPolling(fileName: String, totalBytes: Long) {
        if (fileName.isEmpty() || totalBytes <= 0) return
        val startedAt = System.currentTimeMillis()
        Thread {
            var lastSize = -1L
            while (System.currentTimeMillis() - startedAt < 120_000L) {
                val file = WATCH_DIRS.map { File(it, fileName) }.firstOrNull { it.exists() }
                if (file != null) {
                    val size = file.length()
                    if (size != lastSize) {
                        lastSize = size
                        val pct = (size.toDouble() / totalBytes).coerceIn(0.0, 1.0)
                        sendEvent("onFileProgress", mapOf("progress" to pct, "received" to size, "total" to totalBytes))
                        if (size >= totalBytes) return@Thread
                    }
                }
                Thread.sleep(300)
            }
        }.apply { isDaemon = true; start() }
    }

    // ── FileObserver ──────────────────────────────────────────────────────────

    private fun startFileObservers() {
        emittedNames.clear(); closeWriteLastMs.clear(); closeWriteMonitoring.clear()
        for (dir in WATCH_DIRS) {
            val folder = File(dir); if (!folder.exists()) continue
            makeObserver(folder).also { it.startWatching(); fileObservers.add(it) }
        }
    }

    @Suppress("DEPRECATION")
    private fun makeObserver(folder: File): FileObserver {
        val mask = FileObserver.CREATE or FileObserver.CLOSE_WRITE or FileObserver.MOVED_TO
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q)
            object : FileObserver(folder, mask) { override fun onEvent(event: Int, path: String?) { if (path != null) onFsEvent(event, folder.absolutePath, path) } }
        else
            object : FileObserver(folder.absolutePath, mask) { override fun onEvent(event: Int, path: String?) { if (path != null) onFsEvent(event, folder.absolutePath, path) } }
    }

    private fun onFsEvent(event: Int, dir: String, name: String) {
        if (name.startsWith(".") || name.startsWith("tmp") || name.endsWith(".part")) return
        val mime = guessMime(name); if (mime == "application/octet-stream") return
        val fullPath = "$dir/$name"

        when (event and 0xFFFF) {

            FileObserver.CREATE -> {
                if (!waitingForAccept && !obexReceiving)
                    sendEvent("onFileDetected", mapOf("name" to name, "totalBytes" to 0L))
            }

            FileObserver.CLOSE_WRITE -> {
                // Debounce: each CLOSE_WRITE resets a 4-second timer.
                // We only emit after 4 consecutive seconds of no further writes —
                // this handles BT stacks that write in multiple open/write/close cycles.
                if (obexReceiving) return
                if (emittedNames.contains(name)) return

                closeWriteLastMs[name] = System.currentTimeMillis()

                // One monitoring thread per filename — if already running, the timestamp
                // update above is all we need (the existing thread will see it).
                if (!closeWriteMonitoring.add(name)) return

                val ctx = appContext.reactContext ?: run { closeWriteMonitoring.remove(name); return }
                Thread {
                    try {
                        val QUIET_MS = 4_000L       // 4 s with no new writes = done
                        val MAX_WAIT = 60_000L      // give up after 60 s
                        val started  = System.currentTimeMillis()
                        while (System.currentTimeMillis() - started < MAX_WAIT) {
                            Thread.sleep(QUIET_MS)
                            val last = closeWriteLastMs[name] ?: break
                            if (System.currentTimeMillis() - last >= QUIET_MS) break
                        }
                        if (!emittedNames.add(name)) return@Thread   // another path won
                        val file = File(fullPath)
                        if (!file.exists() || file.length() == 0L) return@Thread
                        val uri = copyToCache(ctx, fullPath, name)
                        sendEvent("onFileReceived", mapOf("name" to name, "uri" to uri, "size" to file.length(), "type" to mime))
                    } finally {
                        closeWriteMonitoring.remove(name)
                        closeWriteLastMs.remove(name)
                    }
                }.apply { isDaemon = true; start() }
            }

            FileObserver.MOVED_TO -> {
                // Rename from temp → final: file is always complete.
                if (obexReceiving) return
                if (!emittedNames.add(name)) return
                val ctx = appContext.reactContext ?: return
                Thread {
                    Thread.sleep(300)
                    val file = File(fullPath)
                    if (!file.exists() || file.length() == 0L) return@Thread
                    val uri = copyToCache(ctx, fullPath, name)
                    sendEvent("onFileReceived", mapOf("name" to name, "uri" to uri, "size" to file.length(), "type" to mime))
                }.apply { isDaemon = true; start() }
            }
        }
    }

    // ── emitFileByName — called from onFileComplete notification ──────────────

    private fun emitFileByName(ctx: Context, name: String) {
        val mime = guessMime(name)
        val fullPath = WATCH_DIRS.map { "$it/$name" }
            .firstOrNull { File(it).run { exists() && length() > 0 } }
            ?: "/storage/emulated/0/Download/$name"

        val file = File(fullPath)
        val uri  = copyToCache(ctx, fullPath, name)
        sendEvent("onFileReceived", mapOf(
            "name" to name, "uri" to uri,
            "size" to (if (file.exists()) file.length() else 0L),
            "type" to mime,
        ))
    }

    // ── File copy → app cache ─────────────────────────────────────────────────

    private fun copyToCache(ctx: Context, fullPath: String, name: String): String {
        val src  = File(fullPath)
        val dest = File(ctx.cacheDir, name)

        // 1. Direct copy (requires MANAGE_EXTERNAL_STORAGE on Android 11+)
        try {
            src.copyTo(dest, overwrite = true)
            if (dest.exists() && dest.length() > 0 && dest.length() == src.length())
                return "file://${dest.absolutePath}"
            dest.delete()
        } catch (_: Exception) {}

        // 2. MediaScannerConnection → ContentResolver (no special permission needed)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val resultUri = arrayOfNulls<Uri>(1)
            val latch = CountDownLatch(1)
            MediaScannerConnection.scanFile(ctx, arrayOf(fullPath), arrayOf(guessMime(name))) { _, uri ->
                resultUri[0] = uri; latch.countDown()
            }
            latch.await(5, TimeUnit.SECONDS)
            val scanned = resultUri[0]
            if (scanned != null) {
                try {
                    ctx.contentResolver.openInputStream(scanned)?.use { i -> dest.outputStream().use { o -> i.copyTo(o) } }
                    if (dest.exists() && dest.length() > 0) return "file://${dest.absolutePath}"
                } catch (_: Exception) {}
                return scanned.toString()
            }
        }

        return "file://$fullPath"
    }

    // ── OBEX header parser ────────────────────────────────────────────────────

    private fun parseObexHeaders(payload: ByteArray, onLength: ((Long) -> Unit)? = null, onItem: (String?, ByteArray?) -> Unit) {
        var i = 0
        while (i < payload.size) {
            val hid = payload[i].toInt() and 0xFF; i++
            when (hid shr 6) {
                0, 1 -> {
                    if (i + 1 >= payload.size) return
                    val hLen = ((payload[i].toInt() and 0xFF) shl 8) or (payload[i+1].toInt() and 0xFF)
                    val vLen = (hLen - 3).coerceAtLeast(0); i += 2
                    if (i + vLen > payload.size) return
                    val value = payload.copyOfRange(i, i + vLen); i += vLen
                    when (hid) {
                        0x01 -> { val n = runCatching { String(value, Charsets.UTF_16BE).trimEnd('\u0000') }.getOrDefault(""); if (n.isNotEmpty()) onItem(n, null) }
                        0x48, 0x49 -> onItem(null, value)
                    }
                }
                2 -> i += 1
                3 -> {
                    if (i + 4 > payload.size) return
                    if (hid == 0xC3) {
                        val len = ((payload[i].toLong() and 0xFF) shl 24) or ((payload[i+1].toLong() and 0xFF) shl 16) or ((payload[i+2].toLong() and 0xFF) shl 8) or (payload[i+3].toLong() and 0xFF)
                        onLength?.invoke(len)
                    }
                    i += 4
                }
            }
        }
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

    private fun saveAndEmit(fileName: String, data: ByteArray) {
        if (data.isEmpty() || fileName.isEmpty()) return
        val ctx  = appContext.reactContext ?: return
        val dest = File(ctx.cacheDir, fileName)
        runCatching { dest.writeBytes(data) }.onFailure { return }
        sendEvent("onFileReceived", mapOf(
            "name" to fileName, "uri" to "file://${dest.absolutePath}",
            "size" to dest.length(), "type" to guessMime(fileName),
        ))
    }

    private fun stopAll() {
        isServerRunning = false; waitingForAccept = false; obexReceiving = false
        acceptQueue.offer(false)
        BluetoothAcceptService.onIncoming     = null
        BluetoothAcceptService.onFileComplete  = null
        BluetoothAcceptService.clear()
        try { serverSocket?.close() } catch (_: Exception) {}
        serverThread?.interrupt(); serverThread = null; serverSocket = null
        for (obs in fileObservers) try { obs.stopWatching() } catch (_: Exception) {}
        fileObservers.clear(); emittedNames.clear()
        closeWriteLastMs.clear(); closeWriteMonitoring.clear()
        unregisterPairingAutoAccept()
    }

    private fun registerPairingAutoAccept() {
        try { registerPairingAutoAcceptUnsafe() } catch (_: Exception) { /* best-effort only */ }
    }

    private fun registerPairingAutoAcceptUnsafe() {
        unregisterPairingAutoAccept()
        val ctx = appContext.reactContext ?: return

        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                if (intent.action != BluetoothDevice.ACTION_PAIRING_REQUEST) return
                val device = intent.getParcelableExtra<BluetoothDevice>(BluetoothDevice.EXTRA_DEVICE) ?: return
                val variant = intent.getIntExtra(BluetoothDevice.EXTRA_PAIRING_VARIANT, BluetoothDevice.ERROR)
                try {
                    when (variant) {
                        BluetoothDevice.PAIRING_VARIANT_PIN ->
                            device.setPin("0000".toByteArray())
                        else ->
                            // Covers PAIRING_VARIANT_PASSKEY_CONFIRMATION / CONSENT — the
                            // common case for modern phones using Secure Simple Pairing.
                            device.setPairingConfirmation(true)
                    }
                    abortBroadcast()
                } catch (_: SecurityException) {
                    // BLUETOOTH_PRIVILEGED not actually granted on this build/device —
                    // fall through and let the normal system pairing dialog show, same
                    // as before this feature existed.
                } catch (_: Exception) { /* ignore — no worse than not having this receiver */ }
            }
        }
        pairingReceiver = receiver
        ContextCompat.registerReceiver(
            ctx, receiver, IntentFilter(BluetoothDevice.ACTION_PAIRING_REQUEST), RECEIVER_NOT_EXPORTED
        )
    }

    private fun unregisterPairingAutoAccept() {
        val receiver = pairingReceiver ?: return
        pairingReceiver = null
        try { appContext.reactContext?.unregisterReceiver(receiver) } catch (_: Exception) {}
    }

    private fun guessMime(name: String) = when {
        name.endsWith(".pdf",  true) -> "application/pdf"
        name.endsWith(".jpg",  true) || name.endsWith(".jpeg", true) -> "image/jpeg"
        name.endsWith(".png",  true) -> "image/png"
        name.endsWith(".doc",  true) -> "application/msword"
        name.endsWith(".docx", true) -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        else                         -> "application/octet-stream"
    }
}
