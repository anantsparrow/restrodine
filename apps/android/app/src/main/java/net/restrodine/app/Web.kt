package net.restrodine.app

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Message
import android.print.PrintManager
import android.provider.MediaStore
import android.util.Base64
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.view.View
import android.widget.Toast
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.File

/**
 * Android 15 draws apps edge to edge, under the status bar and the navigation bar. Restrodine's screens
 * start below the status bar, end above the navigation bar, and shrink above the keyboard, on a white bar
 * with dark status icons.
 */
fun fitSystemBars(activity: Activity, root: View) {
    root.setBackgroundColor(android.graphics.Color.WHITE)
    WindowCompat.getInsetsController(activity.window, root).apply {
        isAppearanceLightStatusBars = true
        isAppearanceLightNavigationBars = true
    }
    ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
        val b = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
        v.setPadding(b.left, b.top, b.right, b.bottom)
        WindowInsetsCompat.CONSUMED
    }
}

/**
 * What every Restrodine WebView shares: settings, and the rule that nothing leaves the app.
 *   - Restrodine's own pages (the app's address, and restrodine.net links) load right here.
 *   - Other web pages (payment pages, help links) open in BrowserActivity, still inside the app.
 *   - Links meant for another app (tel:, mailto:, whatsapp:, upi:) go to that app.
 */
object Web {
    private val ownHosts = setOf("restrodine.net", "www.restrodine.net")

    @SuppressLint("SetJavaScriptEnabled")
    fun configure(view: WebView) {
        val s = view.settings
        s.javaScriptEnabled = true
        s.domStorageEnabled = true
        s.mediaPlaybackRequiresUserGesture = false // kitchen and new-order sounds
        s.textZoom = 100
        s.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        s.setSupportMultipleWindows(true)
        s.javaScriptCanOpenWindowsAutomatically = true
        s.userAgentString = "${s.userAgentString} RestrodineAndroid/${BuildConfig.VERSION_NAME}"
        CookieManager.getInstance().setAcceptCookie(true)
    }

    /** A Restrodine address as the app's own (restrodine.net/app/... -> http://127.0.0.1:47830/app/...), or null. */
    fun own(url: Uri): String? {
        val host = url.host ?: return null
        if (url.scheme == "http" && (host == "127.0.0.1" || host == "localhost")) {
            // The app's address, or the screens' own port (a redirect that went the wrong way): the app's address.
            return if (url.port == Runtime.PROXY_PORT && host == "127.0.0.1") url.toString()
            else Runtime.ORIGIN + (url.encodedPath ?: "/") + (url.encodedQuery?.let { "?$it" } ?: "") + (url.encodedFragment?.let { "#$it" } ?: "")
        }
        if (url.scheme == "https" && host in ownHosts && !(url.path ?: "").startsWith("/downloads/")) {
            return Runtime.ORIGIN + (url.encodedPath ?: "/") + (url.encodedQuery?.let { "?$it" } ?: "") + (url.encodedFragment?.let { "#$it" } ?: "")
        }
        return null
    }

    /** Opens a link that isn't one of Restrodine's own pages. */
    fun openOutside(activity: Activity, url: Uri) {
        when (url.scheme) {
            "http", "https" -> activity.startActivity(Intent(activity, BrowserActivity::class.java).setData(url))
            "intent" -> try {
                val i = Intent.parseUri(url.toString(), Intent.URI_INTENT_SCHEME)
                try { activity.startActivity(i) } catch (_: ActivityNotFoundException) {
                    i.getStringExtra("browser_fallback_url")?.let { openOutside(activity, Uri.parse(it)) }
                }
            } catch (_: Exception) {}
            "blob", "data", "about", "javascript" -> {}
            else -> try { activity.startActivity(Intent(Intent.ACTION_VIEW, url)) } catch (_: ActivityNotFoundException) {
                Toast.makeText(activity, "No app on this phone opens this link.", Toast.LENGTH_SHORT).show()
            }
        }
    }

    /** window.open from a page: our own pages (print views) open in a window inside the app, the rest outside. */
    fun createWindow(activity: Activity, view: WebView, resultMsg: Message): Boolean {
        val probe = WebView(activity)
        probe.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(v: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                val mine = own(url)
                if (mine != null) activity.startActivity(Intent(activity, BrowserActivity::class.java).setData(Uri.parse(mine)).putExtra(BrowserActivity.OWN, true))
                else openOutside(activity, url)
                v.destroy()
                return true
            }
        }
        (resultMsg.obj as WebView.WebViewTransport).webView = probe
        resultMsg.sendToTarget()
        return true
    }

    /**
     * The screens' bridge (window.restrodineDesktop, the same one the Windows app gives them), window.print
     * and file downloads, for the app's own address only.
     */
    fun injectBridge(activity: Activity, view: WebView) {
        view.addJavascriptInterface(AndroidBridge(activity, view), "RestrodineAndroid")
        val js = """
            (function () {
              if (window.restrodineDesktop) return;
              // The key is asked for on each call: this script is made when the screen opens, before the app has one.
              function key() { try { return RestrodineAndroid.appKey(); } catch (e) { return ""; } }
              function call(p, m) {
                return fetch(p, { method: m || "GET", headers: { "X-App-Key": key() } }).then(function (r) {
                  if (!r.ok) throw new Error("app status " + r.status);
                  return r.json();
                });
              }
              var listeners = [], last = "";
              setInterval(function () {
                if (!listeners.length) return;
                call("/__app/status").then(function (s) { var j = JSON.stringify(s); if (j !== last) { last = j; listeners.forEach(function (cb) { cb(s); }); } }).catch(function () {});
              }, 2500);
              window.restrodineDesktop = {
                version: ${org.json.JSONObject.quote(BuildConfig.VERSION_NAME)},
                platform: "android",
                status: function () { return call("/__app/status"); },
                syncNow: function () { return call("/__app/sync", "POST"); },
                scanPrinters: function () { return call("/__app/scan-printers", "POST"); },
                onStatus: function (cb) {
                  listeners.push(cb);
                  call("/__app/status").then(cb).catch(function () {});
                  return function () { listeners = listeners.filter(function (x) { return x !== cb; }); };
                }
              };
              window.print = function () { RestrodineAndroid.print(document.title || "Restrodine"); };
              function save(a) {
                var href = a.href;
                if (!/^(blob:|data:)/.test(href)) return false;
                fetch(href).then(function (r) { return r.blob(); }).then(function (b) {
                  var fr = new FileReader();
                  fr.onload = function () { RestrodineAndroid.save(a.getAttribute("download") || "download", b.type || "application/octet-stream", String(fr.result).split(",")[1] || ""); };
                  fr.readAsDataURL(b);
                });
                return true;
              }
              var click = HTMLAnchorElement.prototype.click;
              HTMLAnchorElement.prototype.click = function () { if (this.hasAttribute("download") && save(this)) return; return click.call(this); };
              document.addEventListener("click", function (e) {
                var a = e.target && e.target.closest && e.target.closest("a[download]");
                if (a && save(a)) e.preventDefault();
              }, true);
            })();
        """.trimIndent()
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(view, js, setOf(Runtime.ORIGIN))
        } else {
            // Older WebViews: add it when each page starts (see MainActivity's client).
            view.tag = js
        }
    }
}

/** What the pages can ask of the app. */
class AndroidBridge(private val activity: Activity, private val view: WebView) {
    /** The key for the app's own calls (/__app/...), made when the app starts. */
    @JavascriptInterface
    fun appKey(): String = Runtime.appKey

    @JavascriptInterface
    fun print(title: String) {
        activity.runOnUiThread {
            val pm = activity.getSystemService(PrintManager::class.java)
            val name = title.take(60).ifBlank { "Restrodine" }
            pm.print(name, view.createPrintDocumentAdapter(name), null)
        }
    }

    @JavascriptInterface
    fun save(name: String, mime: String, base64: String) {
        val bytes = try { Base64.decode(base64, Base64.DEFAULT) } catch (_: Exception) { return }
        val clean = name.replace(Regex("[\\\\/:*?\"<>|]"), "_").take(100).ifBlank { "download" }
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, clean)
                    put(MediaStore.Downloads.MIME_TYPE, mime)
                }
                val uri = activity.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: throw IllegalStateException()
                activity.contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
                toast("Saved $clean to Downloads")
            } else {
                val dir = activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: activity.filesDir
                File(dir, clean).writeBytes(bytes)
                toast("Saved $clean")
            }
        } catch (_: Exception) {
            toast("Couldn't save $clean")
        }
    }

    private fun toast(msg: String) = activity.runOnUiThread { Toast.makeText(activity, msg, Toast.LENGTH_SHORT).show() }
}
