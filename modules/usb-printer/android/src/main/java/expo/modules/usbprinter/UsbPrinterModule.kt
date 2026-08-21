package expo.modules.usbprinter

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.Paint
import android.graphics.pdf.PdfDocument
import android.graphics.pdf.PdfRenderer
import android.hardware.usb.*
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.util.Log
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintDocumentInfo
import android.print.PrintManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.Promise
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import java.io.ByteArrayOutputStream
import java.io.FileOutputStream
import java.security.SecureRandom
import java.security.cert.X509Certificate
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager
import kotlin.math.ceil
import kotlin.math.min
import kotlin.math.roundToInt

private const val ACTION_USB_PERMISSION = "expo.modules.usbprinter.USB_PERMISSION"

/** Options record for printViaNetwork — groups all print settings into one JS object. */
class PrintNetworkOptions : Record {
    @Field val copies: Int = 1
    @Field val pageIndices: List<Int> = emptyList()
    @Field val color: Boolean = true
    @Field val orientation: String = "portrait"
    @Field val fitToPage: Boolean = true
}

class UsbPrinterModule : Module() {

    private val INK_TAG = "EPrintInk"

    private var usbDevice: UsbDevice? = null
    private var usbConnection: UsbDeviceConnection? = null
    private var bulkOutEndpoint: UsbEndpoint? = null
    private var usbInterface: UsbInterface? = null
    private var permissionPromise: Promise? = null

    // BroadcastReceiver for USB permission result
    private val permissionReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (ACTION_USB_PERMISSION == intent.action) {
                val granted = intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false)
                permissionPromise?.resolve(granted)
                permissionPromise = null
                try {
                    context.unregisterReceiver(this)
                } catch (e: Exception) { /* already unregistered */ }
            }
        }
    }

    override fun definition() = ModuleDefinition {
        Name("UsbPrinter")

        Events("onPrintProgress")

        // ── findPrinter ─────────────────────────────────────────────────
        AsyncFunction("findPrinter") { promise: Promise ->
            try {
                val ctx = appContext.reactContext
                    ?: return@AsyncFunction promise.resolve(noResult("No context"))

                val usbManager = ctx.getSystemService(Context.USB_SERVICE) as? UsbManager
                    ?: return@AsyncFunction promise.resolve(noResult("USB service unavailable"))

                val devices = usbManager.deviceList.values
                val found = devices.firstOrNull { device -> isPrinterDevice(device) }

                if (found != null) {
                    usbDevice = found
                    promise.resolve(mapOf(
                        "found"     to true,
                        "name"      to (found.productName ?: "USB Printer"),
                        "vendorId"  to found.vendorId,
                        "productId" to found.productId,
                        "message"   to ""
                    ))
                } else {
                    // Build a debug list of what IS connected so the user can diagnose
                    val debug = if (devices.isEmpty()) {
                        "No USB devices detected at all. Check OTG cable."
                    } else {
                        val names = devices.joinToString("; ") { d ->
                            "${d.productName ?: "?"} (class=${d.deviceClass}, vid=${d.vendorId}, pid=${d.productId})"
                        }
                        "USB devices found but none is a printer: $names"
                    }
                    promise.resolve(noResult(debug))
                }
            } catch (e: Exception) {
                promise.reject("USB_FIND_ERROR", e.message ?: "Unknown error", e)
            }
        }

        // ── listAllDevices — debug helper ────────────────────────────────
        AsyncFunction("listAllDevices") { promise: Promise ->
            try {
                val ctx = appContext.reactContext
                    ?: return@AsyncFunction promise.resolve(emptyList<Map<String, Any>>())
                val usbManager = ctx.getSystemService(Context.USB_SERVICE) as? UsbManager
                    ?: return@AsyncFunction promise.resolve(emptyList<Map<String, Any>>())

                val result = usbManager.deviceList.values.map { d ->
                    val ifaces = (0 until d.interfaceCount).map { i ->
                        val iface = d.getInterface(i)
                        mapOf("class" to iface.interfaceClass, "subclass" to iface.interfaceSubclass)
                    }
                    mapOf(
                        "name"        to (d.productName ?: ""),
                        "vendorId"    to d.vendorId,
                        "productId"   to d.productId,
                        "deviceClass" to d.deviceClass,
                        "interfaces"  to ifaces
                    )
                }
                promise.resolve(result)
            } catch (e: Exception) {
                promise.reject("USB_LIST_ERROR", e.message ?: "Unknown error", e)
            }
        }

        // ── discoverNetworkPrinters ─────────────────────────────────────────
        // Browses the local network via mDNS/Bonjour (_ipp._tcp) for IPP-capable
        // printers — the same discovery mechanism AirPrint/Mopria use. No
        // hardcoded IP needed; returns whatever printers announce themselves.
        AsyncFunction("discoverNetworkPrinters") { timeoutMs: Int, promise: Promise ->
            val ctx = appContext.reactContext
                ?: return@AsyncFunction promise.resolve(emptyList<Map<String, Any>>())

            val nsdManager = ctx.getSystemService(Context.NSD_SERVICE) as? NsdManager
                ?: return@AsyncFunction promise.resolve(emptyList<Map<String, Any>>())
            val wifiManager = ctx.applicationContext
                .getSystemService(Context.WIFI_SERVICE) as? WifiManager

            // mDNS relies on multicast packets, which some devices drop unless
            // a multicast lock is held.
            val multicastLock = wifiManager?.createMulticastLock("eprint-mdns")
            multicastLock?.setReferenceCounted(true)
            try { multicastLock?.acquire() } catch (_: Exception) {}

            val found = java.util.Collections.synchronizedList(mutableListOf<Map<String, Any>>())
            val seen  = java.util.Collections.synchronizedSet(mutableSetOf<String>())
            var finished = false

            val resolveListener = object : NsdManager.ResolveListener {
                override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) { /* skip */ }
                override fun onServiceResolved(serviceInfo: NsdServiceInfo) {
                    val host = serviceInfo.host?.hostAddress ?: return
                    val key = "$host:${serviceInfo.port}"
                    if (seen.add(key)) {
                        found.add(mapOf(
                            "name" to serviceInfo.serviceName,
                            "host" to host,
                            "port" to serviceInfo.port
                        ))
                    }
                }
            }

            val discoveryListener = object : NsdManager.DiscoveryListener {
                override fun onDiscoveryStarted(regType: String) {}
                override fun onServiceFound(service: NsdServiceInfo) {
                    try { nsdManager.resolveService(service, resolveListener) } catch (_: Exception) {}
                }
                override fun onServiceLost(service: NsdServiceInfo) {}
                override fun onDiscoveryStopped(serviceType: String) {}
                override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {}
                override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}
            }

            fun finish() {
                if (finished) return
                finished = true
                try { nsdManager.stopServiceDiscovery(discoveryListener) } catch (_: Exception) {}
                try { multicastLock?.release() } catch (_: Exception) {}
                promise.resolve(found.toList())
            }

            try {
                nsdManager.discoverServices("_ipp._tcp.", NsdManager.PROTOCOL_DNS_SD, discoveryListener)
            } catch (e: Exception) {
                try { multicastLock?.release() } catch (_: Exception) {}
                promise.resolve(emptyList<Map<String, Any>>())
                return@AsyncFunction
            }

            Handler(Looper.getMainLooper()).postDelayed({ finish() }, timeoutMs.toLong())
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
                    ctx, 0, Intent(ACTION_USB_PERMISSION), flags
                )

                val filter = IntentFilter(ACTION_USB_PERMISSION)
                ctx.registerReceiver(permissionReceiver, filter)
                usbManager.requestPermission(device, permIntent)

            } catch (e: Exception) {
                permissionPromise = null
                promise.reject("USB_PERMISSION_ERROR", e.message ?: "Unknown error", e)
            }
        }

        // ── printFile ────────────────────────────────────────────────────
        AsyncFunction("printFile") {
            uri: String,
            mimeType: String,
            copies: Int,
            dpi: Int,
            paperWidthMm: Int,
            paperHeightMm: Int,
            promise: Promise ->

            Thread {
                try {
                    val ctx = appContext.reactContext
                        ?: throw Exception("No Android context")
                    val device = usbDevice
                        ?: throw Exception("No USB printer. Call findPrinter() first.")
                    val usbManager = ctx.getSystemService(Context.USB_SERVICE) as UsbManager

                    if (!usbManager.hasPermission(device)) {
                        throw Exception("USB permission not granted. Call requestPermission() first.")
                    }

                    openUsbConnection(usbManager, device)

                    // Pixel dimensions for the chosen paper size at the chosen DPI
                    val pageW = mmToPx(paperWidthMm, dpi)
                    val pageH = mmToPx(paperHeightMm, dpi)

                    val bitmaps: List<Bitmap> = when {
                        mimeType == "application/pdf" ->
                            renderPdfToBitmaps(ctx, uri, pageW, pageH)
                        mimeType.startsWith("image/") ->
                            listOf(loadImageBitmap(ctx, uri, pageW, pageH))
                        else ->
                            listOf(unsupportedPage(mimeType, pageW, pageH))
                    }

                    repeat(copies) {
                        for (bmp in bitmaps) {
                            val escpData = bitmapToEscP2Raster(bmp, dpi)
                            sendRaw(escpData)
                        }
                    }

                    bitmaps.forEach { it.recycle() }
                    closeUsbConnection()
                    promise.resolve(null)

                } catch (e: Exception) {
                    closeUsbConnection()
                    promise.reject("PRINT_ERROR", e.message ?: "Print failed", e)
                }
            }.start()
        }

        // ── printViaNetwork ──────────────────────────────────────────────
        // Uses Android's PrintManager (system print service) to print.
        // This delegates all format conversion and protocol handling to the
        // installed print service (Mopria / Epson) — no custom IPP needed.
        // A system print dialog appears; user taps Print to confirm.
        AsyncFunction("printViaNetwork") {
            host: String,
            uri: String,
            mimeType: String,
            options: PrintNetworkOptions,
            promise: Promise ->

            val copies      = options.copies
            val pageIndices = options.pageIndices
            val color       = options.color
            val orientation = options.orientation
            val fitToPage   = options.fitToPage

            val ctx      = appContext.reactContext ?: return@AsyncFunction promise.reject("NO_CTX", "No context", null)
            val activity = appContext.currentActivity ?: return@AsyncFunction promise.reject("NO_ACT", "No activity", null)

            // If specific pages were selected, extract them into a temp PDF first.
            // This runs on a background thread then hands off to the main thread.
            Thread {
                try {
                    val printUri = if (mimeType == "application/pdf" && pageIndices.isNotEmpty()) {
                        extractPagesToPdf(ctx, uri, pageIndices)
                    } else {
                        uri
                    }

                    val printManager = activity.getSystemService(Context.PRINT_SERVICE) as PrintManager

                    // Factory: fresh adapter per print call (Android forbids adapter reuse)
                    fun makeAdapter() = object : PrintDocumentAdapter() {

                        override fun onLayout(
                            oldAttr: PrintAttributes?,
                            newAttr: PrintAttributes,
                            cancel: CancellationSignal?,
                            callback: LayoutResultCallback,
                            extras: Bundle?
                        ) {
                            if (cancel?.isCanceled == true) { callback.onLayoutCancelled(); return }
                            val pageCount = if (pageIndices.isEmpty()) PrintDocumentInfo.PAGE_COUNT_UNKNOWN
                                            else pageIndices.size
                            val info = PrintDocumentInfo.Builder("EPrint_Job")
                                .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT)
                                .setPageCount(pageCount)
                                .build()
                            callback.onLayoutFinished(info, true)
                        }

                        override fun onWrite(
                            pages: Array<out PageRange>?,
                            dest: ParcelFileDescriptor,
                            cancel: CancellationSignal?,
                            callback: WriteResultCallback
                        ) {
                            try {
                                fun openStream() = if (printUri.startsWith("file://")) {
                                    java.io.FileInputStream(java.io.File(printUri.removePrefix("file://")))
                                } else {
                                    ctx.contentResolver.openInputStream(Uri.parse(printUri))
                                        ?: throw Exception("Cannot open: $printUri")
                                }

                                if (mimeType == "application/pdf") {
                                    openStream().use { input ->
                                        FileOutputStream(dest.fileDescriptor).use { output ->
                                            input.copyTo(output)
                                        }
                                    }
                                } else {
                                    val src = BitmapFactory.decodeStream(openStream())
                                        ?: throw Exception("Cannot decode image")

                                    val isLandscape  = orientation == "landscape"
                                    val pageWidthPt  = if (isLandscape) 842 else 595
                                    val pageHeightPt = if (isLandscape) 595 else 842

                                    val pdfDoc   = PdfDocument()
                                    val pageInfo = PdfDocument.PageInfo.Builder(pageWidthPt, pageHeightPt, 1).create()
                                    val pg       = pdfDoc.startPage(pageInfo)
                                    val canvas   = pg.canvas
                                    canvas.drawColor(Color.WHITE)
                                    if (fitToPage) {
                                        val scale   = min(pageWidthPt.toFloat() / src.width, pageHeightPt.toFloat() / src.height)
                                        val scaledW = src.width  * scale
                                        val scaledH = src.height * scale
                                        val left    = (pageWidthPt  - scaledW) / 2f
                                        val top     = (pageHeightPt - scaledH) / 2f
                                        canvas.drawBitmap(src, null,
                                            android.graphics.RectF(left, top, left + scaledW, top + scaledH), null)
                                    } else {
                                        val left = ((pageWidthPt  - src.width)  / 2f).coerceAtLeast(0f)
                                        val top  = ((pageHeightPt - src.height) / 2f).coerceAtLeast(0f)
                                        canvas.drawBitmap(src, left, top, null)
                                    }
                                    pdfDoc.finishPage(pg)
                                    FileOutputStream(dest.fileDescriptor).use { pdfDoc.writeTo(it) }
                                    pdfDoc.close()
                                    src.recycle()
                                }
                                callback.onWriteFinished(arrayOf(PageRange.ALL_PAGES))
                            } catch (e: Exception) {
                                callback.onWriteFailed(e.message)
                                promise.reject("WRITE_ERROR", e.message ?: "Write failed", e)
                            }
                        }
                    }

                    // Build PrintAttributes for color mode and orientation
                    val colorMode = if (color) PrintAttributes.COLOR_MODE_COLOR
                                    else       PrintAttributes.COLOR_MODE_MONOCHROME
                    val mediaSize = if (orientation == "landscape")
                                        PrintAttributes.MediaSize.ISO_A4.asLandscape()
                                    else
                                        PrintAttributes.MediaSize.ISO_A4
                    val printAttrs = PrintAttributes.Builder()
                        .setColorMode(colorMode)
                        .setMediaSize(mediaSize)
                        .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                        .build()

                    // For copies > 1, call printManager.print() once per copy with a delay
                    // between each so the auto-click service can handle each dialog.
                    val mainHandler = Handler(Looper.getMainLooper())
                    fun scheduleCopy(n: Int) {
                        PrintAutoClickService.armed = true
                        try {
                            printManager.print("EPrint Job", makeAdapter(), printAttrs)
                        } catch (e: Exception) {
                            PrintAutoClickService.armed = false
                            promise.reject("NETWORK_PRINT_ERROR", e.message ?: "Print failed", e)
                            return
                        }
                        if (n < copies - 1) {
                            // 4 s gap: enough time for the dialog to appear and be auto-clicked
                            mainHandler.postDelayed({ scheduleCopy(n + 1) }, 4000L)
                        } else {
                            promise.resolve(null)
                        }
                    }
                    mainHandler.post { scheduleCopy(0) }
                } catch (e: Exception) {
                    promise.reject("PAGE_EXTRACT_ERROR", e.message ?: "Failed to prepare pages", e)
                }
            }.start()
        }

        // ── isAutoClickEnabled ───────────────────────────────────────────
        // Returns true if the PrintAutoClickService accessibility service is active.
        AsyncFunction("isAutoClickEnabled") { promise: Promise ->
            val ctx = appContext.reactContext ?: return@AsyncFunction promise.resolve(false)
            val manager = ctx.getSystemService(Context.ACCESSIBILITY_SERVICE)
                as android.view.accessibility.AccessibilityManager
            val enabled = manager.getEnabledAccessibilityServiceList(
                android.accessibilityservice.AccessibilityServiceInfo.FEEDBACK_ALL_MASK
            ).any { it.id.contains("PrintAutoClickService", ignoreCase = true) }
            promise.resolve(enabled)
        }

        // ── openAutoClickSettings ────────────────────────────────────────
        // Opens Android Accessibility Settings so the user can enable the service.
        AsyncFunction("openAutoClickSettings") { promise: Promise ->
            val activity = appContext.currentActivity ?: return@AsyncFunction promise.resolve(null)
            activity.startActivity(android.content.Intent(android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS))
            promise.resolve(null)
        }

        // ── renderPageToImage ────────────────────────────────────────────
        // Renders one PDF page to a JPEG in the app cache and returns its file:// URI.
        // pageIndex is 0-based. Used to show PDF preview without a native PDF viewer.
        AsyncFunction("renderPageToImage") { uri: String, pageIndex: Int, promise: Promise ->
            Thread {
                try {
                    val ctx = appContext.reactContext ?: throw Exception("No context")
                    val pfd = if (uri.startsWith("file://"))
                        ParcelFileDescriptor.open(
                            java.io.File(uri.removePrefix("file://")),
                            ParcelFileDescriptor.MODE_READ_ONLY)
                    else
                        ctx.contentResolver.openFileDescriptor(Uri.parse(uri), "r")
                            ?: throw Exception("Cannot open: $uri")

                    val renderer = PdfRenderer(pfd)
                    val safeIdx  = pageIndex.coerceIn(0, renderer.pageCount - 1)
                    val page     = renderer.openPage(safeIdx)

                    // 2× native resolution for a sharp display preview
                    val bmpW = page.width  * 2
                    val bmpH = page.height * 2
                    val bmp  = Bitmap.createBitmap(bmpW, bmpH, Bitmap.Config.ARGB_8888)
                    Canvas(bmp).drawColor(Color.WHITE)
                    page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                    page.close(); renderer.close(); pfd.close()

                    val tmp = java.io.File(ctx.cacheDir, "preview_${safeIdx}_${System.currentTimeMillis()}.jpg")
                    java.io.FileOutputStream(tmp).use { bmp.compress(Bitmap.CompressFormat.JPEG, 88, it) }
                    bmp.recycle()

                    promise.resolve("file://${tmp.absolutePath}")
                } catch (e: Exception) {
                    Log.w("UsbPrinter", "renderPageToImage failed for uri=$uri page=$pageIndex: ${e.javaClass.simpleName}: ${e.message}")
                    promise.reject("RENDER_ERROR", e.message ?: "Failed to render page", e)
                }
            }.start()
        }

        // ── getPageCount ─────────────────────────────────────────────────
        AsyncFunction("getPageCount") { uri: String, promise: Promise ->
            try {
                val ctx = appContext.reactContext ?: return@AsyncFunction promise.resolve(1)
                val file = if (uri.startsWith("file://")) java.io.File(uri.removePrefix("file://")) else null
                if (file != null) {
                    Log.d("UsbPrinter", "getPageCount: uri=$uri exists=${file.exists()} size=${file.length()}")
                }
                val pfd = if (uri.startsWith("file://"))
                    ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
                else
                    ctx.contentResolver.openFileDescriptor(Uri.parse(uri), "r")
                        ?: return@AsyncFunction promise.resolve(1)
                val renderer = PdfRenderer(pfd)
                val count = renderer.pageCount
                renderer.close(); pfd.close()
                promise.resolve(count)
            } catch (e: Exception) {
                Log.w("UsbPrinter", "getPageCount failed for uri=$uri: ${e.javaClass.simpleName}: ${e.message}")
                promise.reject("PAGECOUNT_ERROR", e.message ?: "Failed to open file", e)
            }
        }

        // ── printDirect ──────────────────────────────────────────────────
        // Talks IPP directly to the printer over HTTPS — NO PrintManager,
        // NO system dialog, NO Print Spooler involved.
        //
        // First asks the printer (Get-Printer-Attributes) what document
        // formats it actually accepts. Most IPP/AirPrint printers accept
        // "application/pdf" directly — that path is used when available
        // since it skips our own raster conversion entirely (fewer ways to
        // get the bytes wrong). Falls back to hand-built PWG Raster only if
        // the printer doesn't advertise PDF support.
        //
        // pageIndices: 0-based page indices. Empty = all pages.
        AsyncFunction("printDirect") {
            host: String,
            uri: String,
            mimeType: String,
            pageIndices: List<Int>,
            copies: Int,
            port: Int,
            color: Boolean,
            promise: Promise ->

            var supportedFormats = emptySet<String>()
            var attrQueryError: String? = null
            var chosenFormat = "unknown"

            Thread {
                try {
                    val ctx = appContext.reactContext ?: throw Exception("No context")
                    val httpUrl    = "https://$host:$port/ipp/print"
                    val printerUri = "ipp://$host:$port/ipp/print"

                    supportedFormats = try {
                        getSupportedDocumentFormats(httpUrl, printerUri)
                    } catch (e: Exception) {
                        attrQueryError = e.message
                        emptySet()
                    }
                    chosenFormat = when {
                        supportedFormats.contains("application/pdf") -> "application/pdf"
                        supportedFormats.contains("image/jpeg")      -> "image/jpeg"
                        else                                         -> "image/pwg-raster"
                    }

                    when (chosenFormat) {
                        "application/pdf" -> {
                            val pdfBytes: ByteArray = when {
                                mimeType == "application/pdf" && pageIndices.isNotEmpty() ->
                                    readAllBytes(ctx, extractPagesToPdf(ctx, uri, pageIndices))
                                mimeType == "application/pdf" ->
                                    readAllBytes(ctx, uri)
                                mimeType.startsWith("image/") ->
                                    imageToPdfBytes(ctx, uri)
                                else ->
                                    throw Exception("Unsupported mime type: $mimeType")
                            }

                            // Single IPP job with the "copies" attribute — the printer's
                            // own engine handles duplication internally (no repeated
                            // network round-trip / job-negotiation per copy), matching
                            // how a normal desktop print driver sends a multi-copy job.
                            // Previously this looped and sent one full job per copy
                            // purely so each copy's completion could be reported to JS
                            // individually — that traded a lot of speed for a "3 of 5
                            // copies" live counter, which user feedback says isn't
                            // worth it (reported as printing "pausing" between copies).
                            val effectiveCopies = if (copies < 1) 1 else copies
                            sendIppPrintJob(
                                httpUrl        = httpUrl,
                                printerUri     = printerUri,
                                documentBytes  = pdfBytes,
                                documentFormat = "application/pdf",
                                copies         = effectiveCopies,
                                color          = color
                            )
                            sendEvent("onPrintProgress", mapOf("copy" to effectiveCopies, "totalCopies" to effectiveCopies))
                        }
                        else -> {
                            // JPEG/PWG raster: one page rendered, encoded, sent and freed
                            // at a time — each page becomes its own IPP job — so memory
                            // use stays bounded regardless of document length (a
                            // whole-document buffer here is what caused the OOM crash).
                            val dpi   = 300
                            val pageW = mmToPx(210, dpi)
                            val pageH = mmToPx(297, dpi)
                            val effectiveCopies = if (copies < 1) 1 else copies

                            if (mimeType == "application/pdf") {
                                val pfd = if (uri.startsWith("file://"))
                                    ParcelFileDescriptor.open(
                                        java.io.File(uri.removePrefix("file://")),
                                        ParcelFileDescriptor.MODE_READ_ONLY)
                                else
                                    ctx.contentResolver.openFileDescriptor(Uri.parse(uri), "r")
                                        ?: throw Exception("Cannot open PDF: $uri")

                                val renderer = PdfRenderer(pfd)
                                val indices = if (pageIndices.isEmpty())
                                    (0 until renderer.pageCount).toList()
                                else
                                    pageIndices.filter { it < renderer.pageCount }

                                repeat(effectiveCopies) { copyIdx ->
                                    for (idx in indices) {
                                        val page = renderer.openPage(idx)
                                        val bmp  = Bitmap.createBitmap(pageW, pageH, Bitmap.Config.ARGB_8888)
                                        Canvas(bmp).drawColor(Color.WHITE)
                                        page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_PRINT)
                                        page.close()

                                        sendSinglePageJob(httpUrl, printerUri, bmp, dpi, chosenFormat, color)
                                        bmp.recycle()
                                    }
                                    sendEvent("onPrintProgress", mapOf("copy" to copyIdx + 1, "totalCopies" to effectiveCopies))
                                }
                                renderer.close(); pfd.close()
                            } else {
                                repeat(effectiveCopies) { copyIdx ->
                                    val bmp = loadImageBitmap(ctx, uri, pageW, pageH)
                                    sendSinglePageJob(httpUrl, printerUri, bmp, dpi, chosenFormat, color)
                                    bmp.recycle()
                                    sendEvent("onPrintProgress", mapOf("copy" to copyIdx + 1, "totalCopies" to effectiveCopies))
                                }
                            }
                        }
                    }

                    promise.resolve(null)
                } catch (e: Exception) {
                    val diag = "[chosen=$chosenFormat, printer-supports=$supportedFormats" +
                        (attrQueryError?.let { ", attribute-query-failed=$it" } ?: "") + "] "
                    promise.reject("PRINT_DIRECT_ERROR", diag + (e.message ?: "Print failed"), e)
                }
            }.start()
        }

        // ── testPrint ────────────────────────────────────────────────────
        // Sends a one-page test document to confirm the saved printer is
        // actually reachable and prints — same negotiated-format path as
        // printDirect, no file input needed.
        AsyncFunction("testPrint") { host: String, port: Int, promise: Promise ->
            var supportedFormats = emptySet<String>()
            var attrQueryError: String? = null
            var chosenFormat = "unknown"

            Thread {
                try {
                    val httpUrl    = "https://$host:$port/ipp/print"
                    val printerUri = "ipp://$host:$port/ipp/print"

                    supportedFormats = try {
                        getSupportedDocumentFormats(httpUrl, printerUri)
                    } catch (e: Exception) {
                        attrQueryError = e.message
                        emptySet()
                    }
                    chosenFormat = when {
                        supportedFormats.contains("application/pdf") -> "application/pdf"
                        supportedFormats.contains("image/jpeg")      -> "image/jpeg"
                        else                                         -> "image/pwg-raster"
                    }

                    when (chosenFormat) {
                        "application/pdf" -> sendIppPrintJob(
                            httpUrl        = httpUrl,
                            printerUri     = printerUri,
                            documentBytes  = buildTestPagePdf(),
                            documentFormat = "application/pdf",
                            copies         = 1
                        )
                        "image/jpeg" -> {
                            val bmp = buildTestPageBitmap(300)
                            val jpegBytes = bitmapToJpegBytes(bmp)
                            bmp.recycle()
                            sendIppPrintJob(
                                httpUrl        = httpUrl,
                                printerUri     = printerUri,
                                documentBytes  = jpegBytes,
                                documentFormat = "image/jpeg",
                                copies         = 1
                            )
                        }
                        else -> {
                            val dpi = 300
                            val bmp = buildTestPageBitmap(dpi)
                            val pwgData = buildPwgRasterDocument(listOf(bmp), dpi, 210, 297)
                            bmp.recycle()
                            sendIppPrintJob(
                                httpUrl        = httpUrl,
                                printerUri     = printerUri,
                                documentBytes  = pwgData,
                                documentFormat = "image/pwg-raster",
                                copies         = 1
                            )
                        }
                    }

                    promise.resolve(null)
                } catch (e: Exception) {
                    val diag = "[chosen=$chosenFormat, printer-supports=$supportedFormats" +
                        (attrQueryError?.let { ", attribute-query-failed=$it" } ?: "") + "] "
                    promise.reject("TEST_PRINT_ERROR", diag + (e.message ?: "Test print failed"), e)
                }
            }.start()
        }

        // Lightweight readiness check — a single Get-Printer-Attributes round trip,
        // no page is ever printed. Used by the admin "auto-detect" toggle so it can
        // be run repeatedly without wasting paper/ink.
        AsyncFunction("checkPrinterStatus") { host: String, port: Int, promise: Promise ->
            Thread {
                try {
                    val httpUrl    = "https://$host:$port/ipp/print"
                    val printerUri = "ipp://$host:$port/ipp/print"
                    val request = buildIppGetPrinterStateRequest(printerUri)
                    val response = postIpp(httpUrl, request)
                    val status = parseIppStatus(response)
                    if (status >= 0x0400) {
                        promise.resolve(mapOf(
                            "reachable" to true, "ready" to false,
                            "reasons" to emptyList<String>(),
                            "message" to ippErrorMessage(response, status),
                        ))
                        return@Thread
                    }
                    val reasons = parseIppAttributeValues(response, "printer-state-reasons")
                        .filter { it != "none" }
                    val hasBlockingReason = reasons.any {
                        it.contains("error", ignoreCase = true) || it.contains("offline", ignoreCase = true)
                    }
                    promise.resolve(mapOf(
                        "reachable" to true,
                        "ready" to !hasBlockingReason,
                        "reasons" to reasons,
                        "message" to if (hasBlockingReason) "Printer reports: ${reasons.joinToString(", ")}" else "Printer is ready",
                    ))
                } catch (e: Exception) {
                    promise.resolve(mapOf(
                        "reachable" to false, "ready" to false,
                        "reasons" to emptyList<String>(),
                        "message" to (e.message ?: "Printer not reachable"),
                    ))
                }
            }.start()
        }

        // Standard IPP/PWG marker attributes — most inkjets/lasers with a web
        // config page also expose these over IPP. Many budget printers report
        // nothing at all, which is a legitimate "unsupported" result, not an error.
        // Tries IPP marker-levels first (standard for printers that support it),
        // then falls back to SNMP's Printer-MIB marker-supplies table — many
        // budget/ink-tank printers (this app was built against an Epson L6370)
        // don't populate IPP marker-levels at all but do answer SNMP, since
        // that's the older/more universally-implemented protocol for it.
        AsyncFunction("getInkLevels") { host: String, port: Int, promise: Promise ->
            Thread {
                Log.d(INK_TAG, "getInkLevels: host=$host port=$port")
                var ippNote = "not attempted"
                try {
                    val ippMarkers = tryIppInkLevels(host, port)
                    Log.d(INK_TAG, "IPP markers found: ${ippMarkers.size} -> $ippMarkers")
                    if (ippMarkers.isNotEmpty()) {
                        promise.resolve(mapOf("supported" to true, "markers" to ippMarkers, "source" to "ipp"))
                        return@Thread
                    }
                    ippNote = "printer answered but reported no marker-levels attribute"
                } catch (e: Exception) {
                    ippNote = "${e.javaClass.simpleName}: ${e.message}"
                    Log.d(INK_TAG, "IPP attempt threw: $ippNote", e)
                }

                var snmpNote = "not attempted"
                try {
                    val snmpResult = trySnmpInkLevels(host)
                    Log.d(INK_TAG, "SNMP rowsSeen=${snmpResult.rowsSeen} markers=${snmpResult.markers}")
                    if (snmpResult.markers.isNotEmpty()) {
                        promise.resolve(mapOf("supported" to true, "markers" to snmpResult.markers, "source" to "snmp"))
                        return@Thread
                    }
                    snmpNote = if (snmpResult.rowsSeen == 0)
                        "no response on UDP 161 — SNMP agent may be off/unreachable"
                    else
                        "agent answered (${snmpResult.rowsSeen} supply row(s)) but none had a measurable level"
                } catch (e: Exception) {
                    snmpNote = "${e.javaClass.simpleName}: ${e.message}"
                    Log.d(INK_TAG, "SNMP attempt threw: $snmpNote", e)
                }

                Log.d(INK_TAG, "getInkLevels FAILED — IPP: $ippNote. SNMP: $snmpNote.")
                promise.resolve(mapOf(
                    "supported" to false,
                    "markers" to emptyList<Any>(),
                    "reason" to "IPP: $ippNote. SNMP: $snmpNote."
                ))
            }.start()
        }
    }

    private fun tryIppInkLevels(host: String, port: Int): List<Map<String, Any>> {
        val httpUrl    = "https://$host:$port/ipp/print"
        val printerUri = "ipp://$host:$port/ipp/print"
        val request  = buildIppGetInkLevelsRequest(printerUri)
        val response = postIpp(httpUrl, request)
        val status   = parseIppStatus(response)
        if (status >= 0x0400) return emptyList()

        val names  = parseIppAttributeValues(response, "marker-names")
        val colors = parseIppAttributeValues(response, "marker-colors")
        val types  = parseIppAttributeValues(response, "marker-types")
        val levels = parseIppIntegerAttributeValues(response, "marker-levels")
        if (levels.isEmpty()) return emptyList()

        return levels.indices.map { i ->
            mapOf(
                "name"  to (names.getOrNull(i) ?: "Marker ${i + 1}"),
                "color" to (colors.getOrNull(i) ?: "unknown"),
                "type"  to (types.getOrNull(i) ?: "unknown"),
                "level" to levels[i],
            )
        }
    }

    // ── SNMP (Printer-MIB prtMarkerSupplies table) ──────────────────────────
    // Minimal hand-rolled SNMPv1 GetNext client — just enough BER/ASN.1 to walk
    // one MIB subtree. No third-party SNMP library exists for Android, and the
    // protocol itself is simple enough (a handful of TLV types) to implement
    // directly rather than pull in a dependency for it.

    private data class SnmpVarBind(val oid: String, val value: Any?, val errStatus: Int)
    private data class Tlv(val tag: Int, val content: ByteArray, val nextPos: Int)

    private fun berLength(len: Int): ByteArray {
        if (len < 0x80) return byteArrayOf(len.toByte())
        var l = len
        val bytes = mutableListOf<Byte>()
        while (l > 0) { bytes.add(0, (l and 0xFF).toByte()); l = l shr 8 }
        return byteArrayOf((0x80 or bytes.size).toByte()) + bytes.toByteArray()
    }

    private fun berTlv(tag: Int, content: ByteArray): ByteArray =
        byteArrayOf(tag.toByte()) + berLength(content.size) + content

    private fun berInteger(value: Long): ByteArray =
        berTlv(0x02, java.math.BigInteger.valueOf(value).toByteArray())

    private fun encodeOidArc(value: Int): ByteArray {
        if (value == 0) return byteArrayOf(0)
        val chunks = mutableListOf<Int>()
        var v = value
        while (v > 0) { chunks.add(0, v and 0x7F); v = v ushr 7 }
        for (i in 0 until chunks.size - 1) chunks[i] = chunks[i] or 0x80
        return ByteArray(chunks.size) { chunks[it].toByte() }
    }

    private fun berOid(oid: String): ByteArray {
        val parts = oid.split(".").map { it.toInt() }
        val out = ByteArrayOutputStream()
        out.write(encodeOidArc(parts[0] * 40 + parts[1]))
        for (i in 2 until parts.size) out.write(encodeOidArc(parts[i]))
        return berTlv(0x06, out.toByteArray())
    }

    private fun decodeOid(content: ByteArray): String {
        if (content.isEmpty()) return ""
        val first = content[0].toInt() and 0xFF
        val parts = mutableListOf(first / 40, first % 40)
        var value = 0
        for (i in 1 until content.size) {
            val b = content[i].toInt() and 0xFF
            value = (value shl 7) or (b and 0x7F)
            if (b and 0x80 == 0) { parts.add(value); value = 0 }
        }
        return parts.joinToString(".")
    }

    private fun parseTlv(data: ByteArray, pos: Int): Tlv {
        val tag = data[pos].toInt() and 0xFF
        var p = pos + 1
        var len = data[p].toInt() and 0xFF
        p += 1
        if (len and 0x80 != 0) {
            val numBytes = len and 0x7F
            len = 0
            for (i in 0 until numBytes) { len = (len shl 8) or (data[p].toInt() and 0xFF); p += 1 }
        }
        val content = data.copyOfRange(p, p + len)
        return Tlv(tag, content, p + len)
    }

    private fun buildSnmpGetNextPacket(oid: String, requestId: Int, community: String): ByteArray {
        val version   = berInteger(0) // SNMPv1
        val comm      = berTlv(0x04, community.toByteArray(Charsets.US_ASCII))
        val reqId     = berInteger(requestId.toLong())
        val errStatus = berInteger(0)
        val errIndex  = berInteger(0)
        val varBind     = berTlv(0x30, berOid(oid) + berTlv(0x05, ByteArray(0))) // name + NULL value
        val varBindList = berTlv(0x30, varBind)
        val pdu = berTlv(0xA1, reqId + errStatus + errIndex + varBindList) // GetNextRequest-PDU
        return berTlv(0x30, version + comm + pdu)
    }

    private fun parseSnmpGetNextResponse(data: ByteArray): SnmpVarBind? {
        try {
            val seq = parseTlv(data, 0)
            var ip = 0
            val version = parseTlv(seq.content, ip); ip = version.nextPos
            val community = parseTlv(seq.content, ip); ip = community.nextPos
            val pdu = parseTlv(seq.content, ip)
            if (pdu.tag != 0xA2) return null // GetResponse-PDU
            var pp = 0
            val reqIdTlv = parseTlv(pdu.content, pp); pp = reqIdTlv.nextPos
            val errStatusTlv = parseTlv(pdu.content, pp); pp = errStatusTlv.nextPos
            val errIndexTlv = parseTlv(pdu.content, pp); pp = errIndexTlv.nextPos
            val varBindList = parseTlv(pdu.content, pp)
            val varBind = parseTlv(varBindList.content, 0)
            var vp = 0
            val nameTlv = parseTlv(varBind.content, vp); vp = nameTlv.nextPos
            val valueTlv = parseTlv(varBind.content, vp)
            val oidStr = decodeOid(nameTlv.content)
            val errStatusVal = java.math.BigInteger(
                if (errStatusTlv.content.isEmpty()) byteArrayOf(0) else errStatusTlv.content
            ).toInt()
            val value: Any? = when (valueTlv.tag) {
                0x02 -> java.math.BigInteger(
                    if (valueTlv.content.isEmpty()) byteArrayOf(0) else valueTlv.content
                ).toLong()
                0x04 -> String(valueTlv.content, Charsets.ISO_8859_1)
                else -> null
            }
            return SnmpVarBind(oidStr, value, errStatusVal)
        } catch (e: Exception) {
            return null
        }
    }

    /** Walks the standard Printer-MIB prtMarkerSuppliesTable (1.3.6.1.2.1.43.11.1.1)
     *  via SNMPv1 GetNext, community "public" (the near-universal read-only default
     *  printers ship with). Column 6 = description, 8 = max capacity, 9 = level. */
    /** One GetNext round trip with its own retries — UDP has no delivery guarantee,
     *  and a single dropped packet shouldn't throw away every row already walked. */
    private fun snmpGetNextWithRetry(
        socket: java.net.DatagramSocket, addr: java.net.InetAddress,
        oid: String, requestId: Int, community: String, attempts: Int = 3
    ): SnmpVarBind? {
        repeat(attempts) {
            try {
                val packet = buildSnmpGetNextPacket(oid, requestId, community)
                socket.send(java.net.DatagramPacket(packet, packet.size, addr, 161))
                val buf = ByteArray(1500)
                val recvPacket = java.net.DatagramPacket(buf, buf.size)
                socket.receive(recvPacket)
                val resp = parseSnmpGetNextResponse(recvPacket.data.copyOfRange(0, recvPacket.length))
                if (resp != null) return resp
            } catch (_: Exception) {
                // timeout or transient I/O error — fall through and retry
            }
        }
        return null
    }

    private data class SnmpInkResult(val markers: List<Map<String, Any>>, val rowsSeen: Int)

    private fun trySnmpInkLevels(host: String, community: String = "public", timeoutMs: Int = 1500): SnmpInkResult {
        val baseOid = "1.3.6.1.2.1.43.11.1.1"
        val rows = mutableMapOf<String, MutableMap<String, Any>>()
        val socket = java.net.DatagramSocket()
        // Same reasoning as postIpp — bind this socket to WiFi explicitly so
        // an always-on VPN can't swallow SNMP packets meant for a local printer.
        currentWifiNetwork()?.let { try { it.bindSocket(socket) } catch (_: Exception) {} }
        socket.soTimeout = timeoutMs
        try {
            val addr = java.net.InetAddress.getByName(host)
            var currentOid = baseOid
            var reqId = (System.currentTimeMillis() and 0xFFFF).toInt()
            var iterations = 0
            while (iterations < 300) {
                iterations++
                // A step that fails even after retries most likely means the agent
                // is unreachable — stop walking but keep whatever was gathered so
                // far rather than discarding it.
                val resp = snmpGetNextWithRetry(socket, addr, currentOid, reqId, community) ?: break
                if (resp.errStatus != 0) break
                if (!resp.oid.startsWith("$baseOid.")) break // walked past the table

                val rest = resp.oid.removePrefix("$baseOid.")
                val dotIdx = rest.indexOf('.')
                if (dotIdx < 0) { currentOid = resp.oid; reqId++; continue }
                val col = rest.substring(0, dotIdx)
                val rowKey = rest.substring(dotIdx + 1)
                val row = rows.getOrPut(rowKey) { mutableMapOf() }
                when (col) {
                    "6" -> row["description"]  = resp.value?.toString() ?: ""
                    "8" -> row["maxCapacity"]   = (resp.value as? Long) ?: -1L
                    "9" -> row["level"]         = (resp.value as? Long) ?: -1L
                }
                currentOid = resp.oid
                reqId++
            }
        } catch (_: Exception) {
            // Whatever was collected before the failure is still worth returning.
        } finally {
            try { socket.close() } catch (_: Exception) {}
        }

        val markers = rows.values.mapNotNull { row ->
            val level  = row["level"] as? Long ?: return@mapNotNull null
            val maxCap = row["maxCapacity"] as? Long ?: -1L
            // Printer-MIB (RFC 3805): negative prtMarkerSuppliesLevel values are
            // sentinels ("other"/"unknown"/"present but not measurable"), never an
            // actual quantity — must be excluded, not divided into a false ~0%.
            val pct = when {
                level < 0 -> return@mapNotNull null
                maxCap > 0 -> ((level.toDouble() / maxCap.toDouble()) * 100).toInt().coerceIn(0, 100)
                level in 0..100 -> level.toInt()
                else -> return@mapNotNull null
            }
            val desc = (row["description"] as? String)?.trim()
            mapOf(
                "name"  to (if (desc.isNullOrBlank()) "Ink" else desc),
                "color" to "unknown",
                "type"  to "ink",
                "level" to pct,
            )
        }
        return SnmpInkResult(markers, rows.size)
    }

    // ── Page extraction helper ───────────────────────────────────────────
    // Renders only the requested 0-based page indices from a PDF into a new
    // single-use temp PDF so the print system only sees those pages.

    private fun extractPagesToPdf(ctx: Context, uri: String, pageIndices: List<Int>): String {
        val pfd = if (uri.startsWith("file://"))
            ParcelFileDescriptor.open(
                java.io.File(uri.removePrefix("file://")),
                ParcelFileDescriptor.MODE_READ_ONLY)
        else
            ctx.contentResolver.openFileDescriptor(Uri.parse(uri), "r")
                ?: throw Exception("Cannot open PDF: $uri")

        val renderer = PdfRenderer(pfd)
        val pdfDoc   = PdfDocument()

        try {
            val validIndices = pageIndices.filter { it in 0 until renderer.pageCount }
            if (validIndices.isEmpty()) throw Exception("No valid page indices in $pageIndices (total pages: ${renderer.pageCount})")

            validIndices.forEachIndexed { newPageNum, srcIdx ->
                val page = renderer.openPage(srcIdx)

                // Render at 2× native size for sharper output
                val bmpW = page.width  * 2
                val bmpH = page.height * 2
                val bmp  = Bitmap.createBitmap(bmpW, bmpH, Bitmap.Config.ARGB_8888)
                Canvas(bmp).drawColor(Color.WHITE)
                page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_PRINT)
                page.close()

                // PdfDocument uses the same PostScript-point dimensions as PdfRenderer
                val pageInfo = android.graphics.pdf.PdfDocument.PageInfo
                    .Builder(page.width, page.height, newPageNum + 1).create()
                val pdfPage  = pdfDoc.startPage(pageInfo)
                val dst      = android.graphics.RectF(0f, 0f, page.width.toFloat(), page.height.toFloat())
                pdfPage.canvas.drawBitmap(bmp, null, dst, null)
                pdfDoc.finishPage(pdfPage)
                bmp.recycle()
            }

            val tmp = java.io.File(ctx.cacheDir, "eprint_pages_${System.currentTimeMillis()}.pdf")
            java.io.FileOutputStream(tmp).use { pdfDoc.writeTo(it) }
            return "file://${tmp.absolutePath}"

        } finally {
            pdfDoc.close()
            renderer.close()
            pfd.close()
        }
    }

    // ── Direct IPP helpers ───────────────────────────────────────────────

    // Looks up WiFi fresh on every call rather than relying on a one-time
    // process-wide bind (FileServer's bindWifiForLocalTraffic) — that binding
    // can go stale (WiFi re-associates with a new netId, e.g. after a DHCP
    // renewal) without this module knowing, silently falling back to
    // whatever the OS default network is (an always-on VPN like Tailscale),
    // which can't reach a printer/ESP32 on the local LAN.
    private fun currentWifiNetwork(): android.net.Network? {
        return try {
            val ctx = appContext.reactContext ?: return null
            val cm = ctx.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return null
            cm.allNetworks.firstOrNull { net ->
                val caps = cm.getNetworkCapabilities(net)
                caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
            }
        } catch (e: Exception) {
            null
        }
    }

    private fun postIpp(httpUrl: String, requestBytes: ByteArray): ByteArray {
        val url = java.net.URL(httpUrl)
        // Open this specific connection over WiFi, bypassing whatever the
        // process-wide default network currently is — see currentWifiNetwork().
        val wifi = currentWifiNetwork()
        val conn = (if (wifi != null) wifi.openConnection(url) else url.openConnection()) as HttpsURLConnection

        // Trust the printer's self-signed certificate
        val trustAll = arrayOf<TrustManager>(object : X509TrustManager {
            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
            override fun checkClientTrusted(c: Array<X509Certificate>, a: String) {}
            override fun checkServerTrusted(c: Array<X509Certificate>, a: String) {}
        })
        val sslCtx = SSLContext.getInstance("TLS")
        sslCtx.init(null, trustAll, SecureRandom())
        conn.sslSocketFactory = sslCtx.socketFactory
        conn.hostnameVerifier  = HostnameVerifier { _, _ -> true }

        conn.requestMethod = "POST"
        conn.doOutput     = true
        conn.setRequestProperty("Content-Type",   "application/ipp")
        conn.setRequestProperty("Content-Length", requestBytes.size.toString())
        conn.connectTimeout = 10_000
        conn.readTimeout    = 120_000

        conn.outputStream.use { it.write(requestBytes) }
        val code = conn.responseCode
        val body = try { conn.inputStream.use { it.readBytes() } } catch (_: Exception) {
            try { conn.errorStream?.use { it.readBytes() } } catch (_: Exception) { null }
            ?: byteArrayOf()
        }
        conn.disconnect()

        if (code != 200) throw Exception("IPP HTTP error $code from printer — ${body.toString(Charsets.UTF_8).take(200)}")
        return body
    }

    // Statuses that mean "printer is still busy with the previous job, try again shortly" —
    // expected when firing several per-page jobs back-to-back at a slow inkjet.
    private val TRANSIENT_IPP_STATUSES = setOf(0x0502, 0x0505, 0x0507)

    private fun sendIppPrintJob(
        httpUrl: String,
        printerUri: String,
        documentBytes: ByteArray,
        documentFormat: String = "application/pdf",
        copies: Int = 1,
        color: Boolean = true,
        pageIndices: List<Int> = emptyList()
    ) {
        val ippRequest = buildIppPrintJobRequest(printerUri, documentFormat, copies, documentBytes, pageIndices, color)

        // A physical inkjet can take well over the old ~9s total retry budget to
        // finish one page before it'll accept the next per-page job — 15 attempts
        // at a fixed 4s gap gives ~56s of headroom before we actually give up.
        val maxAttempts = 15
        for (attempt in 1..maxAttempts) {
            val body = postIpp(httpUrl, ippRequest)
            val status = parseIppStatus(body)
            if (status < 0x0400) return
            if (status !in TRANSIENT_IPP_STATUSES || attempt == maxAttempts) {
                throw Exception(ippErrorMessage(body, status))
            }
            Thread.sleep(4000L)
        }
    }

    /** Converts a bitmap to grayscale for black & white print jobs. */
    private fun toGrayscale(bitmap: Bitmap): Bitmap {
        val gray = Bitmap.createBitmap(bitmap.width, bitmap.height, Bitmap.Config.ARGB_8888)
        val paint = Paint().apply {
            colorFilter = ColorMatrixColorFilter(ColorMatrix().apply { setSaturation(0f) })
        }
        Canvas(gray).drawBitmap(bitmap, 0f, 0f, paint)
        return gray
    }

    /** Encodes one already-rendered page as JPEG or single-page PWG raster and sends it as its own IPP job. */
    private fun sendSinglePageJob(httpUrl: String, printerUri: String, sourceBmp: Bitmap, dpi: Int, format: String, color: Boolean) {
        val bmp = if (color) sourceBmp else toGrayscale(sourceBmp)
        try {
            if (format == "image/jpeg") {
                sendIppPrintJob(httpUrl, printerUri, bitmapToJpegBytes(bmp), "image/jpeg", 1, color)
            } else {
                sendIppPrintJob(httpUrl, printerUri, buildPwgRasterDocument(listOf(bmp), dpi, 210, 297), "image/pwg-raster", 1, color)
            }
        } finally {
            if (!color) bmp.recycle()
        }
    }

    /** Asks the printer (Get-Printer-Attributes) which document formats it accepts. */
    private fun getSupportedDocumentFormats(httpUrl: String, printerUri: String): Set<String> {
        val request = buildIppGetPrinterAttributesRequest(printerUri)
        val body = postIpp(httpUrl, request)
        return parseSupportedDocumentFormats(body)
    }

    private fun buildIppGetPrinterAttributesRequest(printerUri: String): ByteArray {
        val out = ByteArrayOutputStream()
        out.write(0x01); out.write(0x01)          // version 1.1
        out.write(0x00); out.write(0x0B)          // operation: Get-Printer-Attributes
        out.write(0x00); out.write(0x00); out.write(0x00); out.write(0x01) // request-id: 1

        out.write(0x01) // operation-attributes-tag
        ippAttrStr(out, 0x47, "attributes-charset",          "utf-8")
        ippAttrStr(out, 0x48, "attributes-natural-language", "en")
        ippAttrStr(out, 0x45, "printer-uri",                 printerUri)
        ippAttrStr(out, 0x44, "requested-attributes",        "document-format-supported")

        out.write(0x03) // end-of-attributes-tag
        return out.toByteArray()
    }

    private fun buildIppGetPrinterStateRequest(printerUri: String): ByteArray {
        val out = ByteArrayOutputStream()
        out.write(0x01); out.write(0x01)          // version 1.1
        out.write(0x00); out.write(0x0B)          // operation: Get-Printer-Attributes
        out.write(0x00); out.write(0x00); out.write(0x00); out.write(0x01) // request-id: 1

        out.write(0x01) // operation-attributes-tag
        ippAttrStr(out, 0x47, "attributes-charset",          "utf-8")
        ippAttrStr(out, 0x48, "attributes-natural-language", "en")
        ippAttrStr(out, 0x45, "printer-uri",                 printerUri)
        ippAttrStr(out, 0x44, "requested-attributes",        "printer-state-reasons")

        out.write(0x03) // end-of-attributes-tag
        return out.toByteArray()
    }

    /** Generic IPP response walker — pulls out every value for a given attribute name. */
    private fun parseIppAttributeValues(response: ByteArray, attrName: String): List<String> {
        val values = mutableListOf<String>()
        if (response.size < 8) return values
        var pos = 8
        var lastAttrName = ""
        while (pos < response.size) {
            val tag = response[pos].toInt() and 0xFF
            pos += 1
            if (tag == 0x03) break        // end-of-attributes-tag
            if (tag < 0x10) continue      // group delimiter (operation/job/printer/unsupported-attributes-tag)

            if (pos + 2 > response.size) break
            val nameLen = ((response[pos].toInt() and 0xFF) shl 8) or (response[pos + 1].toInt() and 0xFF)
            pos += 2
            val name = if (nameLen > 0) {
                val n = String(response, pos, nameLen, Charsets.UTF_8)
                pos += nameLen
                lastAttrName = n
                n
            } else lastAttrName

            if (pos + 2 > response.size) break
            val valueLen = ((response[pos].toInt() and 0xFF) shl 8) or (response[pos + 1].toInt() and 0xFF)
            pos += 2
            if (pos + valueLen > response.size) break
            val value = String(response, pos, valueLen, Charsets.UTF_8)
            pos += valueLen

            if (name == attrName) values.add(value)
        }
        return values
    }

    private fun parseSupportedDocumentFormats(response: ByteArray): Set<String> =
        parseIppAttributeValues(response, "document-format-supported").toSet()

    /** Same attribute walk as parseIppAttributeValues, but reads each value as a
     *  big-endian 32-bit IPP "integer" instead of UTF-8 text — needed for
     *  marker-levels, which is the percentage-remaining value per marker. */
    private fun parseIppIntegerAttributeValues(response: ByteArray, attrName: String): List<Int> {
        val values = mutableListOf<Int>()
        if (response.size < 8) return values
        var pos = 8
        var lastAttrName = ""
        while (pos < response.size) {
            val tag = response[pos].toInt() and 0xFF
            pos += 1
            if (tag == 0x03) break
            if (tag < 0x10) continue

            if (pos + 2 > response.size) break
            val nameLen = ((response[pos].toInt() and 0xFF) shl 8) or (response[pos + 1].toInt() and 0xFF)
            pos += 2
            val name = if (nameLen > 0) {
                val n = String(response, pos, nameLen, Charsets.UTF_8)
                pos += nameLen
                lastAttrName = n
                n
            } else lastAttrName

            if (pos + 2 > response.size) break
            val valueLen = ((response[pos].toInt() and 0xFF) shl 8) or (response[pos + 1].toInt() and 0xFF)
            pos += 2
            if (pos + valueLen > response.size) break
            if (name == attrName && valueLen == 4) {
                val v = ((response[pos].toInt() and 0xFF) shl 24) or
                        ((response[pos + 1].toInt() and 0xFF) shl 16) or
                        ((response[pos + 2].toInt() and 0xFF) shl 8) or
                        (response[pos + 3].toInt() and 0xFF)
                values.add(v)
            }
            pos += valueLen
        }
        return values
    }

    private fun buildIppGetInkLevelsRequest(printerUri: String): ByteArray {
        val out = ByteArrayOutputStream()
        out.write(0x01); out.write(0x01)          // version 1.1
        out.write(0x00); out.write(0x0B)          // operation: Get-Printer-Attributes
        out.write(0x00); out.write(0x00); out.write(0x00); out.write(0x01) // request-id: 1

        out.write(0x01) // operation-attributes-tag
        ippAttrStr(out, 0x47, "attributes-charset",          "utf-8")
        ippAttrStr(out, 0x48, "attributes-natural-language", "en")
        ippAttrStr(out, 0x45, "printer-uri",                 printerUri)
        ippAttrStrList(out, 0x44, "requested-attributes", listOf(
            "marker-names", "marker-colors", "marker-types", "marker-levels",
        ))

        out.write(0x03) // end-of-attributes-tag
        return out.toByteArray()
    }

    private fun readAllBytes(ctx: Context, uri: String): ByteArray {
        val stream = if (uri.startsWith("file://"))
            java.io.FileInputStream(java.io.File(uri.removePrefix("file://")))
        else
            ctx.contentResolver.openInputStream(Uri.parse(uri))
                ?: throw Exception("Cannot open: $uri")
        return stream.use { it.readBytes() }
    }

    /** Wraps a single image into a one-page A4 PDF, centered and scaled to fit. */
    private fun imageToPdfBytes(ctx: Context, uri: String): ByteArray {
        val stream = ctx.contentResolver.openInputStream(Uri.parse(uri))
            ?: throw Exception("Cannot open image: $uri")
        val src = stream.use { BitmapFactory.decodeStream(it) }
            ?: throw Exception("Cannot decode image")

        val pageWidthPt  = 595  // A4 portrait, PostScript points
        val pageHeightPt = 842

        val pdfDoc   = PdfDocument()
        val pageInfo = PdfDocument.PageInfo.Builder(pageWidthPt, pageHeightPt, 1).create()
        val pg       = pdfDoc.startPage(pageInfo)
        val canvas   = pg.canvas
        canvas.drawColor(Color.WHITE)

        val scale   = min(pageWidthPt.toFloat() / src.width, pageHeightPt.toFloat() / src.height)
        val scaledW = src.width  * scale
        val scaledH = src.height * scale
        val left    = (pageWidthPt  - scaledW) / 2f
        val top     = (pageHeightPt - scaledH) / 2f
        canvas.drawBitmap(src, null, android.graphics.RectF(left, top, left + scaledW, top + scaledH), null)
        src.recycle()

        pdfDoc.finishPage(pg)
        val out = ByteArrayOutputStream()
        pdfDoc.writeTo(out)
        pdfDoc.close()
        return out.toByteArray()
    }

    private fun bitmapToJpegBytes(bitmap: Bitmap, quality: Int = 92): ByteArray {
        val out = ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.JPEG, quality, out)
        return out.toByteArray()
    }

    // ── Test page ─────────────────────────────────────────────────────────

    private fun buildTestPagePdf(): ByteArray {
        val pageWidthPt  = 595
        val pageHeightPt = 842
        val pdfDoc   = PdfDocument()
        val pageInfo = PdfDocument.PageInfo.Builder(pageWidthPt, pageHeightPt, 1).create()
        val pg       = pdfDoc.startPage(pageInfo)
        drawTestPageContent(pg.canvas, pageWidthPt.toFloat(), pageHeightPt.toFloat())
        pdfDoc.finishPage(pg)
        val out = ByteArrayOutputStream()
        pdfDoc.writeTo(out)
        pdfDoc.close()
        return out.toByteArray()
    }

    private fun buildTestPageBitmap(dpi: Int): Bitmap {
        val w = mmToPx(210, dpi)
        val h = mmToPx(297, dpi)
        val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        drawTestPageContent(Canvas(bmp), w.toFloat(), h.toFloat())
        return bmp
    }

    private fun drawTestPageContent(canvas: Canvas, w: Float, h: Float) {
        canvas.drawColor(Color.WHITE)

        val titlePaint = Paint().apply {
            color = Color.BLACK
            textSize = w * 0.05f
            isFakeBoldText = true
            textAlign = Paint.Align.CENTER
        }
        val bodyPaint = Paint().apply {
            color = Color.DKGRAY
            textSize = w * 0.025f
            textAlign = Paint.Align.CENTER
        }
        val borderPaint = Paint().apply {
            color = Color.BLACK
            style = Paint.Style.STROKE
            strokeWidth = w * 0.004f
        }

        canvas.drawRect(w * 0.08f, h * 0.08f, w * 0.92f, h * 0.92f, borderPaint)
        canvas.drawText("EPrint Test Page", w / 2f, h * 0.35f, titlePaint)
        canvas.drawText("If you can read this, printing works.", w / 2f, h * 0.40f, bodyPaint)
        val timestamp = java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", java.util.Locale.US).format(java.util.Date())
        canvas.drawText(timestamp, w / 2f, h * 0.44f, bodyPaint)
    }

    // ── USB helpers ──────────────────────────────────────────────────────

    private fun isPrinterDevice(device: UsbDevice): Boolean {
        // Standard USB printer class (class 7)
        if (device.deviceClass == UsbConstants.USB_CLASS_PRINTER) return true
        for (i in 0 until device.interfaceCount) {
            if (device.getInterface(i).interfaceClass == UsbConstants.USB_CLASS_PRINTER) return true
        }
        // Fallback: Epson vendor ID (0x04B8 = 1208) — some Epson printers enumerate
        // as vendor-specific class but are still printers
        if (device.vendorId == 0x04B8) return true
        return false
    }

    private fun openUsbConnection(usbManager: UsbManager, device: UsbDevice) {
        var printerIface: UsbInterface? = null
        var outEp: UsbEndpoint? = null

        for (i in 0 until device.interfaceCount) {
            val iface = device.getInterface(i)
            if (iface.interfaceClass == UsbConstants.USB_CLASS_PRINTER) {
                for (j in 0 until iface.endpointCount) {
                    val ep = iface.getEndpoint(j)
                    if (ep.type == UsbConstants.USB_ENDPOINT_XFER_BULK &&
                        ep.direction == UsbConstants.USB_DIR_OUT) {
                        printerIface = iface
                        outEp = ep
                        break
                    }
                }
                if (outEp != null) break
            }
        }

        if (printerIface == null || outEp == null) {
            throw Exception("Cannot find printer USB interface/endpoint. Is the OTG cable plugged in correctly?")
        }

        val conn = usbManager.openDevice(device)
            ?: throw Exception("Failed to open USB device. Check OTG cable.")
        conn.claimInterface(printerIface, true)

        usbInterface = printerIface
        usbConnection = conn
        bulkOutEndpoint = outEp
    }

    private fun closeUsbConnection() {
        try { usbInterface?.let { usbConnection?.releaseInterface(it) } } catch (_: Exception) {}
        try { usbConnection?.close() } catch (_: Exception) {}
        usbConnection = null
        usbInterface = null
        bulkOutEndpoint = null
    }

    private fun sendRaw(data: ByteArray) {
        val conn = usbConnection ?: throw Exception("USB not connected")
        val ep = bulkOutEndpoint ?: throw Exception("No bulk-out endpoint")
        var offset = 0
        while (offset < data.size) {
            val chunk = min(ep.maxPacketSize * 16, data.size - offset)
            val sent = conn.bulkTransfer(ep, data, offset, chunk, 10_000)
            if (sent < 0) throw Exception("USB bulk transfer failed at byte $offset")
            offset += sent
        }
    }

    // ── Rendering helpers ────────────────────────────────────────────────

    private fun mmToPx(mm: Int, dpi: Int): Int =
        (mm.toDouble() / 25.4 * dpi).roundToInt()

    private fun renderPdfToBitmaps(
        ctx: Context, uri: String, pageW: Int, pageH: Int
    ): List<Bitmap> {
        val pfd = ctx.contentResolver.openFileDescriptor(Uri.parse(uri), "r")
            ?: throw Exception("Cannot open PDF: $uri")

        val renderer = PdfRenderer(pfd)
        val bitmaps = mutableListOf<Bitmap>()
        for (i in 0 until renderer.pageCount) {
            val page = renderer.openPage(i)
            val bmp = Bitmap.createBitmap(pageW, pageH, Bitmap.Config.ARGB_8888)
            val canvas = Canvas(bmp)
            canvas.drawColor(Color.WHITE)
            page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_PRINT)
            page.close()
            bitmaps.add(bmp)
        }
        renderer.close()
        pfd.close()
        return bitmaps
    }

    private fun loadImageBitmap(
        ctx: Context, uri: String, pageW: Int, pageH: Int
    ): Bitmap {
        val stream = ctx.contentResolver.openInputStream(Uri.parse(uri))
            ?: throw Exception("Cannot open image: $uri")
        val src = stream.use { BitmapFactory.decodeStream(it) }
            ?: throw Exception("Cannot decode image")

        val scale = min(pageW.toFloat() / src.width, pageH.toFloat() / src.height)
        val scaledW = (src.width * scale).roundToInt()
        val scaledH = (src.height * scale).roundToInt()
        val scaled = Bitmap.createScaledBitmap(src, scaledW, scaledH, true)
        src.recycle()

        val page = Bitmap.createBitmap(pageW, pageH, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(page)
        canvas.drawColor(Color.WHITE)
        canvas.drawBitmap(scaled, ((pageW - scaledW) / 2f), ((pageH - scaledH) / 2f), null)
        scaled.recycle()
        return page
    }

    private fun unsupportedPage(mimeType: String, pageW: Int, pageH: Int): Bitmap {
        val bmp = Bitmap.createBitmap(pageW, pageH, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        canvas.drawColor(Color.WHITE)
        // Draw a simple message (text drawing on Canvas needs Paint — skipped for brevity,
        // the white page itself signals "nothing to print" for unsupported types)
        return bmp
    }

    // ── ESC/P2 Raster encoder ────────────────────────────────────────────
    // Sends monochrome (1-bit) raster data in Epson ESC/P2 format.
    // Compatible with Epson inkjet printers in USB Printer Class mode.

    private fun bitmapToEscP2Raster(bitmap: Bitmap, dpi: Int): ByteArray {
        val width = bitmap.width
        val height = bitmap.height
        val bytesPerRow = ceil(width / 8.0).toInt()

        val out = ByteArrayOutputStream(height * bytesPerRow + 256)

        // ESC @ — Initialize printer (clear any previous job)
        out.write(byteArrayOf(0x1B, 0x40))

        // ESC (G — Select graphics mode (raster)
        //   params: 01 00 = length(1), 01 = raster mode
        out.write(byteArrayOf(0x1B, 0x28, 0x47, 0x01, 0x00, 0x01))

        // ESC (D — Set basic measurement unit
        //   unit = 3600 / dpi  (in units of 1/3600 inch)
        val unit = (3600 / dpi).toShort()
        out.write(byteArrayOf(0x1B, 0x28, 0x44, 0x04, 0x00,
            (unit.toInt() and 0xFF).toByte(),
            ((unit.toInt() shr 8) and 0xFF).toByte(),
            (unit.toInt() and 0xFF).toByte(),
            ((unit.toInt() shr 8) and 0xFF).toByte()))

        // ESC (C — Set page length in units
        val pageUnits = height  // 1 unit = 1/dpi inch = 1 pixel at our DPI
        out.write(byteArrayOf(0x1B, 0x28, 0x43, 0x04, 0x00,
            (pageUnits and 0xFF).toByte(),
            ((pageUnits shr 8) and 0xFF).toByte(),
            ((pageUnits shr 16) and 0xFF).toByte(),
            ((pageUnits shr 24) and 0xFF).toByte()))

        // ESC (i — Select ink (00 = black / K channel only)
        out.write(byteArrayOf(0x1B, 0x28, 0x69, 0x01, 0x00, 0x00))

        // Send each row as a 1-dot-high raster band
        val rowBuf = ByteArray(bytesPerRow)
        for (y in 0 until height) {
            rowBuf.fill(0)

            for (x in 0 until width) {
                val pixel = bitmap.getPixel(x, y)
                val r = Color.red(pixel)
                val g = Color.green(pixel)
                val b = Color.blue(pixel)
                // Luminance — dark pixel = print dot
                val lum = (0.299 * r + 0.587 * g + 0.114 * b).toInt()
                if (lum < 128) {
                    val byteIdx = x / 8
                    val bitIdx  = 7 - (x % 8)
                    rowBuf[byteIdx] = (rowBuf[byteIdx].toInt() or (1 shl bitIdx)).toByte()
                }
            }

            // ESC . — Transfer raster graphics
            //   m=0 (no compression), v=dpi, h=dpi, nlines=1, then 2-byte width in pixels
            out.write(0x1B); out.write(0x2E)
            out.write(0x00)               // no compression
            out.write(dpi and 0xFF)       // v_res (vertical)
            out.write(dpi and 0xFF)       // h_res (horizontal)
            out.write(0x01)               // nlines = 1
            out.write(width and 0xFF)     // dots per row LSB
            out.write((width shr 8) and 0xFF) // dots per row MSB
            out.write(rowBuf)
        }

        // FF — Form feed (eject page)
        out.write(0x0C)

        return out.toByteArray()
    }

    // ── PWG Raster encoder ───────────────────────────────────────────────
    // Produces a valid PWG Raster 2 file (magic "RaS2") with one page per
    // bitmap encoded as srgb_8 (24-bit RGB, uncompressed).
    // The Epson L6270 advertises srgb_8 support at 300 dpi.
    // cupsColorSpace=19 (CUPS_CSPACE_SRGB) is the correct value for sRGB.

    private fun buildPwgRasterDocument(
        bitmaps: List<Bitmap>,
        dpi: Int,
        paperWidthMm: Int,
        paperHeightMm: Int
    ): ByteArray {
        val out = ByteArrayOutputStream()

        // PWG Raster file magic
        out.write("RaS2".toByteArray(Charsets.US_ASCII))

        for (bitmap in bitmaps) {
            val w = bitmap.width
            val h = bitmap.height
            // sRGB_8: 3 bytes per pixel, padded to 4-byte boundary
            val rawBytesPerLine = w * 3
            val bytesPerLine    = (rawBytesPerLine + 3) / 4 * 4

            // Page header — exactly 1796 bytes (CUPS cupsPageHeader2_t)
            val hdr = ByteArray(1796)

            fun u32(off: Int, v: Int) {
                hdr[off]   = ((v shr 24) and 0xFF).toByte()
                hdr[off+1] = ((v shr 16) and 0xFF).toByte()
                hdr[off+2] = ((v shr 8)  and 0xFF).toByte()
                hdr[off+3] = (v and 0xFF).toByte()
            }
            fun f32(off: Int, v: Float) { u32(off, java.lang.Float.floatToIntBits(v)) }
            fun str(off: Int, v: String) {
                val b = v.toByteArray(Charsets.US_ASCII)
                System.arraycopy(b, 0, hdr, off, minOf(b.size, 63))
            }

            val wPts = w.toFloat() / dpi * 72f
            val hPts = h.toFloat() / dpi * 72f

            str(0,   "")                     // MediaClass (empty)
            str(64,  "")                     // MediaColor (empty)
            str(128, "stationery")           // MediaType
            u32(276, dpi)                    // HWResolution X
            u32(280, dpi)                    // HWResolution Y
            u32(284, 0);  u32(288, 0)        // ImagingBoundingBox left, bottom
            u32(292, wPts.toInt())            // ImagingBoundingBox right
            u32(296, hPts.toInt())            // ImagingBoundingBox top
            u32(340, 1)                             // NumCopies
            u32(352, wPts.toInt())                  // PageSize[0] — unsigned int (points)
            u32(356, hPts.toInt())                  // PageSize[1] — unsigned int (points)
            u32(372, w)                       // cupsWidth  (pixels)
            u32(376, h)                       // cupsHeight (pixels)
            u32(380, 0)                       // cupsMediaType
            u32(384, 8)                       // cupsBitsPerColor  (8 bits per channel)
            u32(388, 24)                      // cupsBitsPerPixel  (24 = RGB)
            u32(392, bytesPerLine)            // cupsBytesPerLine
            u32(396, 0)                       // cupsColorOrder (0 = chunky/interleaved)
            u32(400, 19)                      // cupsColorSpace  19 = CUPS_CSPACE_SRGB
            u32(404, 0)                       // cupsCompression (0 = none/uncompressed)
            u32(408, h)                       // cupsRowCount — required to equal scanline count for uncompressed data
            u32(420, 3)                       // cupsNumColors   (V2) — 3 for RGB
            f32(424, 1.0f)                    // cupsBorderlessScalingFactor
            f32(428, wPts); f32(432, hPts)   // cupsPageSize (V2, PostScript points)
            f32(436, 0f);   f32(440, 0f)     // cupsImagingBBox lower-left
            f32(444, wPts); f32(448, hPts)   // cupsImagingBBox upper-right
            str(1668, "Perceptual")           // cupsRenderingIntent
            str(1732, "iso_a4_210x297mm")     // cupsPageSizeName

            out.write(hdr)

            // Pixel data — sRGB_8: R, G, B per pixel, rows padded to bytesPerLine
            val pixels = IntArray(w * h)
            bitmap.getPixels(pixels, 0, w, 0, 0, w, h)

            val row = ByteArray(bytesPerLine) { 0xFF.toByte() }  // default white
            for (y in 0 until h) {
                for (x in 0 until w) {
                    val px = pixels[y * w + x]
                    row[x * 3 + 0] = ((px shr 16) and 0xFF).toByte()  // R
                    row[x * 3 + 1] = ((px shr 8)  and 0xFF).toByte()  // G
                    row[x * 3 + 2] = (px and 0xFF).toByte()            // B
                }
                // padding bytes stay 0xFF (white)
                out.write(row)
            }
        }

        return out.toByteArray()
    }

    // ── IPP helpers ──────────────────────────────────────────────────────

    private fun buildIppPrintJobRequest(
        printerUri: String,
        documentFormat: String,
        copies: Int,
        documentBytes: ByteArray,
        pageIndices: List<Int> = emptyList(),
        color: Boolean = true
    ): ByteArray {
        val out = ByteArrayOutputStream()

        // IPP/1.1 header
        out.write(0x01); out.write(0x01)          // version 1.1
        out.write(0x00); out.write(0x02)          // operation: Print-Job
        out.write(0x00); out.write(0x00); out.write(0x00); out.write(0x01) // request-id: 1

        // operation-attributes-tag (0x01)
        out.write(0x01)
        ippAttrStr(out, 0x47, "attributes-charset",          "utf-8")
        ippAttrStr(out, 0x48, "attributes-natural-language", "en")
        ippAttrStr(out, 0x45, "printer-uri",                 printerUri)
        ippAttrStr(out, 0x42, "job-name",                    "EPrint Job")
        ippAttrStr(out, 0x49, "document-format",             documentFormat)

        // job-attributes-tag (0x02)
        out.write(0x02)
        if (copies > 1) ippAttrInt(out, "copies", copies)
        ippAttrStr(out, 0x44, "print-color-mode", if (color) "color" else "monochrome")

        // page-ranges: convert 0-based indices to 1-based IPP rangeOfInteger pairs
        if (pageIndices.isNotEmpty()) {
            val sorted = pageIndices.map { it + 1 }.sorted()  // convert to 1-based
            // Collapse into contiguous ranges
            val ranges = mutableListOf<Pair<Int, Int>>()
            var start = sorted[0]; var end = sorted[0]
            for (i in 1 until sorted.size) {
                if (sorted[i] == end + 1) { end = sorted[i] }
                else { ranges.add(start to end); start = sorted[i]; end = sorted[i] }
            }
            ranges.add(start to end)

            // First range uses attribute name; additional use empty name (multi-value)
            for ((i, range) in ranges.withIndex()) {
                val nameBytes = if (i == 0) "page-ranges".toByteArray(Charsets.UTF_8) else byteArrayOf()
                out.write(0x33)  // rangeOfInteger value tag
                out.write((nameBytes.size shr 8) and 0xFF); out.write(nameBytes.size and 0xFF)
                if (nameBytes.isNotEmpty()) out.write(nameBytes)
                out.write(0x00); out.write(0x08)  // value-length = 8
                val (lo, hi) = range
                out.write((lo shr 24) and 0xFF); out.write((lo shr 16) and 0xFF)
                out.write((lo shr 8)  and 0xFF); out.write(lo and 0xFF)
                out.write((hi shr 24) and 0xFF); out.write((hi shr 16) and 0xFF)
                out.write((hi shr 8)  and 0xFF); out.write(hi and 0xFF)
            }
        }

        // end-of-attributes
        out.write(0x03)

        out.write(documentBytes)
        return out.toByteArray()
    }

    private fun ippAttrStr(out: ByteArrayOutputStream, tag: Int, name: String, value: String) {
        val n = name.toByteArray(Charsets.UTF_8)
        val v = value.toByteArray(Charsets.UTF_8)
        out.write(tag)
        out.write((n.size shr 8) and 0xFF); out.write(n.size and 0xFF)
        out.write(n)
        out.write((v.size shr 8) and 0xFF); out.write(v.size and 0xFF)
        out.write(v)
    }

    /** Writes a 1setOf attribute — the first value carries the name, later values in
     *  the same set repeat the tag with a zero-length name, per the IPP encoding spec. */
    private fun ippAttrStrList(out: ByteArrayOutputStream, tag: Int, name: String, values: List<String>) {
        values.forEachIndexed { i, value ->
            val n = if (i == 0) name.toByteArray(Charsets.UTF_8) else ByteArray(0)
            val v = value.toByteArray(Charsets.UTF_8)
            out.write(tag)
            out.write((n.size shr 8) and 0xFF); out.write(n.size and 0xFF)
            out.write(n)
            out.write((v.size shr 8) and 0xFF); out.write(v.size and 0xFF)
            out.write(v)
        }
    }

    private fun ippAttrInt(out: ByteArrayOutputStream, name: String, value: Int) {
        val n = name.toByteArray(Charsets.UTF_8)
        out.write(0x21)  // integer tag
        out.write((n.size shr 8) and 0xFF); out.write(n.size and 0xFF)
        out.write(n)
        out.write(0x00); out.write(0x04)  // value-length = 4
        out.write((value shr 24) and 0xFF)
        out.write((value shr 16) and 0xFF)
        out.write((value shr 8) and 0xFF)
        out.write(value and 0xFF)
    }

    private fun parseIppStatus(response: ByteArray): Int {
        // A too-short/garbled response (partial read, network glitch) must
        // read as an error, not success (0x0000) — checkPrinterStatus in
        // particular would otherwise report the printer as "ready" from a
        // response that was never actually valid.
        if (response.size < 4) return 0x0500 // server-error-internal-error
        return ((response[2].toInt() and 0xFF) shl 8) or (response[3].toInt() and 0xFF)
    }

    private fun ippErrorMessage(response: ByteArray, status: Int): String {
        val statusMessage = parseIppAttributeValues(response, "status-message").firstOrNull()
        val suffix = if (statusMessage != null) " — printer says: \"$statusMessage\"" else " (printer gave no status-message)"
        return "IPP error status: 0x${status.toString(16)}$suffix"
    }

    private fun noResult(msg: String) = mapOf(
        "found" to false, "name" to "", "vendorId" to 0, "productId" to 0, "message" to msg
    )
}
