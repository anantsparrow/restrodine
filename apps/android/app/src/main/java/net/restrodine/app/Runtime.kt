package net.restrodine.app

import android.content.Context
import android.net.ConnectivityManager
import android.os.Build
import android.system.Os
import android.util.Log
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.ServerSocket
import java.net.URL
import java.security.SecureRandom
import java.util.UUID
import java.util.zip.ZipInputStream

/**
 * Everything Restrodine runs on the phone, started in order:
 *   1. the bundle (screens + Node runtime) unpacked from the APK, on first start and after updates,
 *   2. the print service (Bluetooth and USB printers, for the engine),
 *   3. Node: the router on http://127.0.0.1:47830, the screens and the local database,
 *   4. the Go engine (offline billing and sync), once the database answers; restarted if it stops.
 */
object Runtime {
    const val PROXY_PORT = 47830
    const val ORIGIN = "http://127.0.0.1:$PROXY_PORT"
    private const val CLOUD_API = "https://restrodine.net/api"
    private const val TAG = "Restrodine"

    enum class Phase { STOPPED, STARTING, READY, FAILED }

    @Volatile var phase = Phase.STOPPED; private set
    @Volatile var message = ""; private set
    @Volatile var appKey = ""; private set
    private val listeners = mutableListOf<() -> Unit>()
    private var nodeStarted = false
    @Volatile private var stopping = false
    private var engine: Process? = null
    var printServer: PrintServer? = null; private set

    fun onChange(l: () -> Unit) = synchronized(listeners) { listeners += l }
    fun removeListener(l: () -> Unit) = synchronized(listeners) { listeners -= l }
    private fun set(p: Phase, msg: String = "") {
        phase = p; message = msg
        synchronized(listeners) { listeners.toList() }.forEach { it() }
    }

    @Synchronized
    fun start(ctx: Context) {
        if (phase == Phase.STARTING || phase == Phase.READY) return
        set(Phase.STARTING, "Starting Restrodine…")
        Thread({
            try { boot(ctx.applicationContext) } catch (e: Throwable) {
                Log.e(TAG, "start failed", e)
                set(Phase.FAILED, e.message ?: e.toString())
            }
        }, "restrodine-start").start()
    }

    private fun boot(ctx: Context) {
        val files = ctx.filesDir
        val logs = File(files, "logs").apply { mkdirs() }
        val bundle = unpack(ctx)

        val keys = SecureRandom()
        fun key() = ByteArray(24).also { keys.nextBytes(it) }.joinToString("") { "%02x".format(it) }
        appKey = key()
        val edgeKey = key()
        val nativeKey = key()
        val webPort = freePort()
        val edgePort = freePort()
        val socketDir = File(files, "pgsock").apply { mkdirs() }

        val ps = PrintServer(ctx, nativeKey).also { it.start() }
        printServer = ps

        val prefs = ctx.getSharedPreferences("restrodine", Context.MODE_PRIVATE)
        val installId = prefs.getString("installId", null) ?: UUID.randomUUID().toString().also { prefs.edit().putString("installId", it).apply() }
        val version = BuildConfig.VERSION_NAME
        val config = JSONObject()
            .put("version", version)
            .put("cloudApi", CLOUD_API)
            .put("proxyPort", PROXY_PORT)
            .put("webPort", webPort)
            .put("edgePort", edgePort)
            .put("edgeKey", edgeKey)
            .put("appKey", appKey)
            .put("dataDir", File(files, "data").apply { mkdirs() }.absolutePath)
            .put("pgSocketDir", socketDir.absolutePath)
            .put("webDir", File(bundle, "web").absolutePath)
            .put("installId", installId)
            .put("deviceName", "${Build.MANUFACTURER} ${Build.MODEL}".trim())
        val configFile = File(files, "runtime-config.json").apply { writeText(config.toString()) }

        if (!nodeStarted) {
            nodeStarted = true
            Os.setenv("TMPDIR", ctx.cacheDir.absolutePath, true)
            Os.setenv("HOME", files.absolutePath, true)
            set(Phase.STARTING, "Opening the restaurant on this phone…")
            Thread({
                val wasReady: Boolean
                try {
                    val code = NodeBridge.startNode(arrayOf("node", File(bundle, "runtime/main.mjs").absolutePath, configFile.absolutePath))
                    Log.e(TAG, "node exited $code")
                    wasReady = phase == Phase.READY
                    if (!wasReady) set(Phase.FAILED, "The app stopped while starting (code $code).")
                } catch (e: Throwable) {
                    // e.g. a native library missing from the APK: say so on screen instead of closing the app.
                    Log.e(TAG, "node failed", e)
                    File(logs, "crash.txt").writeText(Log.getStackTraceString(e))
                    set(Phase.FAILED, e.message ?: e.toString())
                    return@Thread
                }
                // Node can't be started twice in one process. Once it had been running, start the app again
                // from scratch (the service is sticky); while starting, the screen shows the error and Try again.
                if (wasReady) android.os.Process.killProcess(android.os.Process.myPid())
            }, "restrodine-node").apply { isDaemon = true }.start()
        }

        // The database comes first: the engine sets itself up in it.
        val deadline = System.currentTimeMillis() + 180_000
        while (true) {
            if (phase == Phase.FAILED) return // Node didn't start: its error is already on screen
            val h = getJson("$ORIGIN/__app/health")
            if (h?.optBoolean("database") == true) break
            if (System.currentTimeMillis() > deadline) throw IllegalStateException("The local database didn't start. ${h?.optString("databaseError") ?: ""}".trim())
            Thread.sleep(300)
        }

        val env = mapOf(
            "DATABASE_URL" to "postgres://postgres@/postgres?host=${socketDir.absolutePath}&sslmode=disable",
            "RD_PGLITE" to "1",
            "API_ADDR" to "127.0.0.1:$edgePort",
            "RD_CLOUD_URL" to CLOUD_API,
            // Links on bills (QR codes, guest pages) always point at the website, never at this phone.
            "WEB_URL" to CLOUD_API.removeSuffix("/api"),
            "RD_LOCAL_API" to "$ORIGIN/api",
            "RD_EDGE_KEY" to edgeKey,
            "RD_APP_VERSION" to version,
            "MEDIA_DIR" to File(files, "data/media").apply { mkdirs() }.absolutePath,
            "APP_ENV" to "desktop",
            "RD_NATIVE_PRINT" to "http://127.0.0.1:${ps.listeningPort}",
            "RD_NATIVE_KEY" to nativeKey,
            "RD_DNS" to dnsServers(ctx),
            "TMPDIR" to ctx.cacheDir.absolutePath,
        )
        val exe = File(ctx.applicationInfo.nativeLibraryDir, "librdengine.so")
        Thread({ superviseEngine(exe, env, File(logs, "engine.log"), files) }, "restrodine-engine").apply { isDaemon = true }.start()

        set(Phase.STARTING, "Starting Restrodine…")
        // Ready only when the screens answer: opening the page before that showed an error and stayed there.
        val ready = System.currentTimeMillis() + 180_000
        while (true) {
            if (phase == Phase.FAILED) return
            val h = getJson("$ORIGIN/__app/health")
            if (h?.optBoolean("screens") == true) break
            val err = h?.optString("screensError").orEmpty()
            if (err.isNotEmpty() || System.currentTimeMillis() > ready) {
                val errs = h?.optJSONArray("errors")
                val last = if (errs != null && errs.length() > 0) errs.optString(errs.length() - 1) else ""
                throw IllegalStateException("The screens didn't start. ${err.ifEmpty { last }}".trim())
            }
            Thread.sleep(300)
        }
        set(Phase.READY)
    }

    private fun superviseEngine(exe: File, env: Map<String, String>, log: File, dir: File) {
        while (!stopping) {
            val pb = ProcessBuilder(exe.absolutePath).directory(dir).redirectErrorStream(true)
                .redirectOutput(ProcessBuilder.Redirect.appendTo(log))
            pb.environment().putAll(env)
            val p = try { pb.start() } catch (e: Exception) {
                Log.e(TAG, "engine start", e); Thread.sleep(3000); continue
            }
            engine = p
            val code = p.waitFor()
            Log.w(TAG, "engine exited $code")
            if (log.length() > 5_000_000) log.renameTo(File(log.path + ".old"))
            Thread.sleep(2000)
        }
    }

    /** Status for the notification: the same JSON the screens' status pill shows. */
    fun status(): JSONObject? = if (phase == Phase.READY) getJson("$ORIGIN/__app/status") else null

    fun syncNow() { post("$ORIGIN/__app/sync") }

    // ------------------------------------------------------------------ helpers

    /** Unpacks assets/bundle.zip into files/bundle, when the APK carries a different bundle than last time. */
    private fun unpack(ctx: Context): File {
        val dest = File(ctx.filesDir, "bundle")
        val want = ctx.assets.open("bundle.version").bufferedReader().readText().trim()
        val have = File(dest, ".version").takeIf { it.exists() }?.readText()?.trim()
        if (want == have) return dest
        set(Phase.STARTING, "Setting up Restrodine on this phone (first start only)…")
        val tmp = File(ctx.filesDir, "bundle.tmp")
        tmp.deleteRecursively()
        tmp.mkdirs()
        ZipInputStream(ctx.assets.open("bundle.zip").buffered()).use { zip ->
            while (true) {
                val e = zip.nextEntry ?: break
                val f = File(tmp, e.name)
                if (!f.canonicalPath.startsWith(tmp.canonicalPath + File.separator)) continue
                if (e.isDirectory) { f.mkdirs(); continue }
                f.parentFile?.mkdirs()
                FileOutputStream(f).use { zip.copyTo(it) }
            }
        }
        File(tmp, ".version").writeText(want)
        dest.deleteRecursively()
        if (!tmp.renameTo(dest)) throw IllegalStateException("Couldn't set up Restrodine's files on this phone.")
        return dest
    }

    private fun freePort(): Int = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { it.localPort }

    private fun dnsServers(ctx: Context): String = try {
        val cm = ctx.getSystemService(ConnectivityManager::class.java)
        cm.getLinkProperties(cm.activeNetwork)?.dnsServers?.joinToString(",") { it.hostAddress ?: "" } ?: ""
    } catch (_: Exception) { "" }

    private fun request(url: String, method: String): JSONObject? = try {
        val c = URL(url).openConnection() as HttpURLConnection
        c.requestMethod = method
        c.connectTimeout = 2000
        c.readTimeout = if (method == "POST") 200_000 else 4000
        c.setRequestProperty("X-App-Key", appKey)
        if (method == "POST") { c.doOutput = true; c.outputStream.close() }
        if (c.responseCode == 200) JSONObject(c.inputStream.bufferedReader().readText()) else null
    } catch (_: Exception) { null }

    private fun getJson(url: String) = request(url, "GET")
    private fun post(url: String) = request(url, "POST")
}
