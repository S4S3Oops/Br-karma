package com.prsocial.webview

import android.annotation.SuppressLint
import android.app.PictureInPictureParams
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Rational
import android.view.Gravity
import android.view.MotionEvent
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
import org.json.JSONObject
import kotlin.math.abs

class MainActivity : AppCompatActivity() {

    private lateinit var container: FrameLayout
    private lateinit var prWebView: WebView
    private lateinit var pipBtn: Button
    private var igWebView: WebView? = null

    private val prStartUrl = "https://pr.social/"
    private val prAllowedHost = "pr.social"

    private val prefs by lazy { getSharedPreferences("tch_bridge_prefs", MODE_PRIVATE) }

    inner class Bridge {
        @JavascriptInterface
        fun getValue(key: String): String = prefs.getString(key, "") ?: ""

        @JavascriptInterface
        fun setValue(key: String, value: String) {
            prefs.edit().putString(key, value).apply()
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
            userAgentString = userAgentString.replace("; wv", "")
        }

        wv.addJavascriptInterface(Bridge(), "AndroidBridge")

        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val uri = request?.url ?: return true
                val scheme = (uri.scheme ?: "").lowercase()
                val host = (uri.host ?: "").lowercase()

                if (scheme == "intent") {
                    return handleIntentUrl(uri.toString())
                }
                if (scheme != "http" && scheme != "https") {
                    return openExternalSafe(uri)
                }

                if (!isIg) {
                    val isPr = host == prAllowedHost || host.endsWith(".$prAllowedHost")
                    if (isPr) return false
                    if (host.contains("instagram.com")) {
                        openInstagramOverlay(uri.toString())
                        return true
                    }
                    return openExternalSafe(uri)
                }

                if (host.contains("instagram.com")) return false
                return openExternalSafe(uri)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                injectBridgeAndScript(view)
            }
        }
    }

    private fun handleIntentUrl(rawIntentUrl: String): Boolean {
        return try {
            val intent = Intent.parseUri(rawIntentUrl, Intent.URI_INTENT_SCHEME)
            val fallback = intent.getStringExtra("browser_fallback_url")
            val dataUri = intent.data
            if (dataUri != null && (dataUri.host ?: "").lowercase().contains("instagram.com")) {
                openInstagramOverlay(dataUri.toString())
                return true
            }
            if (!fallback.isNullOrBlank()) {
                val fbUri = Uri.parse(fallback)
                if ((fbUri.host ?: "").lowercase().contains("instagram.com")) {
                    openInstagramOverlay(fallback)
                } else {
                    openExternalSafe(fbUri)
                }
                return true
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            startActivity(intent)
            true
        } catch (_: Exception) {
            true
        }
    }

    private fun openExternalSafe(uri: Uri): Boolean {
        return try {
            val intent = Intent(Intent.ACTION_VIEW, uri).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            startActivity(intent)
            true
        } catch (_: ActivityNotFoundException) {
            true
        } catch (_: Exception) {
            true
        }
    }

    private fun injectBridgeAndScript(wv: WebView?) {
        wv ?: return
        val scriptAsset = try {
            assets.open("task_cycle_helper.js").bufferedReader().use { it.readText() }
        } catch (_: Exception) {
            ""
        }

        val bridgeJs = """
            (function() {
                window.__tchBridgeReady = true;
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
                if (!window.__tchOrigOpenWrapped) {
                    window.__tchOrigOpenWrapped = true;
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
            val quoted = JSONObject.quote(scriptAsset)
            val runnerJs = """
                (function() {
                    try {
                        if (window.__taskCycleHelperLoaded && (document.getElementById('tch-root') || document.getElementById('tch-ig-hud'))) return;
                        (new Function($quoted))();
                    } catch (e) {}
                })();
            """.trimIndent()
            wv.evaluateJavascript(runnerJs, null)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun openInstagramOverlay(url: String) {
        closeInstagramOverlay()
        val wv = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
        configureWebView(wv, isIg = true)
        igWebView = wv
        val idx = container.indexOfChild(pipBtn).takeIf { it >= 0 } ?: container.childCount
        container.addView(wv, idx)
        wv.loadUrl(url)
    }

    private fun closeInstagramOverlay() {
        igWebView?.let { wv ->
            container.removeView(wv)
            wv.destroy()
        }
        igWebView = null
        CookieManager.getInstance().flush()
    }

    private fun enterPipModeNow() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            Toast.makeText(this, "Ei Android version-e PiP supported na", Toast.LENGTH_SHORT).show()
            return
        }
        val params = PictureInPictureParams.Builder()
            .setAspectRatio(Rational(9, 16))
            .build()
        enterPictureInPictureMode(params)
    }

    @SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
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
            textSize = 11f
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.parseColor("#0F766E"))
            alpha = 0.92f
            val padH = (12 * resources.displayMetrics.density).toInt()
            val padV = (6 * resources.displayMetrics.density).toInt()
            setPadding(padH, padV, padH, padV)
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                gravity = Gravity.TOP or Gravity.START
                leftMargin = (24 * resources.displayMetrics.density).toInt()
                topMargin = (560 * resources.displayMetrics.density).toInt()
            }

            var downRawX = 0f
            var downRawY = 0f
            var startLeft = 0
            var startTop = 0
            var moved = false

            setOnTouchListener { v, event ->
                val lp = v.layoutParams as FrameLayout.LayoutParams
                when (event.action) {
                    MotionEvent.ACTION_DOWN -> {
                        downRawX = event.rawX
                        downRawY = event.rawY
                        startLeft = lp.leftMargin
                        startTop = lp.topMargin
                        moved = false
                        true
                    }
                    MotionEvent.ACTION_MOVE -> {
                        val dx = (event.rawX - downRawX).toInt()
                        val dy = (event.rawY - downRawY).toInt()
                        if (abs(dx) > 8 || abs(dy) > 8) moved = true
                        val maxX = (container.width - v.width).coerceAtLeast(0)
                        val maxY = (container.height - v.height).coerceAtLeast(0)
                        lp.leftMargin = (startLeft + dx).coerceIn(0, maxX)
                        lp.topMargin = (startTop + dy).coerceIn(0, maxY)
                        v.layoutParams = lp
                        true
                    }
                    MotionEvent.ACTION_UP -> {
                        if (!moved) enterPipModeNow()
                        true
                    }
                    else -> false
                }
            }
        }
        container.addView(pipBtn)
    }

    override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        pipBtn.visibility = if (isInPictureInPictureMode) View.GONE else View.VISIBLE
        val flag = if (isInPictureInPictureMode) "true" else "false"
        val js = "document.documentElement.classList.toggle('tch-pip', $flag);"
        prWebView.evaluateJavascript(js, null)
        igWebView?.evaluateJavascript(js, null)
    }

    override fun onPause() {
        super.onPause()
        CookieManager.getInstance().flush()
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
