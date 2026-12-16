package net.restrodine.app

import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.os.Message
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback

/**
 * Web pages opened from Restrodine (a payment page, help, a print view) shown inside the app, with a bar
 * to close them: the user never lands in a separate browser.
 */
class BrowserActivity : ComponentActivity() {
    private lateinit var web: WebView
    private lateinit var title: TextView
    private lateinit var progress: ProgressBar

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val url = intent.data ?: run { finish(); return }
        val own = intent.getBooleanExtra(OWN, false)
        val d = resources.displayMetrics.density

        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding((4 * d).toInt(), 0, (16 * d).toInt(), 0)
            setBackgroundColor(getColor(R.color.background))
            elevation = 2 * d
        }
        bar.addView(ImageButton(this).apply {
            setImageResource(android.R.drawable.ic_menu_close_clear_cancel)
            background = null
            contentDescription = "Close"
            setOnClickListener { finish() }
        }, LinearLayout.LayoutParams((48 * d).toInt(), (48 * d).toInt()))
        title = TextView(this).apply {
            textSize = 15f; setTextColor(getColor(R.color.ink)); maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            text = url.host ?: ""
        }
        bar.addView(title, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        root.addView(bar, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, (52 * d).toInt()))
        progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply { max = 100 }
        root.addView(progress, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, (3 * d).toInt()))

        web = WebView(this)
        Web.configure(web)
        if (own) Web.injectBridge(this, web)
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val u = request.url
                if (u.scheme == "http" || u.scheme == "https") {
                    // Back to a Restrodine page (a payment finished): return to the app's own screen.
                    val mine = Web.own(u)
                    if (mine != null && !own) {
                        startActivity(android.content.Intent(this@BrowserActivity, MainActivity::class.java)
                            .addFlags(android.content.Intent.FLAG_ACTIVITY_CLEAR_TOP or android.content.Intent.FLAG_ACTIVITY_SINGLE_TOP))
                        finish(); return true
                    }
                    if (mine != null && mine != u.toString()) { view.loadUrl(mine); return true }
                    return false
                }
                Web.openOutside(this@BrowserActivity, u)
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                (view.tag as? String)?.let { if (url?.startsWith(Runtime.ORIGIN) == true) view.evaluateJavascript(it, null) }
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView, p: Int) {
                progress.progress = p
                progress.visibility = if (p >= 100) View.INVISIBLE else View.VISIBLE
            }
            override fun onReceivedTitle(view: WebView, t: String?) { if (!t.isNullOrBlank()) title.text = t }
            override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message) =
                Web.createWindow(this@BrowserActivity, view, resultMsg)
            override fun onCloseWindow(window: WebView) = finish()
        }
        root.addView(web, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        setContentView(root)
        fitSystemBars(this, root)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() { if (web.canGoBack()) web.goBack() else finish() }
        })
        web.loadUrl(url.toString())
    }

    override fun onDestroy() {
        web.destroy()
        super.onDestroy()
    }

    companion object {
        const val OWN = "own"
    }
}
