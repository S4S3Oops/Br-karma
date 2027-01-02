package com.prsocial.webview

import android.annotation.SuppressLint
import android.app.PictureInPictureParams
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.util.Rational
import android.view.Gravity
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import java.io.File

class MainActivity : AppCompatActivity() {

    private lateinit var container: FrameLayout
    private lateinit var prWebView: WebView
    private var igWebView: WebView? = null

    private val prStartUrl = "https://pr.social/"
    private val prAllowedHost = "pr.social"

    private val prefs by lazy { getSharedPreferences("tch_bridge_prefs", MODE_PRIVATE) }
    private val customScriptFile by lazy { File(filesDir, "custom_task_cycle_helper.js") }

    companion object {
        private const val PREF_SCRIPT_MODE = "script_mode"
        private const val PREF_CUSTOM_SCRIPT_NAME = "custom_script_name"
        private const val MODE_DEFAULT = "default"
        private const val MODE_CUSTOM = "custom"
    }

    private val pickJsLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri: Uri? ->
        uri ?: return@registerForActivityResult
        importScriptFromUri(uri)
    }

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

    private fun getScriptMode(): String {
        val mode = prefs.getString(PREF_SCRIPT_MODE, MODE_DEFAULT) ?: MODE_DEFAULT
        return if (mode == MODE_CUSTOM && customScriptFile.exists() && customScriptFile.length() > 0L) {
            MODE_CUSTOM
        } else {
            MODE_DEFAULT
        }
    }

    private fun getDisplayName(uri: Uri): String {
        return try {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (idx >= 0) cursor.getString(idx) else null
                } else null
            } ?: (uri.lastPathSegment ?: "custom_script.js")
        } catch (_: Exception) {
            "custom_script.js"
        }
    }

    private fun importScriptFromUri(uri: Uri) {
        try {
            val content = contentResolver.openInputStream(uri)?.bufferedReader()?.use { it.readText() }.orEmpty()
            if (content.isBlank()) {
                Toast.makeText(this, "Script file empty", Toast.LENGTH_SHORT).show()
                return
            }
            customScriptFile.writeText(content)
            val name = getDisplayName(uri)
            prefs.edit()
                .putString(PREF_CUSTOM_SCRIPT_NAME, name)
                .putString(PREF_SCRIPT_MODE, MODE_CUSTOM)
                .apply()

            Toast.makeText(this, "Imported & active: $name", Toast.LENGTH_SHORT).show()
            reloadActiveWebViews()
        } catch (e: Exception) {
            Toast.makeText(this, "Import failed: ${e.message}", Toast.LENGTH_SHORT).show()
        }
    }

    private fun setScriptMode(mode: String) {
        if (mode == MODE_CUSTOM && (!customScriptFile.exists() || customScriptFile.length() == 0L)) {
            Toast.makeText(this, "Age ekta custom script import kor", Toast.LENGTH_SHORT).show()
            pickJsLauncher.launch(arrayOf("application/javascript", "text/javascript", "text/plain", "*/*"))
            return
        }
        prefs.edit().putString(PREF_SCRIPT_MODE, mode).apply()
        val label = if (mode == MODE_CUSTOM) {
            "Custom (${prefs.getString(PREF_CUSTOM_SCRIPT_NAME, "custom_script.js")})"
        } else {
            "Default (assets/task_cycle_helper.js)"
        }
        Toast.makeText(this, "Active script: $label", Toast.LENGTH_SHORT).show()
        reloadActiveWebViews()
    }

    private fun deleteCustomScript() {
        if (customScriptFile.exists()) {
            customScriptFile.delete()
        }
        prefs.edit()
            .remove(PREF_CUSTOM_SCRIPT_NAME)
            .putString(PREF_SCRIPT_MODE, MODE_DEFAULT)
            .apply()
        Toast.makeText(this, "Custom script deleted -> Default active", Toast.LENGTH_SHORT).show()
        reloadActiveWebViews()
    }

    private fun reloadActiveWebViews() {
        prWebView.reload()
        igWebView?.reload()
    }

    private fun showScriptMenuDialog() {
        val activeMode = getScriptMode()
        val customName = prefs.getString(PREF_CUSTOM_SCRIPT_NAME, "custom_script.js") ?: "custom_script.js"
        val hasCustom = customScriptFile.exists() && customScriptFile.length() > 0L

        val defaultLabel = if (activeMode == MODE_DEFAULT) "✓ Use Default Script (assets)" else "Use Default Script (assets)"
        val customLabel = when {
            activeMode == MODE_CUSTOM -> "✓ Use Added Script ($customName)"
            hasCustom -> "Use Added Script ($customName)"
            else -> "Use Added Script (none imported)"
        }

        val items = arrayOf(
            "Import Script (.js)",
            defaultLabel,
            customLabel,
            "Delete Added Script"
        )

        AlertDialog.Builder(this)
            .setTitle("Script Manager")
            .setItems(items) { _, which ->
                when (which) {
                    0 -> pickJsLauncher.launch(arrayOf("application/javascript", "text/javascript", "text/plain", "*/*"))
                    1 -> setScriptMode(MODE_DEFAULT)
                    2 -> setScriptMode(MODE_CUSTOM)
                    3 -> deleteCustomScript()
                }
            }
            .show()
    }

    private fun readActiveScript(): String {
        if (getScriptMode() == MODE_CUSTOM) {
            return try {
                customScriptFile.readText()
            } catch (_: Exception) {
                ""
            }
        }
        return try {
            assets.open("task_cycle_helper.js").bufferedReader().use { it.readText() }
        } catch (_: Exception) {
            ""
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
                val host = (uri.host ?: "").lowercase()

                if (!isIg) {
                    val isPr = host == prAllowedHost || host.endsWith(".$prAllowedHost")
                    if (isPr) return false
                    if (host.contains("instagram.com")) {
                        openInstagramOverlay(uri.toString())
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
        val scriptToInject = readActiveScript()

        val bridgeJs = """
            (function() {
                if (window.__tchBridgeReady) return;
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
            })();
        """.trimIndent()

        wv.evaluateJavascript(bridgeJs, null)
        if (scriptToInject.isNotBlank()) {
            wv.evaluateJavascript(scriptToInject, null)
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
        container.addView(wv)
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
        if (isInPictureInPictureMode) {
            prWebView.onResume()
            prWebView.resumeTimers()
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

        val density = resources.displayMetrics.density
        val controlsRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                gravity = Gravity.BOTTOM or Gravity.END
                val m = (16 * density).toInt()
                setMargins(m, m, m, m)
            }
        }

        val scriptBtn = Button(this).apply {
            text = "Script"
            textSize = 10f
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.parseColor("#0F766E"))
            alpha = 0.94f
            val padH = (10 * density).toInt()
            val padV = (6 * density).toInt()
            setPadding(padH, padV, padH, padV)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                rightMargin = (8 * density).toInt()
            }
            setOnClickListener { showScriptMenuDialog() }
        }

        val pipBtn = Button(this).apply {
            text = "PiP"
            textSize = 10f
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.parseColor("#1E293B"))
            alpha = 0.92f
            val padH = (12 * density).toInt()
            val padV = (6 * density).toInt()
            setPadding(padH, padV, padH, padV)
            setOnClickListener { enterPipMode() }
        }

        controlsRow.addView(scriptBtn)
        controlsRow.addView(pipBtn)
        container.addView(controlsRow)
    }

    override fun onPause() {
        super.onPause()
        CookieManager.getInstance().flush()
    }

    override fun onStop() {
        super.onStop()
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
