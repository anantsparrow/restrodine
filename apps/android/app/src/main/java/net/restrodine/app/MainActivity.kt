package net.restrodine.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Message
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts

/**
 * The one screen: Restrodine's pages, served on the phone by the app itself (http://127.0.0.1:47830), so
 * they keep working without internet. Owners, managers, cashiers and waiters all use this same app: what
 * they see depends on who signs in, exactly like on the website.
 */
class MainActivity : ComponentActivity() {
    private lateinit var web: WebView
    private lateinit var cover: LinearLayout
    private lateinit var coverText: TextView
    private lateinit var retry: Button
    private var loaded = false
    private var fileCallback: ValueCallback<Array<Uri>>? = null

    private val pickFiles = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        fileCallback?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(r.resultCode, r.data))
        fileCallback = null
    }
    private val askPermissions = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {}

    private val onRuntime: () -> Unit = { runOnUiThread { render() } }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val root = FrameLayout(this)
        web = WebView(this)
        Web.configure(web)
        Web.injectBridge(this, web)
        web.webViewClient = Client()
        web.webChromeClient = Chrome()
        web.visibility = View.INVISIBLE
        root.addView(web, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

        cover = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundColor(getColor(R.color.background))
            val pad = (32 * resources.displayMetrics.density).toInt()
            setPadding(pad, pad, pad, pad)
        }
        cover.addView(TextView(this).apply {
            text = "Restrodine"; textSize = 24f; setTextColor(getColor(R.color.ink)); gravity = Gravity.CENTER
        })
        cover.addView(ProgressBar(this).apply { isIndeterminate = true }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = 48; bottomMargin = 24 })
        coverText = TextView(this).apply { textSize = 15f; setTextColor(getColor(R.color.muted)); gravity = Gravity.CENTER }
        cover.addView(coverText)
        retry = Button(this).apply {
            text = "Try again"; visibility = View.GONE
            setOnClickListener { android.os.Process.killProcess(android.os.Process.myPid()) }
        }
        cover.addView(retry)
        root.addView(cover, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(root)
        fitSystemBars(this, root)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (web.canGoBack()) web.goBack() else moveTaskToBack(true) // keep running for printing and sync
            }
        })

        askOnce()
        Runtime.onChange(onRuntime)
        RuntimeService.start(this)
        savedInstanceState?.let { web.restoreState(it) }
        render()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    override fun onDestroy() {
        Runtime.removeListener(onRuntime)
        web.destroy()
        super.onDestroy()
    }

    private fun render() {
        when (Runtime.phase) {
            Runtime.Phase.READY -> {
                if (!loaded) { loaded = true; web.loadUrl(Runtime.ORIGIN + "/app") }
            }
            Runtime.Phase.FAILED -> {
                coverText.text = "Restrodine couldn't start on this phone.\n\n${Runtime.message.take(700)}"
                coverText.setTextIsSelectable(true)
                retry.visibility = View.VISIBLE
                cover.visibility = View.VISIBLE
            }
            else -> coverText.text = Runtime.message.ifEmpty { "Starting Restrodine…" }
        }
    }

    /** Notifications (status), and Bluetooth for printers: asked once, at first start. */
    private fun askOnce() {
        val want = mutableListOf<String>()
        if (Build.VERSION.SDK_INT >= 33) want += Manifest.permission.POST_NOTIFICATIONS
        if (Build.VERSION.SDK_INT >= 31) want += Manifest.permission.BLUETOOTH_CONNECT
        val missing = want.filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if (missing.isNotEmpty()) askPermissions.launch(missing.toTypedArray())
    }

    private inner class Client : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val url = request.url
            val mine = Web.own(url)
            if (mine != null) {
                if (mine == url.toString()) return false
                view.loadUrl(mine); return true
            }
            Web.openOutside(this@MainActivity, url)
            return true
        }

        override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
            (view.tag as? String)?.let { if (url?.startsWith(Runtime.ORIGIN) == true) view.evaluateJavascript(it, null) }
        }

        override fun onPageFinished(view: WebView, url: String?) {
            if (url?.startsWith(Runtime.ORIGIN) == true && view.visibility != View.VISIBLE) {
                view.visibility = View.VISIBLE
                cover.visibility = View.GONE
            }
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            // The local server restarting: try the page again in a moment instead of showing an error page.
            if (request.isForMainFrame && request.url.toString().startsWith(Runtime.ORIGIN)) {
                view.postDelayed({ view.reload() }, 1500)
            }
        }
    }

    private inner class Chrome : WebChromeClient() {
        override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            fileCallback?.onReceiveValue(null)
            fileCallback = callback
            return try { pickFiles.launch(params.createIntent()); true } catch (_: Exception) { fileCallback = null; false }
        }

        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean =
            Web.createWindow(this@MainActivity, view, resultMsg)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        // A USB printer plugged in: nothing to open, the printers page finds it.
    }
}
