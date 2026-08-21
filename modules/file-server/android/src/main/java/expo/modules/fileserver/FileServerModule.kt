package expo.modules.fileserver

import android.content.Context
import android.graphics.Bitmap
import android.graphics.ImageFormat
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.media.ImageReader
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.wifi.WifiManager
import android.os.Build
import android.os.SystemClock
import android.util.Log
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.view.PixelCopy
import java.io.ByteArrayOutputStream
import androidx.core.content.ContextCompat
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.Promise
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.net.ServerSocket
import java.net.URLDecoder
import java.security.KeyStore
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLServerSocket
import javax.net.ssl.SSLServerSocketFactory

class FileServerModule : Module() {

    private val WIFI_TAG = "EPrintWifi"
    private val MAX_UPLOAD_BYTES = 100L * 1_048_576L // 100 MB — generous for a print job, protects against huge/accidental uploads

    @Volatile private var serverSocket: ServerSocket? = null
    @Volatile private var running = false
    @Volatile private var sessionToken = ""
    @Volatile private var wifiBindCallback: ConnectivityManager.NetworkCallback? = null

    // ── Admin HTTP server (remote dashboard, e.g. from admin's phone) ─────────
    // The socket thread blocks on a per-request latch while JS (which owns all
    // the actual pricing/voucher/transaction logic via src/database) computes
    // the response and calls back respondAdmin() — avoids duplicating any of
    // that logic natively.
    private class PendingAdminRequest {
        val latch = java.util.concurrent.CountDownLatch(1)
        var status = 500
        var contentType = "text/plain"
        var body = ""
    }
    @Volatile private var adminServerSocket: ServerSocket? = null
    @Volatile private var adminRunning = false
    private val pendingAdminRequests = java.util.concurrent.ConcurrentHashMap<String, PendingAdminRequest>()

    private var hotspotReservation: WifiManager.LocalOnlyHotspotReservation? = null
    private var smsReceiver: android.content.BroadcastReceiver? = null

    // ── Camera state ──────────────────────────────────────────────────────────
    private var cameraDevice: CameraDevice? = null
    private var captureSession: CameraCaptureSession? = null
    private var imageReader: ImageReader? = null
    private var cameraThread: HandlerThread? = null
    private var cameraHandler: Handler? = null
    @Volatile private var cameraRunning = false
    @Volatile private var latestJpeg: ByteArray? = null

    // MJPEG: each connected viewer gets a queue; frames are pushed on capture
    private val mjpegClients = java.util.concurrent.CopyOnWriteArrayList<java.util.concurrent.LinkedBlockingQueue<ByteArray>>()

    // Screen capture via PixelCopy (no permission needed — our own window)
    private val screenClients = java.util.concurrent.CopyOnWriteArrayList<java.util.concurrent.LinkedBlockingQueue<ByteArray>>()
    @Volatile private var screenCaptureRunning = false

    // ── Speaker output (admin speaks → plays on tablet) ───────────────────────
    private var audioTrack: AudioTrack? = null

    // ── Camera HTTP server (separate from file-upload server) ─────────────────
    @Volatile private var camServerSocket: ServerSocket? = null
    @Volatile private var camServerRunning = false
    // TLS mirror of the camera server, for remote (phone) access only — the
    // in-app WebView keeps using the plain camServerSocket above via
    // 127.0.0.1, since react-native-webview has no way to trust our
    // self-signed cert. A phone browser needs both the admin page AND this
    // to be HTTPS, or getUserMedia() (mic) is blocked and/or fetches to this
    // origin are blocked as mixed content once the admin page is HTTPS.
    @Volatile private var camServerSocketTls: ServerSocket? = null
    private val CAMERA_TLS_PORT = 8444

    // ── Self-signed TLS (local kiosk network only — see server_keystore.p12) ──
    private val KEYSTORE_PASSWORD = "eprintkiosk123".toCharArray()
    private fun buildSslServerSocketFactory(ctx: Context): SSLServerSocketFactory {
        val ks = KeyStore.getInstance("PKCS12")
        ctx.resources.openRawResource(R.raw.server_keystore).use { ins ->
            ks.load(ins, KEYSTORE_PASSWORD)
        }
        val kmf = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm())
        kmf.init(ks, KEYSTORE_PASSWORD)
        val sslContext = SSLContext.getInstance("TLS")
        sslContext.init(kmf.keyManagers, null, null)
        return sslContext.serverSocketFactory
    }

    override fun definition() = ModuleDefinition {
        Name("FileServer")
        Events("onFileReceived", "onProgress", "onError", "onRemotePrint", "onAdminRequest", "onSmsCommand")

        // ── Start HTTP server with session token ──────────────────────────
        AsyncFunction("start") { port: Int, token: String, promise: Promise ->
            sessionToken = token
            Thread {
                var started = false
                try {
                    running = false
                    try { serverSocket?.close() } catch (_: Exception) {}

                    serverSocket = ServerSocket(port)
                    running = true
                    started = true
                    promise.resolve(true)

                    while (running) {
                        val socket = try { serverSocket?.accept() }
                                     catch (_: Exception) { null } ?: continue
                        val ctx = appContext.reactContext
                        Thread { handleRequest(socket, ctx) }.start()
                    }
                } catch (e: Exception) {
                    if (!started) promise.reject("FS_ERR", e.message ?: "Failed to start server", e)
                    else sendEvent("onError", mapOf("message" to (e.message ?: "Server error")))
                }
            }.start()
        }

        // ── Stop HTTP server ──────────────────────────────────────────────
        AsyncFunction("stop") { promise: Promise ->
            running = false
            try { serverSocket?.close() } catch (_: Exception) {}
            serverSocket = null
            sessionToken = ""
            promise.resolve(true)
        }

        // ── Start Admin HTTP server (remote dashboard) ─────────────────────────
        AsyncFunction("startAdminServer") { port: Int, promise: Promise ->
            Thread {
                var started = false
                try {
                    adminRunning = false
                    try { adminServerSocket?.close() } catch (_: Exception) {}

                    // HTTPS (self-signed) — required so a phone browser treats this
                    // page as a secure origin, which is what unlocks getUserMedia()
                    // for the "Speak to Kiosk" mic feature. Plain HTTP silently
                    // blocks that browser API entirely on both Safari and Chrome.
                    val ctx = appContext.reactContext ?: throw Exception("No context")
                    val sslFactory = buildSslServerSocketFactory(ctx)

                    // Plain ServerSocket(port) doesn't set SO_REUSEADDR, so a rapid
                    // stop/start of the same port (every JS reload during dev calls
                    // this again) can transiently fail with EADDRINUSE while the OS
                    // still holds the previous binding — reusing the address, plus a
                    // short retry as a safety net, fixes it.
                    var lastBindError: Exception? = null
                    for (attempt in 1..10) {
                        var socket: ServerSocket? = null
                        try {
                            socket = sslFactory.createServerSocket()
                            socket.reuseAddress = true
                            socket.bind(java.net.InetSocketAddress(port))
                            adminServerSocket = socket
                            lastBindError = null
                            break
                        } catch (e: Exception) {
                            try { socket?.close() } catch (_: Exception) {}
                            lastBindError = e
                            Thread.sleep(200)
                        }
                    }
                    if (lastBindError != null) throw lastBindError

                    adminRunning = true
                    started = true
                    Log.d(WIFI_TAG, "AdminServer: bound to port $port")
                    promise.resolve(true)

                    while (adminRunning) {
                        val socket = try { adminServerSocket?.accept() }
                                     catch (_: Exception) { null } ?: continue
                        Log.d(WIFI_TAG, "AdminServer: accepted connection from ${socket.inetAddress}")
                        Thread { handleAdminRequest(socket) }.start()
                    }
                    Log.d(WIFI_TAG, "AdminServer: accept loop exited")
                } catch (e: Exception) {
                    Log.d(WIFI_TAG, "AdminServer: startAdminServer error: ${e.message}")
                    if (!started) promise.reject("FS_ERR", e.message ?: "Failed to start admin server", e)
                }
            }.start()
        }

        AsyncFunction("stopAdminServer") { promise: Promise ->
            adminRunning = false
            try { adminServerSocket?.close() } catch (_: Exception) {}
            adminServerSocket = null
            pendingAdminRequests.clear()
            promise.resolve(true)
        }

        // JS calls this once it has computed the response for a given onAdminRequest event.
        AsyncFunction("respondAdmin") { requestId: String, status: Int, contentType: String, body: String, promise: Promise ->
            val pending = pendingAdminRequests[requestId]
            Log.d(WIFI_TAG, "AdminServer: respondAdmin($requestId, $status) pendingFound=${pending != null}")
            if (pending != null) {
                pending.status = status
                pending.contentType = contentType
                pending.body = body
                pending.latch.countDown()
            }
            promise.resolve(true)
        }

        // ── Start local-only hotspot ──────────────────────────────────────────
        AsyncFunction("startHotspot") { promise: Promise ->
            try {
                val ctx = appContext.reactContext ?: throw Exception("No context")
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O)
                    throw Exception("Local hotspot requires Android 8+")

                val wm = ctx.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
                    ?: throw Exception("WiFi service unavailable")

                try { hotspotReservation?.close() } catch (_: Exception) {}
                hotspotReservation = null

                val hotspotPass = generatePassword()

                // The QR-upload HTTP server (JS starts it right after this call
                // resolves) needs to reach phones on the hotspot's own AP subnet
                // (e.g. 192.168.49.x) — a subnet the process-wide WiFi binding
                // from bindWifiForLocalTraffic() knows nothing about, since that
                // pins every socket's routing to the *station* WiFi network
                // object, not the AP interface the hotspot brings up. Release the
                // binding while the hotspot is active so normal system routing
                // (which does have a direct route to the AP subnet) handles the
                // upload server's traffic; stopHotspot() re-establishes it for
                // printer/ESP32 traffic once the hotspot goes away.
                val cmForRelease = ctx.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
                releaseWifiBinding(cmForRelease)

                val callback = object : WifiManager.LocalOnlyHotspotCallback() {
                    override fun onStarted(reservation: WifiManager.LocalOnlyHotspotReservation) {
                        hotspotReservation = reservation

                        // Read back what Android actually used
                        val ssid: String
                        val pass: String
                        if (Build.VERSION.SDK_INT >= 33) {
                            val soft = reservation.softApConfiguration
                            ssid = soft.ssid ?: "EPrint-Hotspot"
                            pass = soft.passphrase ?: hotspotPass
                        } else {
                            @Suppress("DEPRECATION")
                            val cfg = reservation.wifiConfiguration
                            ssid = cfg?.SSID?.trim('"') ?: "EPrint-Hotspot"
                            pass = cfg?.preSharedKey?.trim('"') ?: hotspotPass
                        }

                        Thread {
                            Thread.sleep(1000) // wait for interface to come up
                            val ip = getHotspotIp()
                            promise.resolve(mapOf("ssid" to ssid, "password" to pass, "ip" to ip))
                        }.start()
                    }

                    override fun onStopped() { hotspotReservation = null }

                    override fun onFailed(reason: Int) {
                        promise.reject("HOTSPOT_FAILED",
                            "Hotspot failed (reason $reason). Make sure WiFi is enabled.", null)
                    }
                }

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    startHotspotWithConfig(wm, "Eprint", hotspotPass, callback)
                } else {
                    wm.startLocalOnlyHotspot(callback, Handler(Looper.getMainLooper()))
                }

            } catch (e: Exception) {
                promise.reject("HOTSPOT_ERR", e.message ?: "Hotspot error", e)
            }
        }

        // ── Stop local-only hotspot ───────────────────────────────────────
        // Closing the reservation alone leaves WiFi reconnection to Android's
        // passive auto-reconnect, which on some OEM WiFi stacks can take 30s+
        // — too slow for the ESP32 cash acceptor to come back online. We nudge
        // a reconnect in the background, but this must NEVER make the caller wait —
        // an earlier version blocked this promise on onAvailable/a timeout, and
        // if anything in that chain misbehaved on-device, the promise never
        // settled, which hung the Back button on the QR screen indefinitely.
        // The reconnect nudge below is fire-and-forget: stopHotspot() always
        // resolves immediately, and the NetworkCallback just logs what happens
        // in the background for diagnostics.
        AsyncFunction("stopHotspot") { promise: Promise ->
            val t0 = SystemClock.elapsedRealtime()
            fun elapsed() = SystemClock.elapsedRealtime() - t0

            try { hotspotReservation?.close() } catch (e: Exception) { Log.w(WIFI_TAG, "reservation.close() threw", e) }
            hotspotReservation = null
            Log.d(WIFI_TAG, "[+${elapsed()}ms] hotspot reservation closed")

            val ctx = appContext.reactContext
            val cm = ctx?.applicationContext?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            val wm = ctx?.applicationContext?.getSystemService(Context.WIFI_SERVICE) as? WifiManager

            // NOTE: WifiManager.reconnect() is a documented no-op for non-privileged
            // apps on Android 10+ — kept as a harmless best-effort nudge on older
            // devices, but requestNetwork() below is the mechanism that actually
            // works on modern Android.
            @Suppress("DEPRECATION")
            try {
                val ok = wm?.reconnect()
                Log.d(WIFI_TAG, "[+${elapsed()}ms] wm.reconnect() -> $ok")
            } catch (e: Exception) {
                Log.w(WIFI_TAG, "wm.reconnect() threw", e)
            }

            if (cm != null) {
                try {
                    // No NET_CAPABILITY_INTERNET requirement — this network is a
                    // local kiosk LAN (printer/scanner/ESP32), which may fail or
                    // delay Android's internet-validation probe indefinitely.
                    val request = NetworkRequest.Builder()
                        .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                        .build()

                    val callback = object : ConnectivityManager.NetworkCallback() {
                        override fun onAvailable(network: Network) {
                            Log.d(WIFI_TAG, "[+${elapsed()}ms] onAvailable network=$network")
                            try { cm.unregisterNetworkCallback(this) } catch (_: Exception) {}
                        }
                        override fun onLosing(network: Network, maxMsToLive: Int) {
                            Log.d(WIFI_TAG, "[+${elapsed()}ms] onLosing network=$network in ${maxMsToLive}ms")
                        }
                        override fun onLost(network: Network) {
                            Log.d(WIFI_TAG, "[+${elapsed()}ms] onLost network=$network")
                        }
                        // requestNetwork auto-unregisters the callback once this fires —
                        // no separate cleanup needed.
                        override fun onUnavailable() {
                            Log.w(WIFI_TAG, "[+${elapsed()}ms] onUnavailable — system gave up satisfying the request")
                        }
                    }

                    cm.requestNetwork(request, callback, 15000)
                    Log.d(WIFI_TAG, "[+${elapsed()}ms] requestNetwork issued (background, not awaited)")
                } catch (e: Exception) {
                    Log.e(WIFI_TAG, "requestNetwork() threw", e)
                }
                // Re-pin the process to WiFi for printer/ESP32 traffic now that
                // the hotspot (and its AP subnet) is going away — mirrors
                // bindWifiForLocalTraffic()'s own binding logic so this stays
                // correct even if Tailscale is the OS default network.
                establishWifiBinding(cm)
            } else {
                Log.w(WIFI_TAG, "no ConnectivityManager — skipping reconnect nudge")
            }

            promise.resolve(true)
        }

        // ── Keep local-device traffic (printer, ESP32 cash acceptor) on WiFi ──
        // An always-on VPN (Tailscale, set to route all traffic) becomes the
        // OS's default network the instant it connects — after that, every
        // *new* outbound connection this app makes, including ones aimed at a
        // printer/ESP32 on the local LAN, goes out over the VPN tunnel instead
        // of WiFi and times out, since those devices aren't reachable through
        // Tailscale. bindProcessToNetwork() overrides the process-wide default
        // for new outbound connections/DNS only — it has no effect on already-
        // listening inbound sockets, so the admin HTTPS server stays reachable
        // over Tailscale exactly as before. A persistent NetworkCallback keeps
        // the binding correct across WiFi drops/reconnects/hotspot switches
        // without needing JS to call this again. Idempotent — safe to call
        // more than once (e.g. every app boot).
        AsyncFunction("bindWifiForLocalTraffic") { promise: Promise ->
            try {
                val ctx = appContext.reactContext ?: throw Exception("No context")
                val cm = ctx.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
                establishWifiBinding(cm)
                promise.resolve(true)
            } catch (e: Exception) {
                Log.e(WIFI_TAG, "bindWifiForLocalTraffic failed", e)
                promise.resolve(false)
            }
        }

        // ── Suggest the kiosk's known WiFi network for auto-reconnect ─────────
        // requestNetwork() in establishWifiBinding() already nudges Android to
        // keep retrying *whatever* WiFi network is already saved on the device
        // (see project_wifi_auto_reconnect memory) — that's generic and works
        // for any saved network. This goes one step further for the specific
        // kiosk network: WifiNetworkSuggestion (Android 10+) tells the OS "this
        // exact SSID+password is a network you should prefer/auto-join", which
        // reinforces autojoin priority for it specifically. Non-privileged apps
        // (this one isn't Device Owner — see project_mobilock_pro_device_owner)
        // still can't force an *instant* silent connection; the OS's own
        // background scan cadence still applies, so this doesn't beat the
        // ~60-70s already verified — it just biases the OS toward this network
        // over any other candidate. Idempotent — safe to call every boot; a
        // stale suggestion for the same SSID is removed and replaced first.
        AsyncFunction("suggestWifiNetwork") { ssid: String, password: String, promise: Promise ->
            try {
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
                    promise.resolve(false); return@AsyncFunction
                }
                val ctx = appContext.reactContext ?: throw Exception("No context")
                val wm = ctx.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager

                val suggestion = android.net.wifi.WifiNetworkSuggestion.Builder()
                    .setSsid(ssid)
                    .setWpa2Passphrase(password)
                    .build()

                // Clear any previous suggestion(s) from this app first — addNetworkSuggestions
                // treats a re-add of an equal suggestion as a no-op rather than an update, so
                // this is how a changed password actually takes effect on a re-save.
                try { wm.removeNetworkSuggestions(emptyList()) } catch (_: Exception) {}

                val status = wm.addNetworkSuggestions(listOf(suggestion))
                Log.d(WIFI_TAG, "suggestWifiNetwork: addNetworkSuggestions status=$status for ssid=$ssid")
                promise.resolve(status == WifiManager.STATUS_NETWORK_SUGGESTIONS_SUCCESS)
            } catch (e: Exception) {
                Log.e(WIFI_TAG, "suggestWifiNetwork failed", e)
                promise.resolve(false)
            }
        }

        // ── Start MJPEG camera server ─────────────────────────────────────
        // Opens Camera2 with a repeating request and streams live MJPEG to
        // any browser on the same network at http://[tablet-ip]:[port]/cam
        AsyncFunction("startCameraServer") { port: Int, promise: Promise ->
            val ctx = appContext.reactContext
            if (ctx == null) { promise.reject("CAM_ERR", "No context", null); return@AsyncFunction }
            // The camera can fail at several independent points below (open,
            // configure session, start repeating request, start HTTP server) —
            // without this guard, a failure path that only logs and returns
            // (rather than resolving/rejecting) left the JS caller's await
            // hanging forever with no error ever surfaced.
            val promiseSettled = java.util.concurrent.atomic.AtomicBoolean(false)
            fun resolveOnce(value: Boolean) {
                if (promiseSettled.compareAndSet(false, true)) promise.resolve(value)
            }
            fun rejectOnce(code: String, msg: String, e: Exception?) {
                if (promiseSettled.compareAndSet(false, true)) promise.reject(code, msg, e)
            }
            try {
                camServerRunning = false
                try { camServerSocket?.close() } catch (_: Exception) {}
                try { camServerSocketTls?.close() } catch (_: Exception) {}
                stopCameraInternal()
                mjpegClients.clear()

                cameraThread = HandlerThread("CameraCapture").also { it.start() }
                cameraHandler = Handler(cameraThread!!.looper)

                val manager = ctx.getSystemService(Context.CAMERA_SERVICE) as CameraManager

                // Use front-facing camera (to see the kiosk user)
                val cameraId = manager.cameraIdList.firstOrNull { id ->
                    try {
                        manager.getCameraCharacteristics(id)
                            .get(android.hardware.camera2.CameraCharacteristics.LENS_FACING) ==
                            android.hardware.camera2.CameraCharacteristics.LENS_FACING_FRONT
                    } catch (_: Exception) { false }
                } ?: manager.cameraIdList.firstOrNull { id ->
                    // Some tablets label front cam differently — fall back to first available
                    try { manager.getCameraCharacteristics(id); true } catch (_: Exception) { false }
                } ?: throw Exception("No camera found on this device")

                Log.d(WIFI_TAG, "Cam: selected cameraId=$cameraId")
                var frameCount = 0
                imageReader = ImageReader.newInstance(640, 480, ImageFormat.JPEG, 3)
                imageReader!!.setOnImageAvailableListener({ reader ->
                    val image = reader.acquireLatestImage() ?: return@setOnImageAvailableListener
                    try {
                        val buf = image.planes[0].buffer
                        val jpegBytes = ByteArray(buf.remaining()).also { buf.get(it) }
                        latestJpeg = jpegBytes
                        frameCount++
                        if (frameCount == 1 || frameCount % 60 == 0) {
                            Log.d(WIFI_TAG, "Cam: frame #$frameCount, ${jpegBytes.size} bytes, viewers=${mjpegClients.size}")
                        }
                        // Build MJPEG frame
                        val header = "--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpegBytes.size}\r\n\r\n"
                        val frame = header.toByteArray(Charsets.US_ASCII) + jpegBytes + "\r\n".toByteArray()
                        // Push to all connected viewers (non-blocking, drops if viewer is slow)
                        for (queue in mjpegClients) { queue.offer(frame) }
                    } finally { image.close() }
                }, cameraHandler)

                manager.openCamera(cameraId, object : CameraDevice.StateCallback() {
                    override fun onOpened(cam: CameraDevice) {
                        Log.d(WIFI_TAG, "Cam: onOpened")
                        cameraDevice = cam
                        val reader = imageReader
                        if (reader == null) {
                            cam.close(); cameraDevice = null
                            rejectOnce("CAM_ERR", "Camera closed before it could be configured", null)
                            return
                        }
                        val surface = reader.surface
                        try {
                            cam.createCaptureSession(listOf(surface), object : CameraCaptureSession.StateCallback() {
                                override fun onConfigured(session: CameraCaptureSession) {
                                    Log.d(WIFI_TAG, "Cam: onConfigured")
                                    // Camera may have been closed between onOpened and onConfigured
                                    if (imageReader == null || cameraDevice == null) {
                                        try { session.close() } catch (_: Exception) {}
                                        return
                                    }
                                    captureSession = session
                                    cameraRunning = true
                                    try {
                                        val req = cam.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW).apply {
                                            addTarget(surface)
                                            set(CaptureRequest.CONTROL_MODE, CaptureRequest.CONTROL_MODE_AUTO)
                                            set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE)
                                        }.build()
                                        // Repeating request = continuous live stream
                                        session.setRepeatingRequest(req, null, cameraHandler)
                                        Log.d(WIFI_TAG, "Cam: setRepeatingRequest issued")
                                    } catch (e: Exception) {
                                        Log.w(WIFI_TAG, "Cam: setRepeatingRequest failed: ${e.javaClass.simpleName}: ${e.message}")
                                        rejectOnce("CAM_ERR", e.message ?: "Failed to start camera capture", e)
                                        return
                                    }

                                    // Start screen capture loop (PixelCopy, API 26+)
                                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                                        screenCaptureRunning = true
                                        startScreenCaptureLoop()
                                    }

                                    // Init AudioTrack for speaker output (admin → tablet intercom)
                                    try {
                                        val sr = 16000
                                        val minBuf = AudioTrack.getMinBufferSize(sr, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
                                        audioTrack = AudioTrack(
                                            AudioAttributes.Builder()
                                                .setUsage(AudioAttributes.USAGE_MEDIA)
                                                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                                                .build(),
                                            AudioFormat.Builder()
                                                .setSampleRate(sr)
                                                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                                                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                                                .build(),
                                            minBuf * 4,
                                            AudioTrack.MODE_STREAM,
                                            AudioManager.AUDIO_SESSION_ID_GENERATE
                                        )
                                        audioTrack?.play()
                                    } catch (_: Exception) {}

                                    // Start HTTP server — plain, used internally (127.0.0.1) by
                                    // the in-app WebView, which can't trust our self-signed cert.
                                    Thread {
                                        try {
                                            camServerSocket = ServerSocket(port)
                                            camServerRunning = true
                                            resolveOnce(true)
                                            while (camServerRunning) {
                                                val sock = try { camServerSocket?.accept() }
                                                           catch (_: Exception) { null } ?: continue
                                                Thread { handleCamRequest(sock) }.start()
                                            }
                                        } catch (e: Exception) {
                                            if (camServerRunning) rejectOnce("CAM_ERR", e.message ?: "Server error", e)
                                        }
                                    }.start()

                                    // HTTPS mirror — for remote phone access only (matches the
                                    // HTTPS admin page, avoids mixed-content blocking and lets
                                    // the mic feature work). Best-effort: the plain listener
                                    // above already resolved the promise, so a failure here
                                    // just means no remote camera/mic, not a broken kiosk.
                                    Thread {
                                        try {
                                            val sslCtx = appContext.reactContext
                                            if (sslCtx != null) {
                                                val tlsSocket = buildSslServerSocketFactory(sslCtx)
                                                    .createServerSocket(CAMERA_TLS_PORT) as SSLServerSocket
                                                camServerSocketTls = tlsSocket
                                                while (camServerRunning) {
                                                    val sock = try { tlsSocket.accept() }
                                                               catch (_: Exception) { null } ?: continue
                                                    Thread { handleCamRequest(sock) }.start()
                                                }
                                            }
                                        } catch (e: Exception) {
                                            Log.w(WIFI_TAG, "Cam: TLS listener failed to start: ${e.message}")
                                        }
                                    }.start()
                                }
                                override fun onConfigureFailed(s: CameraCaptureSession) {
                                    Log.w(WIFI_TAG, "Cam: onConfigureFailed")
                                    rejectOnce("CAM_ERR", "Camera session configure failed", null)
                                }
                            }, cameraHandler)
                        } catch (e: Exception) {
                            Log.w(WIFI_TAG, "Cam: createCaptureSession threw: ${e.javaClass.simpleName}: ${e.message}")
                            rejectOnce("CAM_ERR", e.message ?: "Failed to configure camera session", e)
                        }
                    }
                    override fun onDisconnected(cam: CameraDevice) {
                        Log.w(WIFI_TAG, "Cam: onDisconnected")
                        cam.close(); cameraDevice = null
                        rejectOnce("CAM_ERR", "Camera disconnected", null)
                    }
                    override fun onError(cam: CameraDevice, err: Int) {
                        Log.w(WIFI_TAG, "Cam: onError code=$err")
                        cam.close(); cameraDevice = null
                        rejectOnce("CAM_ERR", "Camera error code $err", null)
                    }
                }, cameraHandler)
            } catch (e: Exception) {
                rejectOnce("CAM_ERR", e.message ?: "Failed to start camera server", e)
            }
        }

        // ── Stop MJPEG camera server ──────────────────────────────────────
        AsyncFunction("stopCameraServer") { promise: Promise ->
            camServerRunning = false
            screenCaptureRunning = false
            try { camServerSocket?.close() } catch (_: Exception) {}
            camServerSocket = null
            try { camServerSocketTls?.close() } catch (_: Exception) {}
            camServerSocketTls = null
            stopCameraInternal()
            mjpegClients.clear()
            screenClients.clear()
            promise.resolve(true)
        }

        // ── Take a single 2x2 photo (no HTTP server needed) ──────────────
        // Opens front camera, waits for one JPEG frame, saves to cache, closes camera.
        // Returns file:// URI of the saved JPEG.
        AsyncFunction("takePhoto") { promise: Promise ->
            val ctx = appContext.reactContext
            if (ctx == null) { promise.reject("CAM_ERR", "No context", null); return@AsyncFunction }
            val photoThread = HandlerThread("PhotoCapture").also { it.start() }
            val photoHandler = Handler(photoThread.looper)
            try {
                val manager = ctx.getSystemService(Context.CAMERA_SERVICE) as CameraManager
                val cameraId = manager.cameraIdList.firstOrNull { id ->
                    try {
                        manager.getCameraCharacteristics(id)
                            .get(android.hardware.camera2.CameraCharacteristics.LENS_FACING) ==
                            android.hardware.camera2.CameraCharacteristics.LENS_FACING_FRONT
                    } catch (_: Exception) { false }
                } ?: manager.cameraIdList.firstOrNull()
                ?: run { promise.reject("CAM_ERR", "No camera found", null); photoThread.quitSafely(); return@AsyncFunction }

                val reader = ImageReader.newInstance(1280, 960, ImageFormat.JPEG, 2)
                var resolved = false

                reader.setOnImageAvailableListener({ r ->
                    if (resolved) return@setOnImageAvailableListener
                    val image = r.acquireLatestImage() ?: return@setOnImageAvailableListener
                    try {
                        resolved = true
                        val buf = image.planes[0].buffer
                        val bytes = ByteArray(buf.remaining()).also { buf.get(it) }
                        val file = java.io.File(ctx.cacheDir, "photo2x2_${System.currentTimeMillis()}.jpg")
                        file.writeBytes(bytes)
                        promise.resolve("file://${file.absolutePath}")
                    } catch (e: Exception) {
                        promise.reject("CAM_ERR", e.message ?: "Save failed", e)
                    } finally {
                        image.close()
                        r.close()
                        photoThread.quitSafely()
                    }
                }, photoHandler)

                manager.openCamera(cameraId, object : CameraDevice.StateCallback() {
                    override fun onOpened(cam: CameraDevice) {
                        val surface = reader.surface
                        try {
                            cam.createCaptureSession(listOf(surface), object : CameraCaptureSession.StateCallback() {
                                override fun onConfigured(session: CameraCaptureSession) {
                                    try {
                                        // Brief preview request so AE/AF can settle, then capture
                                        val previewReq = cam.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW).apply {
                                            addTarget(surface)
                                            set(CaptureRequest.CONTROL_MODE, CaptureRequest.CONTROL_MODE_AUTO)
                                            set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE)
                                            set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON)
                                        }.build()
                                        session.setRepeatingRequest(previewReq, null, photoHandler)
                                        // After 1.2s capture a still
                                        photoHandler.postDelayed({
                                            try {
                                                session.stopRepeating()
                                                val stillReq = cam.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE).apply {
                                                    addTarget(surface)
                                                    set(CaptureRequest.CONTROL_MODE, CaptureRequest.CONTROL_MODE_AUTO)
                                                    set(CaptureRequest.JPEG_QUALITY, 92.toByte())
                                                }.build()
                                                session.capture(stillReq, object : android.hardware.camera2.CameraCaptureSession.CaptureCallback() {
                                                    override fun onCaptureCompleted(s: CameraCaptureSession, r: CaptureRequest, result: android.hardware.camera2.TotalCaptureResult) {
                                                        // Image will arrive via ImageAvailableListener
                                                        photoHandler.postDelayed({ try { cam.close() } catch (_: Exception) {} }, 500)
                                                    }
                                                }, photoHandler)
                                            } catch (e: Exception) {
                                                if (!resolved) promise.reject("CAM_ERR", e.message ?: "Capture failed", e)
                                                try { cam.close() } catch (_: Exception) {}
                                                photoThread.quitSafely()
                                            }
                                        }, 1200)
                                    } catch (e: Exception) {
                                        if (!resolved) promise.reject("CAM_ERR", e.message ?: "Session error", e)
                                        try { cam.close() } catch (_: Exception) {}
                                        photoThread.quitSafely()
                                    }
                                }
                                override fun onConfigureFailed(s: CameraCaptureSession) {
                                    if (!resolved) promise.reject("CAM_ERR", "Session configure failed", null)
                                    try { cam.close() } catch (_: Exception) {}
                                    photoThread.quitSafely()
                                }
                            }, photoHandler)
                        } catch (e: Exception) {
                            if (!resolved) promise.reject("CAM_ERR", e.message ?: "Open error", e)
                            try { cam.close() } catch (_: Exception) {}
                            photoThread.quitSafely()
                        }
                    }
                    override fun onDisconnected(cam: CameraDevice) {
                        if (!resolved) promise.reject("CAM_ERR", "Camera disconnected", null)
                        cam.close(); photoThread.quitSafely()
                    }
                    override fun onError(cam: CameraDevice, err: Int) {
                        if (!resolved) promise.reject("CAM_ERR", "Camera error $err", null)
                        cam.close(); photoThread.quitSafely()
                    }
                }, photoHandler)
            } catch (e: Exception) {
                promise.reject("CAM_ERR", e.message ?: "takePhoto failed", e)
                photoThread.quitSafely()
            }
        }

        // ── Get tablet's local IP ─────────────────────────────────────────
        AsyncFunction("getLocalIp") { promise: Promise ->
            try {
                // Try hotspot interface first
                val hotspotIp = getHotspotIp()
                if (hotspotIp != "0.0.0.0") { promise.resolve(hotspotIp); return@AsyncFunction }

                // Fall back to WiFi client IP
                val ctx = appContext.reactContext ?: throw Exception("No context")
                @Suppress("DEPRECATION")
                val wm = ctx.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
                val ip = wm?.connectionInfo?.ipAddress ?: 0
                val ipStr = if (ip != 0) {
                    "%d.%d.%d.%d".format(
                        ip and 0xff, (ip shr 8) and 0xff,
                        (ip shr 16) and 0xff, (ip shr 24) and 0xff,
                    )
                } else {
                    java.net.NetworkInterface.getNetworkInterfaces()
                        ?.asSequence()
                        ?.flatMap { it.inetAddresses.asSequence() }
                        ?.firstOrNull { !it.isLoopbackAddress && it is java.net.Inet4Address }
                        ?.hostAddress ?: "0.0.0.0"
                }
                promise.resolve(ipStr)
            } catch (e: Exception) {
                promise.resolve("0.0.0.0")
            }
        }

        // ── Get tablet's Tailscale IP (100.x.x.x), if the Tailscale app is
        // installed and connected — lets Remote Admin be reached from
        // anywhere with internet (e.g. the tablet on cellular data), not
        // just when the phone is on the same WiFi/hotspot.
        //
        // NOTE: this used to scan all interfaces for an IPv4 address in
        // Tailscale's CGNAT range (100.64.0.0/10) — but on carriers that also
        // use Carrier-Grade NAT in that exact RFC 6598 range for their own
        // cellular data (observed with a PH carrier: the phone's own LTE
        // interface got 100.106.34.198), that heuristic can pick the cellular
        // interface's address instead of Tailscale's. Ask ConnectivityManager
        // for the network actually tagged TRANSPORT_VPN instead — unambiguous
        // regardless of what address range the VPN or the carrier happen to use.
        AsyncFunction("getTailscaleIp") { promise: Promise ->
            try {
                val ctx = appContext.reactContext ?: throw Exception("No context")
                val cm = ctx.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
                val vpnNetwork = cm.allNetworks.firstOrNull { net ->
                    cm.getNetworkCapabilities(net)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true
                }
                val ip = vpnNetwork
                    ?.let { cm.getLinkProperties(it) }
                    ?.linkAddresses
                    ?.map { it.address }
                    ?.filterIsInstance<java.net.Inet4Address>()
                    ?.firstOrNull()
                    ?.hostAddress ?: "0.0.0.0"
                promise.resolve(ip)
            } catch (e: Exception) {
                promise.resolve("0.0.0.0")
            }
        }

        // ── SMS alerts (ESP32/printer/jam/low-ink notifications) ────────────
        AsyncFunction("sendSms") { phoneNumber: String, message: String, promise: Promise ->
            try {
                val ctx = appContext.reactContext ?: throw Exception("No context")
                if (ctx.checkSelfPermission(android.Manifest.permission.SEND_SMS)
                        != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                    promise.reject("SMS_ERR", "SEND_SMS permission not granted", null)
                    return@AsyncFunction
                }
                val smsManager = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    ctx.getSystemService(android.telephony.SmsManager::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    android.telephony.SmsManager.getDefault()
                }
                // Split automatically if the message is longer than one SMS segment (160 chars).
                val parts = smsManager.divideMessage(message)
                smsManager.sendMultipartTextMessage(phoneNumber, null, parts, null, null)
                Log.d(WIFI_TAG, "SMS sent to $phoneNumber: $message")
                promise.resolve(true)
            } catch (e: Exception) {
                Log.w(WIFI_TAG, "sendSms failed: ${e.javaClass.simpleName}: ${e.message}")
                promise.reject("SMS_ERR", e.message ?: "Failed to send SMS", e)
            }
        }

        // Listens for incoming SMS so staff can text the kiosk short commands
        // (SALES, INK LEVEL, REMOTE LINK, TAILSCALE) and get a reply back —
        // JS owns the actual command matching/reply text, this just forwards
        // raw messages.
        AsyncFunction("startSmsListener") { promise: Promise ->
            try {
                val ctx = appContext.reactContext ?: throw Exception("No context")
                if (smsReceiver != null) { promise.resolve(true); return@AsyncFunction }
                val receiver = object : android.content.BroadcastReceiver() {
                    override fun onReceive(context: Context, intent: android.content.Intent) {
                        try {
                            val messages = android.provider.Telephony.Sms.Intents.getMessagesFromIntent(intent)
                            if (messages.isNullOrEmpty()) { Log.d(WIFI_TAG, "SMS receiver: no messages in intent"); return }
                            val from = messages[0].originatingAddress
                            if (from == null) { Log.d(WIFI_TAG, "SMS receiver: no originatingAddress"); return }
                            val body = messages.joinToString("") { it.messageBody ?: "" }
                            Log.d(WIFI_TAG, "SMS receiver: got message from $from")
                            sendEvent("onSmsCommand", mapOf("from" to from, "body" to body))
                        } catch (e: Exception) {
                            Log.w(WIFI_TAG, "SMS receiver parse failed: ${e.message}")
                        }
                    }
                }
                // SMS_RECEIVED is a protected broadcast — only the system telephony
                // process can ever send it, so exporting the receiver doesn't open
                // it up to spoofing by other apps. Using RECEIVER_NOT_EXPORTED here
                // silently dropped the broadcast on-device, so this deliberately
                // does not follow the NOT_EXPORTED pattern used elsewhere in the app.
                ContextCompat.registerReceiver(
                    ctx, receiver,
                    android.content.IntentFilter("android.provider.Telephony.SMS_RECEIVED"),
                    ContextCompat.RECEIVER_EXPORTED,
                )
                smsReceiver = receiver
                Log.d(WIFI_TAG, "SMS receiver registered")
                promise.resolve(true)
            } catch (e: Exception) {
                Log.w(WIFI_TAG, "startSmsListener failed: ${e.message}")
                promise.reject("SMS_LISTEN_ERR", e.message ?: "Could not start SMS listener", e)
            }
        }
        AsyncFunction("stopSmsListener") { promise: Promise ->
            try {
                val ctx = appContext.reactContext
                if (smsReceiver != null && ctx != null) ctx.unregisterReceiver(smsReceiver)
            } catch (_: Exception) {}
            smsReceiver = null
            promise.resolve(true)
        }
    }

    // ── Start hotspot with custom SSID via reflection ───────────────────────
    // Compile-time proof this has to be reflection, not a direct call: with
    // a direct SoftApConfiguration.Builder().setSsid(...) and the 3-arg
    // wm.startLocalOnlyHotspot(config, executor, callback), Kotlin reports
    // "Unresolved reference 'setSsid'" and resolves startLocalOnlyHotspot to
    // only the legacy 2-arg overload — neither is in this project's
    // compile-time SDK stub, even though SoftApConfiguration itself is
    // (read via reservation.softApConfiguration below). Both exist at
    // runtime on real devices, so reflection is required to reach them.
    private fun startHotspotWithConfig(
        wm: WifiManager, ssid: String, pass: String,
        callback: WifiManager.LocalOnlyHotspotCallback
    ) {
        Log.d(WIFI_TAG, "startHotspotWithConfig: SDK=${Build.VERSION.SDK_INT} requestedSsid=$ssid")
        if (Build.VERSION.SDK_INT < 33) {
            Log.d(WIFI_TAG, "SDK < 33 — custom SSID not supported, using system-generated name")
            wm.startLocalOnlyHotspot(callback, Handler(Looper.getMainLooper()))
            return
        }
        try {
            val builderCls = Class.forName("android.net.wifi.SoftApConfiguration\$Builder")
            val builder = builderCls.getDeclaredConstructor().newInstance()
            builderCls.getMethod("setSsid", String::class.java).invoke(builder, ssid)
            builderCls.getMethod("setPassphrase", String::class.java, Int::class.javaPrimitiveType)
                .invoke(builder, pass, 1) // 1 = SECURITY_TYPE_WPA2_PSK (0=OPEN, 1=WPA2_PSK, 2=WPA3_SAE_TRANSITION, ...)
            val config = builderCls.getMethod("build").invoke(builder)

            val configCls   = Class.forName("android.net.wifi.SoftApConfiguration")
            val executorCls = java.util.concurrent.Executor::class.java
            val mainExecutor = java.util.concurrent.Executor { command ->
                Handler(Looper.getMainLooper()).post(command)
            }
            wm.javaClass
                .getMethod("startLocalOnlyHotspot", configCls, executorCls, WifiManager.LocalOnlyHotspotCallback::class.java)
                .invoke(wm, config, mainExecutor, callback)
            Log.d(WIFI_TAG, "Custom-SSID startLocalOnlyHotspot() call succeeded, waiting for onStarted callback")
        } catch (e: Exception) {
            val cause = (e as? java.lang.reflect.InvocationTargetException)?.targetException ?: e
            Log.d(WIFI_TAG, "Custom-SSID hotspot failed, falling back to system SSID: ${cause.javaClass.simpleName}: ${cause.message}")
            wm.startLocalOnlyHotspot(callback, Handler(Looper.getMainLooper()))
        }
    }

    // ── Process-wide WiFi network binding (see bindWifiForLocalTraffic) ───────
    // Shared by the boot-time bind, and by startHotspot()/stopHotspot() which
    // must release/restore it so the hotspot's own AP subnet stays reachable.
    private fun establishWifiBinding(cm: ConnectivityManager) {
        if (wifiBindCallback != null) return
        val request = NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
            .build()
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                try { cm.bindProcessToNetwork(network) } catch (e: Exception) { Log.w(WIFI_TAG, "bindProcessToNetwork failed", e) }
                Log.d(WIFI_TAG, "WiFi available -> process bound to it for local traffic")
            }
            override fun onLost(network: Network) {
                // No WiFi left to bind to — release the binding so the process
                // falls back to the system default (VPN/cellular). Nothing
                // reachable on a LAN we're no longer connected to anyway.
                try { cm.bindProcessToNetwork(null) } catch (_: Exception) {}
                Log.d(WIFI_TAG, "WiFi lost -> released process network binding")
            }
        }
        // requestNetwork() (not registerNetworkCallback()) is deliberate here:
        // registerNetworkCallback() only *listens* for WiFi state and never
        // prompts the OS to do anything — if the router gets power-cycled,
        // the tablet would just sit there "disconnected" forever, needing a
        // manual tap on the saved network in Android Settings to reconnect
        // (reported 2026-08-21). requestNetwork() actively tells Android
        // "keep a WiFi connection satisfied for as long as this is
        // registered," which drives its own auto-reconnect/autojoin logic to
        // keep retrying known networks in range instead of going idle after
        // a drop. This call is made once at app boot and left registered for
        // the app's entire lifetime (paired with releaseWifiBinding() only
        // around the hotspot's brief active window), so "always try to stay
        // on WiFi" holds continuously, not just right after a hotspot stops.
        cm.requestNetwork(request, callback)
        wifiBindCallback = callback
    }

    private fun releaseWifiBinding(cm: ConnectivityManager?) {
        wifiBindCallback?.let { try { cm?.unregisterNetworkCallback(it) } catch (_: Exception) {} }
        wifiBindCallback = null
        try { cm?.bindProcessToNetwork(null) } catch (_: Exception) {}
        Log.d(WIFI_TAG, "Released process WiFi binding (hotspot starting)")
    }

    // ── Find the hotspot gateway IP from active network interfaces ────────────
    private fun getHotspotIp(): String {
        return try {
            val all = java.net.NetworkInterface.getNetworkInterfaces()
                ?.asSequence()
                ?.filter { it.isUp && !it.isLoopback }
                ?.flatMap { iface -> iface.inetAddresses.asSequence().map { addr -> Pair(iface.name, addr) } }
                ?.filter { (_, addr) -> !addr.isLoopbackAddress && addr is java.net.Inet4Address }
                ?.toList() ?: emptyList()

            // Priority 1: known hotspot interface names
            all.firstOrNull { (name, _) ->
                name.startsWith("ap") || name.startsWith("swlan") ||
                name.startsWith("wigig") || name == "wlan1" || name == "wlan2"
            }?.second?.hostAddress

            // Priority 2: any 192.168.x.1 address (hotspot gateway pattern)
            ?: all.map { it.second.hostAddress ?: "" }
                  .firstOrNull { it.matches(Regex("""192\.168\.\d+\.1""")) }

            // Priority 3: any 192.168.x.x address that isn't the regular WiFi
            ?: all.map { it.second.hostAddress ?: "" }
                  .firstOrNull { it.startsWith("192.168.") }

            // Last resort: standard Android hotspot gateway
            ?: "192.168.49.1"

        } catch (_: Exception) { "192.168.49.1" }
    }

    // ── Handle one HTTP connection ────────────────────────────────────────────

    private fun handleRequest(socket: java.net.Socket, ctx: android.content.Context?) {
        try {
            socket.soTimeout = 30_000
            val inp = socket.inputStream
            val out = BufferedOutputStream(socket.outputStream)

            // Read request line
            val requestLine = readLine(inp).trim()
            if (requestLine.isEmpty()) return
            val parts  = requestLine.split(" ")
            val method = parts.getOrElse(0) { "GET" }.uppercase()
            val rawPath = parts.getOrElse(1) { "/" }

            // Parse path and query
            val qIdx  = rawPath.indexOf('?')
            val path  = if (qIdx >= 0) rawPath.substring(0, qIdx) else rawPath
            val query = if (qIdx >= 0) rawPath.substring(qIdx + 1) else ""
            val queryParams = query.split('&').associate {
                val kv = it.split('=', limit = 2)
                kv.getOrElse(0) { "" } to URLDecoder.decode(kv.getOrElse(1) { "" }, "UTF-8")
            }
            val requestToken = queryParams["t"] ?: ""

            // Read headers
            val headers = mutableMapOf<String, String>()
            while (true) {
                val line = readLine(inp).trim()
                if (line.isEmpty()) break
                val idx = line.indexOf(':')
                if (idx > 0) headers[line.substring(0, idx).trim().lowercase()] = line.substring(idx + 1).trim()
            }

            // Validate session token (OPTIONS preflight is exempt)
            val tokenOk = sessionToken.isEmpty() || requestToken == sessionToken

            when {
                method == "OPTIONS" -> writeResponse(out, 204, "", emptyMap(), null)

                !tokenOk -> {
                    val body = "<h2 style='font-family:sans-serif;padding:20px;color:#ef4444'>Session expired. Please scan the QR code again.</h2>"
                        .toByteArray(Charsets.UTF_8)
                    writeResponse(out, 403, "text/html; charset=utf-8", emptyMap(), body)
                }

                method == "GET" -> {
                    val html = buildUploadPage(sessionToken).toByteArray(Charsets.UTF_8)
                    writeResponse(out, 200, "text/html; charset=utf-8", emptyMap(), html)
                }

                method == "POST" -> {
                    val contentLength = headers["content-length"]?.toLongOrNull() ?: 0L
                    val rawName = (headers["x-filename"] ?: path.removePrefix("/upload/"))
                        .let { URLDecoder.decode(it, "UTF-8") }
                        .ifBlank { "file_${System.currentTimeMillis()}" }
                        .replace(Regex("[/\\\\:*?\"<>|]"), "_")

                    if (ctx == null) {
                        writeResponse(out, 500, "text/plain", emptyMap(), "Internal error".toByteArray())
                        return
                    }

                    if (contentLength > MAX_UPLOAD_BYTES) {
                        writeResponse(out, 413, "application/json", emptyMap(),
                            """{"ok":false,"message":"File is too large. Maximum size is ${MAX_UPLOAD_BYTES / 1_048_576}MB."}""".toByteArray(Charsets.UTF_8))
                        return
                    }

                    val outFile = File(ctx.cacheDir, rawName)
                    var received = 0L
                    val buf = ByteArray(16_384)

                    FileOutputStream(outFile).use { fos ->
                        while (true) {
                            val toRead = if (contentLength > 0L)
                                minOf(buf.size.toLong(), contentLength - received).toInt()
                            else buf.size
                            if (toRead <= 0) break
                            val n = inp.read(buf, 0, toRead)
                            if (n <= 0) break
                            fos.write(buf, 0, n)
                            received += n
                            sendEvent("onProgress", mapOf(
                                "received" to received, "total" to contentLength, "name" to rawName))
                            if (contentLength > 0L && received >= contentLength) break
                        }
                    }

                    sendEvent("onFileReceived", mapOf(
                        "name" to rawName, "uri" to "file://${outFile.absolutePath}",
                        "size" to received, "type" to guessMime(rawName),
                    ))
                    writeResponse(out, 200, "application/json", emptyMap(), """{"ok":true}""".toByteArray(Charsets.UTF_8))
                }

                else -> writeResponse(out, 404, "text/plain", emptyMap(), "Not Found".toByteArray())
            }
        } catch (e: Exception) {
            sendEvent("onError", mapOf("message" to (e.message ?: "Request error")))
        } finally {
            try { socket.shutdownOutput() } catch (_: Exception) {}
            try { socket.close() } catch (_: Exception) {}
        }
    }

    // ── Admin request handling ──────────────────────────────────────────────
    // Fully generic: parses the request, hands it to JS via onAdminRequest, and
    // blocks this thread until JS calls respondAdmin() with the computed
    // response (or times out). All pricing/voucher/transaction logic stays in
    // JS (src/database) — this is just a transport.
    private fun handleAdminRequest(socket: java.net.Socket) {
        var requestId: String? = null
        try {
            socket.soTimeout = 35_000
            val inp = socket.inputStream
            val out = BufferedOutputStream(socket.outputStream)

            val requestLine = readLine(inp).trim()
            if (requestLine.isEmpty()) return
            val parts  = requestLine.split(" ")
            val method = parts.getOrElse(0) { "GET" }.uppercase()
            val rawPath = parts.getOrElse(1) { "/" }
            val qIdx  = rawPath.indexOf('?')
            val path  = if (qIdx >= 0) rawPath.substring(0, qIdx) else rawPath
            val query = if (qIdx >= 0) rawPath.substring(qIdx + 1) else ""
            Log.d(WIFI_TAG, "AdminServer: parsed $method $path")

            val headers = mutableMapOf<String, String>()
            while (true) {
                val line = readLine(inp).trim()
                if (line.isEmpty()) break
                val idx = line.indexOf(':')
                if (idx > 0) headers[line.substring(0, idx).trim().lowercase()] = line.substring(idx + 1).trim()
            }

            if (method == "OPTIONS") {
                writeResponse(out, 204, "", emptyMap(), null)
                return
            }

            val contentLength = headers["content-length"]?.toIntOrNull() ?: 0
            var bodyStr = ""
            // 12MB cap — raised from 1MB to fit a base64-encoded PDF for the
            // remote-admin "Upload & Print" feature (base64 inflates size ~33%,
            // so this covers roughly a 9MB source file).
            if (contentLength in 1..(12 * 1024 * 1024)) {
                val data = ByteArray(contentLength)
                var read = 0
                while (read < contentLength) {
                    val n = inp.read(data, read, contentLength - read)
                    if (n <= 0) break
                    read += n
                }
                bodyStr = String(data, 0, read, Charsets.UTF_8)
            }
            Log.d(WIFI_TAG, "AdminServer: body read (${bodyStr.length} chars)")

            val id = java.util.UUID.randomUUID().toString()
            requestId = id
            val pending = PendingAdminRequest()
            pendingAdminRequests[id] = pending

            Log.d(WIFI_TAG, "AdminServer: emitting onAdminRequest id=$id")
            sendEvent("onAdminRequest", mapOf(
                "requestId" to id,
                "method" to method,
                "path" to path,
                "query" to query,
                "body" to bodyStr,
                "auth" to (headers["authorization"] ?: ""),
            ))

            val noCache = mapOf("Cache-Control" to "no-store")
            // 90s — long enough to cover the printer/ESP32 readiness check (whose
            // printer connect-timeout alone can take up to 10s on an unreachable
            // host) and the "Upload & Print" endpoint, which blocks until the
            // whole job (write-to-disk + IPP send, possibly several copies) finishes.
            val ok = pending.latch.await(90, java.util.concurrent.TimeUnit.SECONDS)
            Log.d(WIFI_TAG, "AdminServer: latch result for $id -> answered=$ok status=${pending.status}")
            if (!ok) {
                writeResponse(out, 504, "application/json", noCache, """{"ok":false,"message":"Timed out"}""".toByteArray(Charsets.UTF_8))
            } else {
                writeResponse(out, pending.status, pending.contentType, noCache, pending.body.toByteArray(Charsets.UTF_8))
            }
        } catch (e: Exception) {
            Log.d(WIFI_TAG, "AdminServer: handleAdminRequest exception: ${e.javaClass.simpleName}: ${e.message}")
        } finally {
            requestId?.let { pendingAdminRequests.remove(it) }
            try { socket.close() } catch (_: Exception) {}
        }
    }

    // ── Upload page HTML with session token baked in ──────────────────────────
    private fun buildUploadPage(token: String) = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>EPrint – Send File</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#e8eaf0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}
.card{background:#fff;border-radius:20px;padding:28px 24px;width:100%;max-width:420px;box-shadow:0 4px 32px rgba(26,42,108,0.13)}
.logo{display:flex;align-items:center;gap:6px;margin-bottom:4px}
.logo-e{font-size:28px;font-weight:900;color:#4a5fa8}
.logo-print{font-size:28px;font-weight:900;color:#f0b429}
.subtitle{font-size:12px;color:#6b7a99;margin-bottom:20px;font-weight:600;text-transform:uppercase;letter-spacing:1px}
.drop{border:2.5px dashed rgba(26,42,108,0.18);border-radius:14px;padding:28px 20px;text-align:center;cursor:pointer;transition:.2s;margin-bottom:14px;background:#f8f9ff}
.drop.over,.drop:hover{border-color:#1a2a6c;background:rgba(26,42,108,0.04)}
.drop-icon{font-size:40px;margin-bottom:8px}
.drop-name{color:#1a2a6c;font-weight:700;font-size:14px;margin-bottom:4px;word-break:break-all}
.drop-hint{color:#6b7a99;font-size:12px}
input[type=file]{display:none}
.btn{width:100%;padding:14px;background:#1a2a6c;color:#fff;border:none;border-radius:12px;font-size:15px;font-weight:700;cursor:pointer}
.btn:disabled{opacity:.45;cursor:not-allowed}
.prog-wrap{height:12px;background:rgba(26,42,108,0.1);border-radius:6px;overflow:hidden;margin:14px 0 6px;display:none}
.prog-fill{height:100%;background:linear-gradient(90deg,#1a2a6c,#f0b429);border-radius:6px;width:0;transition:width .15s}
.prog-label{font-size:12px;color:#6b7a99;text-align:center;margin-bottom:10px}
.msg{text-align:center;font-size:14px;padding:10px 0}
.ok{color:#22c55e;font-weight:700}
.err{color:#ef4444;font-weight:600}
.formats{display:flex;gap:6px;flex-wrap:wrap;justify-content:center;margin-top:16px}
.fmt{background:rgba(26,42,108,0.08);color:#1a2a6c;border-radius:6px;padding:3px 8px;font-size:11px;font-weight:700}
</style>
</head>
<body>
<div class="card">
  <div class="logo"><span class="logo-e">E</span><span class="logo-print">PRINT</span></div>
  <div class="subtitle">Kiosk File Upload</div>
  <div class="drop" id="drop" onclick="document.getElementById('fi').click()">
    <div class="drop-icon">📂</div>
    <div class="drop-name" id="dname">Tap to choose a file</div>
    <div class="drop-hint">or drag &amp; drop here</div>
  </div>
  <input type="file" id="fi" accept=".pdf,.jpg,.jpeg,.png,.doc,.docx" onchange="pick(this)">
  <div class="prog-wrap" id="pw"><div class="prog-fill" id="pf"></div></div>
  <div class="prog-label" id="pl"></div>
  <div class="msg" id="msg"></div>
  <div class="formats">
    <span class="fmt">PDF</span><span class="fmt">JPG</span>
    <span class="fmt">PNG</span><span class="fmt">DOC</span><span class="fmt">DOCX</span>
  </div>
</div>
<script>
var TOKEN='$token';
var MAX_BYTES=${MAX_UPLOAD_BYTES};
var file=null;
var drop=document.getElementById('drop');
drop.addEventListener('dragover',function(e){e.preventDefault();drop.classList.add('over')});
drop.addEventListener('dragleave',function(){drop.classList.remove('over')});
drop.addEventListener('drop',function(e){e.preventDefault();drop.classList.remove('over');setFile(e.dataTransfer.files[0])});
function pick(inp){if(inp.files[0])setFile(inp.files[0])}
function setFile(f){
  var msg=document.getElementById('msg');
  if(f.size>MAX_BYTES){
    document.getElementById('dname').textContent=f.name;
    msg.innerHTML='<span class="err">File is too large (max '+Math.round(MAX_BYTES/1048576)+'MB).</span>';
    return;
  }
  file=f;document.getElementById('dname').textContent=f.name;msg.textContent='';send();
}
function fmt(b){return b>1048576?(b/1048576).toFixed(1)+' MB':(b/1024).toFixed(0)+' KB'}
function send(){
  if(!file)return;
  var drop=document.getElementById('drop'),pw=document.getElementById('pw'),
      pf=document.getElementById('pf'),pl=document.getElementById('pl'),msg=document.getElementById('msg');
  drop.onclick=null;pw.style.display='block';msg.textContent='';
  var xhr=new XMLHttpRequest();
  xhr.open('POST','/upload/'+encodeURIComponent(file.name)+'?t='+TOKEN);
  xhr.setRequestHeader('Content-Type','application/octet-stream');
  xhr.setRequestHeader('X-Filename',encodeURIComponent(file.name));
  xhr.upload.onprogress=function(e){
    if(e.lengthComputable){var p=Math.round(e.loaded/e.total*100);pf.style.width=p+'%';pl.textContent=p+'%  –  '+fmt(e.loaded)+' / '+fmt(e.total);}
  };
  xhr.onload=function(){
    if(xhr.status===200){pf.style.width='100%';pl.textContent='100%';msg.innerHTML='<span class="ok">✓ File sent! Check the kiosk screen.</span>';}
    else{msg.innerHTML='<span class="err">Upload failed ('+xhr.status+'). Try again.</span>';drop.onclick=function(){document.getElementById('fi').click()};}
  };
  xhr.onerror=function(){msg.innerHTML='<span class="err">Connection error. Make sure you\'re on the kiosk WiFi.</span>';drop.onclick=function(){document.getElementById('fi').click()};};
  xhr.send(file);
}
</script>
</body>
</html>"""

    // ── Helpers ───────────────────────────────────────────────────────────────

    private fun generatePassword(): String {
        val chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
        val rng = java.security.SecureRandom()
        return (1..12).map { chars[rng.nextInt(chars.length)] }.joinToString("")
    }

    private fun readLine(inp: InputStream): String {
        val sb = StringBuilder()
        while (true) {
            val b = inp.read(); if (b == -1) break
            val c = b.toChar()
            if (c == '\n') { if (sb.endsWith('\r')) sb.deleteCharAt(sb.length - 1); break }
            sb.append(c)
        }
        return sb.toString()
    }

    private fun writeResponse(out: java.io.OutputStream, code: Int, contentType: String, extra: Map<String, String>, body: ByteArray?) {
        val status = when (code) { 200 -> "OK"; 204 -> "No Content"; 403 -> "Forbidden"; 404 -> "Not Found"; else -> "Error" }
        val sb = StringBuilder()
        sb.append("HTTP/1.1 $code $status\r\n")
        sb.append("Access-Control-Allow-Origin: *\r\n")
        sb.append("Access-Control-Allow-Headers: Content-Type, X-Filename, Authorization\r\n")
        sb.append("Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n")
        sb.append("Connection: close\r\n")
        if (contentType.isNotEmpty()) sb.append("Content-Type: $contentType\r\n")
        val bodyLen = body?.size ?: 0
        sb.append("Content-Length: $bodyLen\r\n")
        extra.forEach { (k, v) -> sb.append("$k: $v\r\n") }
        sb.append("\r\n")
        out.write(sb.toString().toByteArray(Charsets.US_ASCII))
        if (body != null && body.isNotEmpty()) out.write(body)
        out.flush()
    }

    private fun handleCamRequest(socket: java.net.Socket) {
        try {
            val inp = socket.inputStream
            val out = socket.outputStream
            val requestLine = readLine(inp).trim()

            // Parse headers
            val headers = mutableMapOf<String, String>()
            while (true) {
                val line = readLine(inp).trim()
                if (line.isEmpty()) break
                val idx = line.indexOf(':')
                if (idx > 0) headers[line.substring(0, idx).trim().lowercase()] = line.substring(idx + 1).trim()
            }
            val parts = requestLine.split(" ")
            val method = parts.getOrElse(0) { "GET" }.uppercase()
            val path = parts.getOrElse(1) { "/" }.substringBefore('?')

            when {
                path == "/stream" || path == "/screen" -> {
                    socket.soTimeout = 0
                    val header = "HTTP/1.1 200 OK\r\n" +
                        "Content-Type: multipart/x-mixed-replace; boundary=frame\r\n" +
                        "Cache-Control: no-cache\r\n" +
                        "Connection: keep-alive\r\n" +
                        "Access-Control-Allow-Origin: *\r\n\r\n"
                    out.write(header.toByteArray(Charsets.US_ASCII))
                    out.flush()

                    val queue = java.util.concurrent.LinkedBlockingQueue<ByteArray>(5)
                    val clients = if (path == "/stream") mjpegClients else screenClients
                    clients.add(queue)
                    try {
                        while (camServerRunning) {
                            val frame = queue.poll(2, java.util.concurrent.TimeUnit.SECONDS) ?: continue
                            out.write(frame)
                            out.flush()
                        }
                    } finally {
                        clients.remove(queue)
                    }
                }

                // ── Intercom: admin speaks → tablet plays ─────────────────────
                path == "/speak" && method == "OPTIONS" -> {
                    val resp = "HTTP/1.1 204 No Content\r\n" +
                        "Access-Control-Allow-Origin: *\r\n" +
                        "Access-Control-Allow-Methods: POST, OPTIONS\r\n" +
                        "Access-Control-Allow-Headers: Content-Type, Content-Length\r\n" +
                        "Content-Length: 0\r\nConnection: close\r\n\r\n"
                    out.write(resp.toByteArray(Charsets.US_ASCII))
                    out.flush()
                }

                path == "/speak" && method == "POST" -> {
                    val len = headers["content-length"]?.toIntOrNull() ?: 0
                    if (len in 1..131072) {
                        val data = ByteArray(len)
                        var read = 0
                        while (read < len) {
                            val n = inp.read(data, read, len - read)
                            if (n <= 0) break
                            read += n
                        }
                        // Write raw Int16 PCM to speaker (non-blocking)
                        audioTrack?.write(data, 0, read, AudioTrack.WRITE_NON_BLOCKING)
                    }
                    val resp = "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n" +
                        "Access-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n"
                    out.write(resp.toByteArray(Charsets.US_ASCII))
                    out.flush()
                }

                // ── Remote print: admin uploads file from Vercel ─────────────────
                // ── Tablet mic → browser (admin listens to kiosk) ────────────────
                path == "/mic" -> {
                    val ctx = appContext.reactContext
                    if (ctx == null || ctx.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)
                            != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                        val r = "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n"
                        out.write(r.toByteArray(Charsets.US_ASCII)); out.flush(); return
                    }
                    socket.soTimeout = 0
                    val header = "HTTP/1.1 200 OK\r\n" +
                        "Content-Type: audio/pcm\r\n" +
                        "Cache-Control: no-cache\r\n" +
                        "Connection: keep-alive\r\n" +
                        "Access-Control-Allow-Origin: *\r\n\r\n"
                    out.write(header.toByteArray(Charsets.US_ASCII))
                    out.flush()
                    val sr = 16000
                    val channelCfg = android.media.AudioFormat.CHANNEL_IN_MONO
                    val encoding  = android.media.AudioFormat.ENCODING_PCM_16BIT
                    val minBuf = android.media.AudioRecord.getMinBufferSize(sr, channelCfg, encoding)
                    val record = android.media.AudioRecord(
                        android.media.MediaRecorder.AudioSource.MIC, sr, channelCfg, encoding, minBuf * 4)
                    record.startRecording()
                    val buf = ByteArray(minBuf * 2)
                    try {
                        while (camServerRunning) {
                            val n = record.read(buf, 0, buf.size)
                            if (n > 0) { out.write(buf, 0, n); out.flush() }
                        }
                    } finally {
                        try { record.stop() } catch (_: Exception) {}
                        try { record.release() } catch (_: Exception) {}
                    }
                }

                path == "/print" && method == "OPTIONS" -> {
                    val resp = "HTTP/1.1 204 No Content\r\n" +
                        "Access-Control-Allow-Origin: *\r\n" +
                        "Access-Control-Allow-Methods: POST, OPTIONS\r\n" +
                        "Access-Control-Allow-Headers: Content-Type, Content-Length, X-Filename, X-Color, X-Copies, X-Orientation\r\n" +
                        "Content-Length: 0\r\nConnection: close\r\n\r\n"
                    out.write(resp.toByteArray(Charsets.US_ASCII))
                    out.flush()
                }

                path == "/print" && method == "POST" -> {
                    val len = headers["content-length"]?.toLongOrNull() ?: 0L
                    val rawName = (headers["x-filename"] ?: "remote_${System.currentTimeMillis()}.pdf")
                        .let { java.net.URLDecoder.decode(it, "UTF-8") }
                        .replace(Regex("[/\\\\:*?\"<>|]"), "_")
                    val ctx = appContext.reactContext
                    if (ctx == null) {
                        val r = "HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n"
                        out.write(r.toByteArray(Charsets.US_ASCII)); out.flush(); return
                    }
                    val outFile = java.io.File(ctx.cacheDir, rawName)
                    var received = 0L
                    val buf = ByteArray(16_384)
                    java.io.FileOutputStream(outFile).use { fos ->
                        while (true) {
                            val toRead = if (len > 0L) minOf(buf.size.toLong(), len - received).toInt() else buf.size
                            if (toRead <= 0) break
                            val n = inp.read(buf, 0, toRead)
                            if (n <= 0) break
                            fos.write(buf, 0, n)
                            received += n
                            if (len > 0L && received >= len) break
                        }
                    }
                    val color = headers["x-color"]?.lowercase() == "true"
                    val copies = headers["x-copies"]?.toIntOrNull()?.coerceIn(1, 99) ?: 1
                    val orientation = headers["x-orientation"] ?: "portrait"
                    sendEvent("onRemotePrint", mapOf(
                        "name" to rawName,
                        "uri" to "file://${outFile.absolutePath}",
                        "size" to received,
                        "type" to guessMime(rawName),
                        "color" to color,
                        "copies" to copies,
                        "orientation" to orientation,
                    ))
                    val body = "{\"ok\":true}".toByteArray(Charsets.UTF_8)
                    val r = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${body.size}\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n"
                    out.write(r.toByteArray(Charsets.US_ASCII))
                    out.write(body)
                    out.flush()
                }

                path == "/snapshot" -> {
                    val jpeg = latestJpeg
                    if (jpeg != null) {
                        val response = "HTTP/1.1 200 OK\r\nContent-Type: image/jpeg\r\n" +
                            "Content-Length: ${jpeg.size}\r\nCache-Control: no-store\r\n" +
                            "Access-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n"
                        out.write(response.toByteArray(Charsets.US_ASCII))
                        out.write(jpeg)
                        out.flush()
                    } else {
                        val resp = "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                        out.write(resp.toByteArray(Charsets.US_ASCII))
                        out.flush()
                    }
                }

                else -> {
                    // Serve the viewer page for /cam or any other path
                    val html = buildCameraPage().toByteArray(Charsets.UTF_8)
                    val response = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n" +
                        "Content-Length: ${html.size}\r\nConnection: close\r\n\r\n"
                    out.write(response.toByteArray(Charsets.US_ASCII))
                    out.write(html)
                    out.flush()
                }
            }
        } catch (_: Exception) {
        } finally {
            try { socket.close() } catch (_: Exception) {}
        }
    }

    @androidx.annotation.RequiresApi(Build.VERSION_CODES.O)
    private fun startScreenCaptureLoop() {
        val mainHandler = Handler(Looper.getMainLooper())
        val loop = object : Runnable {
            override fun run() {
                if (!screenCaptureRunning) return
                // Only capture when viewers are connected (saves CPU)
                if (screenClients.isEmpty()) { mainHandler.postDelayed(this, 500); return }
                val activity = appContext.currentActivity
                val window = activity?.window
                if (window == null) { mainHandler.postDelayed(this, 500); return }
                try {
                    val view = window.decorView
                    val w = view.width; val h = view.height
                    if (w <= 0 || h <= 0) { mainHandler.postDelayed(this, 500); return }
                    val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
                    PixelCopy.request(window, bitmap, { result ->
                        if (result == PixelCopy.SUCCESS && screenCaptureRunning) {
                            Thread {
                                try {
                                    val baos = ByteArrayOutputStream()
                                    bitmap.compress(Bitmap.CompressFormat.JPEG, 50, baos)
                                    val jpegBytes = baos.toByteArray()
                                    val hdr = "--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpegBytes.size}\r\n\r\n"
                                    val frame = hdr.toByteArray(Charsets.US_ASCII) + jpegBytes + "\r\n".toByteArray()
                                    for (q in screenClients) { q.offer(frame) }
                                } finally { bitmap.recycle() }
                            }.start()
                        } else { bitmap.recycle() }
                        if (screenCaptureRunning) mainHandler.postDelayed(this, 200)
                    }, mainHandler)
                } catch (_: Exception) { mainHandler.postDelayed(this, 500) }
            }
        }
        mainHandler.post(loop)
    }

    private fun stopCameraInternal() {
        cameraRunning = false
        screenCaptureRunning = false
        latestJpeg = null
        screenClients.clear()
        try { captureSession?.stopRepeating() } catch (_: Exception) {}
        try { captureSession?.close() }         catch (_: Exception) {}
        try { cameraDevice?.close() }           catch (_: Exception) {}
        try { imageReader?.close() }            catch (_: Exception) {}
        captureSession = null; cameraDevice = null; imageReader = null
        try { cameraThread?.quitSafely() } catch (_: Exception) {}
        cameraThread = null; cameraHandler = null
        try { audioTrack?.stop() }    catch (_: Exception) {}
        try { audioTrack?.release() } catch (_: Exception) {}
        audioTrack = null
    }

    private fun buildCameraPage() = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>EPrint – Live Monitor</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{background:#0a0a0a;color:#fff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;min-height:100vh;padding:16px;display:flex;flex-direction:column;gap:10px}
h1{font-size:12px;font-weight:600;color:#444;letter-spacing:2px;text-transform:uppercase;text-align:center}
.grid{display:grid;grid-template-columns:1fr 2fr;gap:12px;max-width:1200px;margin:0 auto;width:100%}
@media(max-width:700px){.grid{grid-template-columns:1fr}}
.panel{background:#111;border:1px solid #1e1e1e;border-radius:10px;overflow:hidden}
.label{padding:6px 10px;font-size:10px;color:#555;text-transform:uppercase;letter-spacing:1px;border-bottom:1px solid #1a1a1a}
img{width:100%;display:block;background:#0a0a0a;min-height:80px}
.footer{display:flex;align-items:center;justify-content:space-between;max-width:1200px;margin:0 auto;width:100%;gap:12px}
.badge{display:flex;align-items:center;gap:6px;font-size:10px;color:#333}
.dot{width:6px;height:6px;border-radius:50%;background:#22c55e;animation:pulse 1.5s infinite}
@keyframes pulse{0%,100%{opacity:1}50%{opacity:.2}}
#micBtn{padding:8px 20px;border-radius:20px;border:none;font-size:13px;font-weight:700;cursor:pointer;background:#1e3a8a;color:#fff;transition:.2s;letter-spacing:.3px}
#micBtn.active{background:#dc2626;animation:breathe 1s infinite}
@keyframes breathe{0%,100%{opacity:1}50%{opacity:.7}}
#micStatus{font-size:11px;color:#555;min-width:140px;text-align:right}
</style>
</head>
<body>
<h1>EPrint Kiosk — Live Monitor</h1>
<div class="grid">
  <div class="panel">
    <div class="label">📷 User Camera</div>
    <img src="/stream" alt="Camera loading...">
  </div>
  <div class="panel">
    <div class="label">🖥 Screen</div>
    <img src="/screen" alt="Screen loading...">
  </div>
</div>
<div class="footer">
  <div class="badge"><span class="dot"></span>Live MJPEG · auto-reconnects</div>
  <button id="micBtn" onclick="toggleMic()">🎤 Speak to Kiosk</button>
  <div id="micStatus"></div>
</div>
<script>
var micActive=false,micProc=null,micStream=null,micCtx=null;
async function toggleMic(){
  var btn=document.getElementById('micBtn'),st=document.getElementById('micStatus');
  if(micActive){
    stopMic();
    btn.textContent='🎤 Speak to Kiosk';btn.classList.remove('active');
    st.textContent='';micActive=false;return;
  }
  try{
    micStream=await navigator.mediaDevices.getUserMedia({audio:{sampleRate:16000,channelCount:1,echoCancellation:true,noiseSuppression:true}});
    micCtx=new(window.AudioContext||window.webkitAudioContext)({sampleRate:16000});
    var src=micCtx.createMediaStreamSource(micStream);
    micProc=micCtx.createScriptProcessor(4096,1,1);
    src.connect(micProc);micProc.connect(micCtx.destination);
    micProc.onaudioprocess=function(e){
      if(!micActive)return;
      var f32=e.inputBuffer.getChannelData(0);
      var i16=new Int16Array(f32.length);
      for(var i=0;i<f32.length;i++)i16[i]=Math.max(-32768,Math.min(32767,f32[i]*32768));
      fetch('/speak',{method:'POST',body:i16.buffer,headers:{'Content-Type':'application/octet-stream','Content-Length':String(i16.buffer.byteLength)}}).catch(function(){});
    };
    micActive=true;
    btn.textContent='🔴 Stop Speaking';btn.classList.add('active');
    st.textContent='Mic on — tablet speaker active';
  }catch(err){
    alert('Microphone error: '+err.message+'\n\nMake sure you allow microphone access in the browser.');
  }
}
function stopMic(){
  try{micProc&&micProc.disconnect();}catch(e){}
  try{micStream&&micStream.getTracks().forEach(function(t){t.stop();});}catch(e){}
  try{micCtx&&micCtx.close();}catch(e){}
  micProc=null;micStream=null;micCtx=null;
}
window.addEventListener('beforeunload',stopMic);
</script>
</body>
</html>"""

    private fun guessMime(name: String): String {
        val n = name.lowercase()
        return when {
            n.endsWith(".pdf")  -> "application/pdf"
            n.endsWith(".jpg") || n.endsWith(".jpeg") -> "image/jpeg"
            n.endsWith(".png")  -> "image/png"
            n.endsWith(".doc")  -> "application/msword"
            n.endsWith(".docx") -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            else                -> "application/octet-stream"
        }
    }
}
