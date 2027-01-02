package com.prsocialv4.webview

import android.Manifest
import android.annotation.SuppressLint
import android.app.PictureInPictureParams
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.util.Rational
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

class MainActivity : AppCompatActivity() {

    private lateinit var container: FrameLayout
    private lateinit var prWebView: WebView
    private lateinit var pipBtn: Button
    private var igWebView: WebView? = null

    private val prStartUrl = "https://pr.social/"
    private val prAllowedHost = "pr.social"

    private val prefs by lazy { getSharedPreferences("tch_bridge_prefs", MODE_PRIVATE) }

    private val scriptAsset by lazy {
        try {
            assets.open("task_cycle_helper.js").bufferedReader().use { it.readText() }
        } catch (_: Exception) {
            ""
        }
    }

    inner class Bridge {
        @JavascriptInterface
        fun getValue(key: String): String = prefs.getString(key, "") ?: ""

        @JavascriptInterface
        fun setValue(key: String, value: String) {
            val editor = prefs.edit().putString(key, value)
            if (key.contains("handoff") || key.contains("active_task") || key.contains("state")) {
                editor.commit()
            } else {
                editor.apply()
            }
        }

        @JavascriptInterface
        fun openIg(url: String) {
            runOnUiThread { openInstagramOverlay(url) }
        }

        @JavascriptInterface
        fun closeIg() {
            runOnUiThread { closeInstagramOverlay() }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView(wv: WebView, isIg: Boolean) {
        val cm = CookieManager.getInstance()
        cm.setAcceptCookie(true)
        cm.setAcceptThirdPartyCookies(wv, true)

        wv.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            cacheMode = WebSettings.LOAD_DEFAULT
            mediaPlaybackRequiresUserGesture = false
            userAgentString = userAgentString.replace("; wv", "")
        }

        wv.addJavascriptInterface(Bridge(), "AndroidBridge")

        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val uri = request?.url ?: return true
                val host = (uri.host ?: "").lowercase()
                val fullUrl = uri.toString()

                if (!isIg) {
                    val isPr = host == prAllowedHost || host.endsWith(".$prAllowedHost")
                    if (isPr) return false
                    if (host.contains("instagram.com") || fullUrl.contains("instagram.com")) {
                        openInstagramOverlay(fullUrl)
                        return true
                    }
                    return true
                }
                return !host.contains("instagram.com")
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                injectBridgeAndScript(view)
            }
        }
    }

    private fun injectBridgeAndScript(wv: WebView?) {
        wv ?: return

        val bridgeJs = """
            (function() {
                window.GM_getValue = function(k, def) {
                    try {
                        const v = AndroidBridge.getValue(String(k));
                        return v === "" ? (def ?? null) : v;
                    } catch (_) { return def ?? null; }
                };
                window.GM_setValue = function(k, v) {
                    try { AndroidBridge.setValue(String(k), String(v ?? "")); } catch (_) {}
                };
                window.GM_setClipboard = function(txt) {
                    try {
                        if (navigator.clipboard) navigator.clipboard.writeText(String(txt));
                    } catch (_) {}
                };
                if (!window.__tchHooksInstalled) {
                    window.__tchHooksInstalled = true;
                    const origOpen = window.open;
                    window.open = function(url) {
                        if (url && String(url).includes("instagram.com")) {
                            AndroidBridge.openIg(String(url));
                            return null;
                        }
                        return origOpen ? origOpen.apply(this, arguments) : null;
                    };
                    const origClose = window.close;
                    window.close = function() {
                        if (location.hostname.includes("instagram.com")) {
                            AndroidBridge.closeIg();
                            return;
                        }
                        if (origClose) origClose.apply(this, arguments);
                    };
                }
            })();
        """.trimIndent()

        wv.evaluateJavascript(bridgeJs, null)
        if (scriptAsset.isNotBlank()) {
            wv.evaluateJavascript(scriptAsset, null)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun openInstagramOverlay(url: String) {
        destroyIgWebViewOnly()
        val wv = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
        configureWebView(wv, isIg = true)
        igWebView = wv
        container.addView(wv, container.indexOfChild(pipBtn).coerceAtLeast(0))
        wv.loadUrl(url)
    }

    private fun destroyIgWebViewOnly() {
        igWebView?.let { wv ->
            try {
                wv.stopLoading()
                wv.webViewClient = WebViewClient()
                wv.loadUrl("about:blank")
                wv.clearHistory()
                wv.removeAllViews()
                container.removeView(wv)
                wv.destroy()
            } catch (_: Exception) {
            }
        }
        igWebView = null
    }

    private fun closeInstagramOverlay() {
        destroyIgWebViewOnly()
        CookieManager.getInstance().flush()
    }

    private fun ensureRuntimePermissions() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                ActivityCompat.requestPermissions(
                    this,
                    arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                    201
                )
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(this)) {
            Toast.makeText(this, "Floating ball-er jonno Display over other apps allow kor", Toast.LENGTH_LONG).show()
            val intent = Intent(
                Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:$packageName")
            )
            try {
                startActivity(intent)
            } catch (_: Exception) {
            }
        }
    }

    private fun enterPipMode() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val params = PictureInPictureParams.Builder()
                .setAspectRatio(Rational(9, 16))
                .build()
            enterPictureInPictureMode(params)
        } else {
            Toast.makeText(this, "Ei Android version-e PiP supported na", Toast.LENGTH_SHORT).show()
        }
    }

    override fun onPictureInPictureModeChanged(
        isInPictureInPictureMode: Boolean,
        newConfig: Configuration
    ) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        pipBtn.visibility = if (isInPictureInPictureMode) View.GONE else View.VISIBLE
        if (isInPictureInPictureMode) {
            prWebView.onResume()
            prWebView.resumeTimers()
            igWebView?.onResume()
            igWebView?.resumeTimers()
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        container = FrameLayout(this)
        setContentView(container)

        prWebView = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
        configureWebView(prWebView, isIg = false)
        container.addView(prWebView)
        prWebView.loadUrl(prStartUrl)

        pipBtn = Button(this).apply {
            text = "PiP"
            textSize = 10f
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.parseColor("#1E293B"))
            alpha = 0.92f
            val padH = (12 * resources.displayMetrics.density).toInt()
            val padV = (6 * resources.displayMetrics.density).toInt()
            setPadding(padH, padV, padH, padV)
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                gravity = Gravity.BOTTOM or Gravity.END
                val m = (16 * resources.displayMetrics.density).toInt()
                setMargins(m, m, m, m)
            }
            setOnClickListener { enterPipMode() }
        }
        container.addView(pipBtn)

        ensureRuntimePermissions()
        WorkerForegroundService.start(this)
        FloatingBallService.startIfPermitted(this)
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        setIntent(intent)
        prWebView.onResume()
        prWebView.resumeTimers()
        igWebView?.onResume()
        igWebView?.resumeTimers()
    }

    override fun onResume() {
        super.onResume()
        prWebView.onResume()
        prWebView.resumeTimers()
        igWebView?.onResume()
        igWebView?.resumeTimers()
        WorkerForegroundService.start(this)
        FloatingBallService.startIfPermitted(this)
    }

    override fun onPause() {
        super.onPause()
        CookieManager.getInstance().flush()
    }

    override fun onStop() {
        super.onStop()
        CookieManager.getInstance().flush()
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level >= TRIM_MEMORY_RUNNING_LOW) {
            CookieManager.getInstance().flush()
        }
    }

    override fun onDestroy() {
        destroyIgWebViewOnly()
        try {
            prWebView.stopLoading()
            prWebView.removeAllViews()
            prWebView.destroy()
        } catch (_: Exception) {
        }
        super.onDestroy()
    }

    @Deprecated("Use OnBackPressedDispatcher in production")
    override fun onBackPressed() {
        igWebView?.let { wv ->
            if (wv.canGoBack()) wv.goBack() else closeInstagramOverlay()
            return
        }
        if (prWebView.canGoBack()) prWebView.goBack() else super.onBackPressed()
    }
}
