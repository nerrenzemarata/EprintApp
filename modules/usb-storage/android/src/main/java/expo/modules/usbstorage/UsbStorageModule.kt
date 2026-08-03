package expo.modules.usbstorage

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.storage.StorageManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.Promise
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream

// PDF only from USB drives, by design — untrusted removable media is the
// highest-risk file source this kiosk accepts, and DOC/DOCX/image handling
// pulls in more parsing surface than a straight PDF render does.
private val PRINTABLE_EXT = setOf("pdf")

class UsbStorageModule : Module() {
    private var receiver: BroadcastReceiver? = null

    override fun definition() = ModuleDefinition {
        Name("UsbStorage")
        Events("onUsbMounted", "onUsbUnmounted")

        OnCreate { registerReceiver() }
        OnDestroy { unregisterReceiver() }

        AsyncFunction("getFiles") { promise: Promise ->
            try {
                promise.resolve(listUsbFiles())
            } catch (e: Exception) {
                promise.reject("USB_ERROR", e.message ?: "Failed to list files", e)
            }
        }

        AsyncFunction("copyToCache") { path: String, promise: Promise ->
            Thread {
                try {
                    val src  = File(path)
                    val cacheDir = appContext.reactContext?.cacheDir
                        ?: throw Exception("No cache directory")
                    val dest = File(cacheDir, "usb_${System.currentTimeMillis()}_${src.name}")
                    FileInputStream(src).use { input ->
                        FileOutputStream(dest).use { output ->
                            input.copyTo(output, bufferSize = 65_536)
                        }
                    }
                    promise.resolve("file://${dest.absolutePath}")
                } catch (e: Exception) {
                    promise.reject("COPY_ERROR", e.message ?: "Copy failed", e)
                }
            }.start()
        }

        AsyncFunction("isUsbMounted") { promise: Promise ->
            promise.resolve(getUsbRoot() != null)
        }
    }

    // ── USB root detection ──────────────────────────────────────────────

    private fun getUsbRoot(): File? {
        val ctx = appContext.reactContext ?: return null
        val sm  = ctx.getSystemService(Context.STORAGE_SERVICE) as StorageManager

        // Android 11+ — official API
        if (Build.VERSION.SDK_INT >= 30) {
            for (vol in sm.storageVolumes) {
                if (vol.isRemovable && vol.state == Environment.MEDIA_MOUNTED) {
                    val dir = vol.directory
                    if (dir != null && dir.canRead()) return dir
                }
            }
        }

        // Android 6–10 fallback — scan /storage/ for non-emulated volumes
        File("/storage").listFiles()?.forEach { f ->
            if (f.name == "emulated" || f.name == "self") return@forEach
            if (f.isDirectory && f.canRead()) return f
        }

        // Last resort — /mnt/media_rw/
        File("/mnt/media_rw").listFiles()?.forEach { f ->
            if (f.isDirectory && f.canRead()) return f
        }

        return null
    }

    // ── File listing ────────────────────────────────────────────────────

    private fun listUsbFiles(): List<Map<String, Any>> {
        val root = getUsbRoot() ?: return emptyList()
        val files = mutableListOf<File>()
        scanDir(root, files, 0)
        return files
            .sortedWith(compareBy({ !it.extension.equals("pdf", ignoreCase = true) }, { it.name }))
            .map {
                mapOf(
                    "name"     to it.name,
                    "path"     to it.absolutePath,
                    "size"     to it.length(),
                    "mimeType" to mimeFor(it.extension.lowercase())
                )
            }
    }

    private fun scanDir(dir: File, out: MutableList<File>, depth: Int) {
        if (depth > 3) return
        (dir.listFiles() ?: return).forEach { f ->
            when {
                f.isFile && f.extension.lowercase() in PRINTABLE_EXT -> out.add(f)
                f.isDirectory && !f.name.startsWith(".") -> scanDir(f, out, depth + 1)
            }
        }
    }

    private fun mimeFor(ext: String) = when (ext) {
        "pdf"        -> "application/pdf"
        "jpg", "jpeg"-> "image/jpeg"
        "png"        -> "image/png"
        "doc"        -> "application/msword"
        "docx"       -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        else         -> "application/octet-stream"
    }

    // ── BroadcastReceiver for USB insert / eject ────────────────────────

    private fun registerReceiver() {
        val ctx = appContext.reactContext ?: return
        receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                when (intent.action) {
                    Intent.ACTION_MEDIA_MOUNTED -> {
                        // Give filesystem 1.2 s to settle before listing
                        Handler(Looper.getMainLooper()).postDelayed({
                            try {
                                sendEvent("onUsbMounted", mapOf("files" to listUsbFiles()))
                            } catch (_: Exception) {}
                        }, 1200L)
                    }
                    Intent.ACTION_MEDIA_REMOVED,
                    Intent.ACTION_MEDIA_EJECT,
                    Intent.ACTION_MEDIA_UNMOUNTED -> {
                        sendEvent("onUsbUnmounted", emptyMap<String, Any>())
                    }
                }
            }
        }
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_MEDIA_MOUNTED)
            addAction(Intent.ACTION_MEDIA_REMOVED)
            addAction(Intent.ACTION_MEDIA_EJECT)
            addAction(Intent.ACTION_MEDIA_UNMOUNTED)
            addDataScheme("file")
        }
        ctx.registerReceiver(receiver, filter)
    }

    private fun unregisterReceiver() {
        try { appContext.reactContext?.unregisterReceiver(receiver) } catch (_: Exception) {}
        receiver = null
    }
}
