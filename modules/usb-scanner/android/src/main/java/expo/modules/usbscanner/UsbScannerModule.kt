package expo.modules.usbscanner

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.hardware.usb.*
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.Promise
import java.io.File
import java.io.FileOutputStream
import java.security.SecureRandom
import java.security.cert.X509Certificate
import javax.net.ssl.*
import kotlin.math.roundToInt
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

private const val ACTION_USB_PERMISSION = "expo.modules.usbscanner.USB_PERMISSION"

// Epson USB vendor ID (all Epson devices)
private const val EPSON_VENDOR_ID = 0x04B8

class UsbScannerModule : Module() {

    // Remember the last job URL so we can clean it up on the next scan
    private var lastJobUrl: String? = null

    private var usbDevice: UsbDevice? = null
    private var usbConnection: UsbDeviceConnection? = null
    private var bulkIn: UsbEndpoint? = null
    private var bulkOut: UsbEndpoint? = null
    private var scanInterface: UsbInterface? = null
    private var permissionPromise: Promise? = null

    // ── ESCI command bytes ───────────────────────────────────────────────
    private val CMD_INIT        = byteArrayOf(0x1B, 0x40) // ESC @  Initialize
    private val CMD_GET_INFO    = byteArrayOf(0x1B, 0x49) // ESC I  Get scanner info
    private val CMD_START_SCAN  = byteArrayOf(0x1B, 0x47) // ESC G  Start scan
    private val CMD_ABORT       = byteArrayOf(0x1B, 0x44) // ESC D  Abort
    private val ACK             = 0x06.toByte()

    private val permissionReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (ACTION_USB_PERMISSION == intent.action) {
                val granted = intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false)
                permissionPromise?.resolve(granted)
                permissionPromise = null
                try { context.unregisterReceiver(this) } catch (_: Exception) {}
            }
        }
    }

    override fun definition() = ModuleDefinition {
        Name("UsbScanner")

        // ── findScanner ──────────────────────────────────────────────────
        AsyncFunction("findScanner") { promise: Promise ->
            try {
                val ctx = appContext.reactContext
                    ?: return@AsyncFunction promise.resolve(noResult("No context"))
                val usbManager = ctx.getSystemService(Context.USB_SERVICE) as? UsbManager
                    ?: return@AsyncFunction promise.resolve(noResult("USB service unavailable"))

                // Find Epson device — vendor ID 0x04B8
                val found = usbManager.deviceList.values.firstOrNull { device ->
                    device.vendorId == EPSON_VENDOR_ID && hasScannerInterface(device)
                }

                if (found != null) {
                    usbDevice = found
                    promise.resolve(mapOf(
                        "found"     to true,
                        "name"      to (found.productName ?: "Epson Scanner"),
                        "vendorId"  to found.vendorId,
                        "productId" to found.productId,
                        "message"   to ""
                    ))
                } else {
                    promise.resolve(noResult(
                        "No Epson scanner found. Check OTG cable and printer power.\n" +
                        "Make sure the Epson L6270 is on and connected via OTG."
                    ))
                }
            } catch (e: Exception) {
                promise.reject("SCANNER_FIND_ERROR", e.message ?: "Unknown error", e)
            }
        }

        // ── requestPermission ────────────────────────────────────────────
        AsyncFunction("requestPermission") { promise: Promise ->
            try {
                val ctx = appContext.reactContext
                    ?: return@AsyncFunction promise.resolve(false)
                val device = usbDevice
                    ?: return@AsyncFunction promise.resolve(false)
                val usbManager = ctx.getSystemService(Context.USB_SERVICE) as? UsbManager
                    ?: return@AsyncFunction promise.resolve(false)

                if (usbManager.hasPermission(device)) {
                    promise.resolve(true)
                    return@AsyncFunction
                }

                permissionPromise = promise
                val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S)
                    PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
                else
                    PendingIntent.FLAG_UPDATE_CURRENT

                val permIntent = PendingIntent.getBroadcast(
                    ctx, 1, Intent(ACTION_USB_PERMISSION), flags
                )
                ctx.registerReceiver(permissionReceiver, IntentFilter(ACTION_USB_PERMISSION))
                usbManager.requestPermission(device, permIntent)

            } catch (e: Exception) {
                permissionPromise = null
                promise.reject("SCANNER_PERM_ERROR", e.message ?: "Unknown error", e)
            }
        }

        // ── scan ─────────────────────────────────────────────────────────
        AsyncFunction("scan") {
            colorMode: String,
            resolutionDpi: Int,
            paperWidthMm: Int,
            paperHeightMm: Int,
            promise: Promise ->

            Thread {
                try {
                    val ctx = appContext.reactContext
                        ?: throw Exception("No Android context")
                    val device = usbDevice
                        ?: throw Exception("No scanner found. Call findScanner() first.")
                    val usbManager = ctx.getSystemService(Context.USB_SERVICE) as UsbManager

                    if (!usbManager.hasPermission(device)) {
                        throw Exception("USB permission not granted. Call requestPermission() first.")
                    }

                    openScannerConnection(usbManager, device)

                    val isColor = colorMode == "color"
                    val widthPx  = mmToPx(paperWidthMm,  resolutionDpi)
                    val heightPx = mmToPx(paperHeightMm, resolutionDpi)

                    // ── ESCI flow ────────────────────────────────────────
                    esciInit()
                    esciSetWindow(resolutionDpi, widthPx, heightPx, isColor)
                    val bitmap = esciScan(widthPx, heightPx, isColor)

                    closeScannerConnection()

                    // Save JPEG to cache
                    val outFile = File(ctx.cacheDir, "scan_${System.currentTimeMillis()}.jpg")
                    FileOutputStream(outFile).use { fos ->
                        bitmap.compress(Bitmap.CompressFormat.JPEG, 92, fos)
                    }
                    bitmap.recycle()

                    promise.resolve(mapOf(
                        "uri"    to "file://${outFile.absolutePath}",
                        "width"  to widthPx,
                        "height" to heightPx,
                        "pages"  to 1
                    ))

                } catch (e: Exception) {
                    closeScannerConnection()
                    promise.reject("SCAN_ERROR", e.message ?: "Scan failed", e)
                }
            }.start()
        }

        // ── scanViaNetwork (eSCL over HTTPS, bypasses SSL cert check) ────────
        AsyncFunction("scanViaNetwork") { host: String, colorMode: String, promise: Promise ->
            Thread {
                try {
                    val ctx = appContext.reactContext
                        ?: throw Exception("No Android context")

                    // ── Build trust-all OkHttpClient ──────────────────────
                    val trustAll = arrayOf<TrustManager>(object : X509TrustManager {
                        override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {}
                        override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {}
                        override fun getAcceptedIssuers(): Array<X509Certificate> = arrayOf()
                    })
                    val sslContext = SSLContext.getInstance("TLS")
                    sslContext.init(null, trustAll, SecureRandom())
                    val client = OkHttpClient.Builder()
                        .sslSocketFactory(sslContext.socketFactory, trustAll[0] as X509TrustManager)
                        .hostnameVerifier { _, _ -> true }
                        .connectTimeout(15, java.util.concurrent.TimeUnit.SECONDS)
                        .readTimeout(30, java.util.concurrent.TimeUnit.SECONDS)
                        .build()

                    val colorModeXml = if (colorMode == "color") "RGB24" else "Grayscale8"
                    // eSCL ScanRegion units are fixed at 1/300 inch regardless of the
                    // requested scan resolution (a common source of bugs — do not use
                    // XResolution/YResolution here).
                    fun mmToEsclUnits(mm: Int): Int = (mm * 300.0 / 25.4).roundToInt()
                    val regionWidth  = mmToEsclUnits(210) // A4
                    val regionHeight = mmToEsclUnits(297)

                    // NOTE: Epson L6270 supports only 100/200/300/600/1200 DPI — 150 causes HTTP 409
                    // NOTE: without an explicit ScanRegions block, this Epson's eSCL
                    // implementation was returning a blank/white page instead of
                    // erroring — it needs to be told exactly what area to capture.
                    val scanXml = """<?xml version="1.0" encoding="UTF-8"?>
<scan:ScanSettings xmlns:scan="http://schemas.hp.com/imaging/escl/2011/05/03" xmlns:pwg="http://www.pwg.org/schemas/2010/12/sm">
  <pwg:Version>2.9</pwg:Version>
  <scan:InputSource>Platen</scan:InputSource>
  <scan:ColorMode>$colorModeXml</scan:ColorMode>
  <scan:XResolution>200</scan:XResolution>
  <scan:YResolution>200</scan:YResolution>
  <pwg:DocumentFormat>image/jpeg</pwg:DocumentFormat>
  <scan:ScanRegions>
    <scan:ScanRegion>
      <pwg:ContentRegionUnits>escl:ThreeHundredthsOfInches</pwg:ContentRegionUnits>
      <pwg:Height>$regionHeight</pwg:Height>
      <pwg:Width>$regionWidth</pwg:Width>
      <pwg:XOffset>0</pwg:XOffset>
      <pwg:YOffset>0</pwg:YOffset>
    </scan:ScanRegion>
  </scan:ScanRegions>
</scan:ScanSettings>"""

                    // ── 1. Clear any stuck jobs ───────────────────────────
                    fun tryCleanup(jobUrl: String) {
                        // Try consume NextDocument (marks job complete on Epson)
                        try { client.newCall(Request.Builder().url("$jobUrl/NextDocument").get().build()).execute().body?.close() } catch (_: Exception) {}
                        // Try DELETE
                        try { client.newCall(Request.Builder().url(jobUrl).delete().build()).execute().body?.close() } catch (_: Exception) {}
                    }

                    // Clean up remembered job from last attempt
                    lastJobUrl?.let { tryCleanup(it); lastJobUrl = null }

                    // Also parse ScannerStatus for any other stuck jobs
                    try {
                        val statusXml = client.newCall(
                            Request.Builder().url("https://$host/eSCL/ScannerStatus").get().build()
                        ).execute().body?.string() ?: ""

                        val jobUriRegex = Regex("<[\\w:]*JobUri>\\s*([^<\\s]+)\\s*</[\\w:]*JobUri>")
                        for (match in jobUriRegex.findAll(statusXml)) {
                            val uri = match.groupValues[1].trim()
                            val url = if (uri.startsWith("http")) uri else "https://$host$uri"
                            tryCleanup(url)
                        }
                    } catch (_: Exception) {}

                    // Brute-force: try to consume/delete job IDs 1–30
                    for (i in 1..30) {
                        tryCleanup("https://$host/eSCL/ScanJobs/$i")
                    }

                    Thread.sleep(2000) // Let printer settle

                    // ── 2. Create scan job ────────────────────────────────
                    val createReq = Request.Builder()
                        .url("https://$host/eSCL/ScanJobs")
                        .post(scanXml.toRequestBody("text/xml".toMediaType()))
                        .build()

                    var createResp = client.newCall(createReq).execute()

                    // Still 409? Wait and retry up to 3x
                    var retries = 0
                    while (createResp.code == 409 && retries < 3) {
                        createResp.body?.close()
                        retries++
                        Thread.sleep(3000)
                        createResp = client.newCall(createReq).execute()
                    }

                    if (createResp.code != 201) {
                        val body = try { createResp.body?.string() ?: "(empty)" } catch (_: Exception) { "(unreadable)" }
                        val hint = when (createResp.code) {
                            409 -> "Scanner conflict. Details: $body"
                            503 -> "Scanner is warming up. Wait a moment and try again."
                            else -> "HTTP ${createResp.code}. Details: $body"
                        }
                        throw Exception("Scanner rejected (HTTP ${createResp.code}).\n$hint")
                    }

                    val location = createResp.header("Location") ?: createResp.header("location")
                        ?: throw Exception("Scanner did not return a job URL.")
                    createResp.body?.close()

                    val jobUrl = if (location.startsWith("http")) location else "https://$host$location"
                    lastJobUrl = jobUrl  // Remember for cleanup on next call
                    val docUrl = "$jobUrl/NextDocument"

                    // ── 2. Wait for scan ──────────────────────────────────
                    Thread.sleep(4000)

                    // ── 3. Poll for result ────────────────────────────────
                    val outFile = File(ctx.cacheDir, "scan_result.jpg")
                    var success = false

                    for (attempt in 0 until 20) {
                        val docReq  = Request.Builder().url(docUrl).get().build()
                        val docResp = client.newCall(docReq).execute()

                        if (docResp.code == 200) {
                            val bytes = docResp.body?.bytes()
                            if (bytes != null && bytes.isNotEmpty()) {
                                FileOutputStream(outFile).use { it.write(bytes) }
                                success = true
                            }
                            docResp.body?.close()
                            if (success) break
                        } else {
                            docResp.body?.close()
                        }
                        Thread.sleep(2000)
                    }

                    if (!success) throw Exception(
                        "Scan timed out.\n• Is there a document on the scanner glass?\n• Is the scanner lid closed?\n• Try again."
                    )

                    // ── 4. Delete job to release printer ─────────────────
                    try {
                        client.newCall(Request.Builder().url(jobUrl).delete().build()).execute().body?.close()
                    } catch (_: Exception) {}
                    lastJobUrl = null

                    promise.resolve("file://${outFile.absolutePath}")

                } catch (e: Exception) {
                    promise.reject("ESCL_SCAN_ERROR", e.message ?: "Scan failed", e)
                }
            }.start()
        }

    }

    // ── USB connection helpers ───────────────────────────────────────────

    private fun hasScannerInterface(device: UsbDevice): Boolean {
        for (i in 0 until device.interfaceCount) {
            val iface = device.getInterface(i)
            // Epson scanner uses vendor-specific (0xFF) or Still Image (0x06) class
            if (iface.interfaceClass == 0xFF || iface.interfaceClass == 0x06) {
                // Must have both bulk-in and bulk-out
                var hasIn = false; var hasOut = false
                for (j in 0 until iface.endpointCount) {
                    val ep = iface.getEndpoint(j)
                    if (ep.type == UsbConstants.USB_ENDPOINT_XFER_BULK) {
                        if (ep.direction == UsbConstants.USB_DIR_IN)  hasIn  = true
                        if (ep.direction == UsbConstants.USB_DIR_OUT) hasOut = true
                    }
                }
                if (hasIn && hasOut) return true
            }
        }
        return false
    }

    private fun openScannerConnection(usbManager: UsbManager, device: UsbDevice) {
        var foundIface: UsbInterface? = null
        var foundIn: UsbEndpoint? = null
        var foundOut: UsbEndpoint? = null

        outer@ for (i in 0 until device.interfaceCount) {
            val iface = device.getInterface(i)
            if (iface.interfaceClass == 0xFF || iface.interfaceClass == 0x06) {
                var inEp: UsbEndpoint? = null; var outEp: UsbEndpoint? = null
                for (j in 0 until iface.endpointCount) {
                    val ep = iface.getEndpoint(j)
                    if (ep.type == UsbConstants.USB_ENDPOINT_XFER_BULK) {
                        if (ep.direction == UsbConstants.USB_DIR_IN)  inEp  = ep
                        if (ep.direction == UsbConstants.USB_DIR_OUT) outEp = ep
                    }
                }
                if (inEp != null && outEp != null) {
                    foundIface = iface; foundIn = inEp; foundOut = outEp
                    break@outer
                }
            }
        }

        if (foundIface == null || foundIn == null || foundOut == null) {
            throw Exception("Cannot find scanner USB interface. Is the printer in scan mode?")
        }

        val conn = usbManager.openDevice(device)
            ?: throw Exception("Failed to open USB device. Check OTG cable.")
        conn.claimInterface(foundIface, true)

        scanInterface = foundIface
        usbConnection = conn
        bulkIn  = foundIn
        bulkOut = foundOut
    }

    private fun closeScannerConnection() {
        try { scanInterface?.let { usbConnection?.releaseInterface(it) } } catch (_: Exception) {}
        try { usbConnection?.close() } catch (_: Exception) {}
        usbConnection = null; scanInterface = null; bulkIn = null; bulkOut = null
    }

    // ── Raw USB I/O ──────────────────────────────────────────────────────

    private fun write(data: ByteArray, timeout: Int = 5000) {
        val conn = usbConnection ?: throw Exception("Scanner not connected")
        val ep   = bulkOut      ?: throw Exception("No bulk-out endpoint")
        val sent = conn.bulkTransfer(ep, data, data.size, timeout)
        if (sent < 0) throw Exception("USB write failed (${data.size} bytes)")
    }

    private fun read(size: Int, timeout: Int = 10000): ByteArray {
        val conn = usbConnection ?: throw Exception("Scanner not connected")
        val ep   = bulkIn       ?: throw Exception("No bulk-in endpoint")
        val buf  = ByteArray(size)
        val n    = conn.bulkTransfer(ep, buf, size, timeout)
        if (n < 0) throw Exception("USB read failed (expected $size bytes)")
        return if (n == size) buf else buf.copyOf(n)
    }

    private fun readByte(timeout: Int = 5000): Byte = read(1, timeout)[0]

    // ── ESCI protocol ────────────────────────────────────────────────────

    private fun esciInit() {
        write(CMD_INIT)
        val ack = readByte()
        if (ack != ACK) throw Exception("Scanner init failed (expected ACK, got 0x${ack.toInt().and(0xFF).toString(16)})")
    }

    /**
     * ESC W — Set scanning window.
     * Parameter block layout (Epson ESCI standard, 62 bytes):
     *   Bytes 0-1:   X resolution (big-endian, DPI)
     *   Bytes 2-3:   Y resolution (big-endian, DPI)
     *   Bytes 4-7:   X offset in scanner units (big-endian, 1/res inch)
     *   Bytes 8-11:  Y offset
     *   Bytes 12-15: Width in pixels (big-endian)
     *   Bytes 16-19: Height in pixels (big-endian)
     *   Byte 20:     Bit depth per channel (8 for 8-bit)
     *   Byte 21:     Color mode (0=mono, 1=gray, 2=RGB color)
     *   Byte 22:     Line count per block (0=default)
     *   Bytes 23-61: Reserved / defaults
     */
    private fun esciSetWindow(dpi: Int, widthPx: Int, heightPx: Int, color: Boolean) {
        val params = ByteArray(62) { 0 }

        fun putShortBE(buf: ByteArray, off: Int, v: Int) {
            buf[off]   = ((v shr 8) and 0xFF).toByte()
            buf[off+1] = (v and 0xFF).toByte()
        }
        fun putIntBE(buf: ByteArray, off: Int, v: Int) {
            buf[off]   = ((v shr 24) and 0xFF).toByte()
            buf[off+1] = ((v shr 16) and 0xFF).toByte()
            buf[off+2] = ((v shr 8)  and 0xFF).toByte()
            buf[off+3] = (v and 0xFF).toByte()
        }

        putShortBE(params,  0, dpi)          // X resolution
        putShortBE(params,  2, dpi)          // Y resolution
        putIntBE  (params,  4, 0)            // X offset = 0
        putIntBE  (params,  8, 0)            // Y offset = 0
        putIntBE  (params, 12, widthPx)      // Width
        putIntBE  (params, 16, heightPx)     // Height
        params[20] = 8                        // 8-bit depth
        params[21] = (if (color) 2 else 1).toByte()  // 2=color, 1=gray
        params[22] = 0                        // default line block count

        // Command: ESC W <length_hi> <length_lo> <params...>
        val cmd = ByteArray(2 + 2 + params.size)
        cmd[0] = 0x1B; cmd[1] = 0x57          // ESC W
        cmd[2] = 0x00; cmd[3] = params.size.toByte()  // length (62)
        params.copyInto(cmd, 4)

        write(cmd)
        val ack = readByte()
        if (ack != ACK) throw Exception("Set window failed (0x${ack.toInt().and(0xFF).toString(16)})")
    }

    /**
     * ESC G — Start scanning and read all image lines.
     * Returns a Bitmap of the scanned image.
     */
    private fun esciScan(widthPx: Int, heightPx: Int, color: Boolean): Bitmap {
        write(CMD_START_SCAN)

        // Expect ACK before data starts
        val ack = readByte()
        if (ack != ACK) throw Exception("Start scan failed (0x${ack.toInt().and(0xFF).toString(16)})")

        val channels     = if (color) 3 else 1
        val bytesPerLine = widthPx * channels
        val pixels       = IntArray(widthPx * heightPx)
        var linesDone    = 0

        // Read scan data block by block.
        // Each block: 1 status byte + data
        // Status 0x06 = ACK (data follows), 0x19 = end of page
        while (linesDone < heightPx) {
            val status = readByte(timeout = 30_000)

            when (status.toInt() and 0xFF) {
                0x19 -> break  // End of scan / page done
                0x06 -> {
                    // Next 2 bytes: number of lines in this block (big-endian)
                    val header = read(2)
                    val nLines = ((header[0].toInt() and 0xFF) shl 8) or
                                  (header[1].toInt() and 0xFF)

                    val blockBytes = nLines * bytesPerLine
                    val data = readAllBytes(blockBytes)

                    // Convert to ARGB pixels
                    for (l in 0 until nLines) {
                        val row = linesDone + l
                        if (row >= heightPx) break
                        val base = l * bytesPerLine
                        for (x in 0 until widthPx) {
                            val pi = base + x * channels
                            pixels[row * widthPx + x] = when {
                                color -> {
                                    val r = data[pi].toInt()     and 0xFF
                                    val g = data[pi+1].toInt()   and 0xFF
                                    val b = data[pi+2].toInt()   and 0xFF
                                    0xFF_00_00_00.toInt() or (r shl 16) or (g shl 8) or b
                                }
                                else -> {
                                    val v = data[pi].toInt() and 0xFF
                                    0xFF_00_00_00.toInt() or (v shl 16) or (v shl 8) or v
                                }
                            }
                        }
                    }
                    linesDone += nLines
                }
                else -> {
                    // Unknown status — try to continue
                }
            }
        }

        val bitmap = Bitmap.createBitmap(widthPx, heightPx, Bitmap.Config.ARGB_8888)
        bitmap.setPixels(pixels, 0, widthPx, 0, 0, widthPx, heightPx)
        return bitmap
    }

    /** Read exactly `total` bytes, using multiple bulk reads if needed. */
    private fun readAllBytes(total: Int): ByteArray {
        val conn = usbConnection ?: throw Exception("Scanner not connected")
        val ep   = bulkIn       ?: throw Exception("No bulk-in endpoint")
        val buf  = ByteArray(total)
        var received = 0
        while (received < total) {
            val chunk = minOf(ep.maxPacketSize * 64, total - received)
            val tmp   = ByteArray(chunk)
            val n     = conn.bulkTransfer(ep, tmp, chunk, 15_000)
            if (n < 0) throw Exception("USB read error at byte $received of $total")
            tmp.copyInto(buf, received, 0, n)
            received += n
        }
        return buf
    }

    // ── Helpers ──────────────────────────────────────────────────────────

    private fun mmToPx(mm: Int, dpi: Int): Int =
        (mm.toDouble() / 25.4 * dpi).roundToInt()

    private fun noResult(msg: String) = mapOf(
        "found" to false, "name" to "", "vendorId" to 0, "productId" to 0, "message" to msg
    )
}
