package party.biatch.jiaobei

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.WindowInsets
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.ProgressBar
import android.widget.Toast
import android.window.OnBackInvokedDispatcher
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * A WebView around the page in web/ (bundled as assets). The page talks to the
 * Joy-Cons through the `JoyConNative` bridge, because Chrome/WebView on this
 * phone has no WebHID access.
 */
class MainActivity : Activity() {
    private lateinit var webView: WebView
    private lateinit var sensors: JoyConSensors
    private lateinit var updates: UpdateManager
    private lateinit var http: HttpBridge
    private val main = Handler(Looper.getMainLooper())

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        WebView.setWebContentsDebuggingEnabled(true)

        val assets = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()
        webView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            setBackgroundColor(getColor(R.color.page))
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                    assets.shouldInterceptRequest(request.url)

                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    if (request.url.host == WebViewAssetLoader.DEFAULT_DOMAIN) return false
                    openExternal(request.url)
                    return true
                }
            }
            addJavascriptInterface(Bridge(), "JoyConNative")
        }
        val root = FrameLayout(this).apply {
            addView(webView)
            setOnApplyWindowInsetsListener { view, insets ->
                val bars = insets.getInsets(
                    WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime(),
                )
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
                WindowInsets.CONSUMED
            }
        }
        setContentView(root)

        sensors = JoyConSensors(this) { js -> main.post { webView.evaluateJavascript(js, null) } }
        updates = UpdateManager(this)
        http = HttpBridge { js -> main.post { webView.evaluateJavascript("window.JoyConNativeEvents&&$js", null) } }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) { goBack() }
        }

        webView.loadUrl(START_URL)
        checkForUpdate(manual = false)
    }

    private fun goBack() {
        if (webView.canGoBack()) webView.goBack() else finish()
    }

    @Deprecated("Only reached below Android 13; newer versions use OnBackInvokedDispatcher")
    @Suppress("DEPRECATION")
    override fun onBackPressed() = goBack()

    override fun onResume() {
        super.onResume()
        sensors.start()
    }

    override fun onPause() {
        sensors.stop()
        super.onPause()
    }

    override fun onDestroy() {
        sensors.release()
        webView.destroy()
        super.onDestroy()
    }

    private fun openExternal(uri: Uri) {
        runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri)) }
            .onFailure { toast("打不开链接：${it.message}") }
    }

    private fun toast(text: String) = Toast.makeText(this, text, Toast.LENGTH_LONG).show()

    private fun checkForUpdate(manual: Boolean) {
        updates.check { result ->
            result.onSuccess { info ->
                when {
                    info != null -> showUpdateDialog(info)
                    manual -> toast("已经是最新版 ${updates.currentVersionName}")
                }
            }.onFailure {
                Log.w(TAG, "update check failed", it)
                if (manual) toast("检查更新失败：${it.message}")
            }
        }
    }

    private fun showUpdateDialog(info: UpdateInfo) {
        if (isFinishing) return
        val sizeMb = if (info.size > 0) "（%.1f MB）".format(info.size / 1048576.0) else ""
        AlertDialog.Builder(this)
            .setTitle("发现新版本 ${info.versionName}")
            .setMessage("当前 ${updates.currentVersionName}$sizeMb\n\n${info.changelog}")
            .setPositiveButton("更新") { _, _ -> startUpdate(info) }
            .setNeutralButton("发布页") { _, _ -> openExternal(Uri.parse(UpdateManager.RELEASES_URL)) }
            .setNegativeButton("以后再说", null)
            .show()
    }

    private fun startUpdate(info: UpdateInfo) {
        if (updates.needsInstallPermission()) {
            toast("先允许「Joy-Con 掷筊」安装应用，返回后再点一次更新")
            updates.openInstallPermissionSettings()
            return
        }
        val bar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            isIndeterminate = true
            setPadding(64, 32, 64, 0)
        }
        val dialog = AlertDialog.Builder(this)
            .setTitle("正在下载 ${info.versionName}")
            .setView(bar)
            .setCancelable(false)
            .show()
        updates.download(
            info,
            onProgress = { percent ->
                bar.isIndeterminate = percent < 0
                if (percent >= 0) bar.progress = percent
            },
        ) { result ->
            dialog.dismiss()
            result.onSuccess { updates.install(it) }
                .onFailure { toast("更新失败：${it.message}") }
        }
    }

    /** Exposed to the page as window.JoyConNative. Runs on a WebView binder thread. */
    inner class Bridge {
        @JavascriptInterface
        fun pads(): String = sensors.padsJson

        @JavascriptInterface
        fun log(message: String) {
            Log.i(TAG, message)
        }

        @JavascriptInterface
        fun appVersion(): String =
            JSONObject().put("name", updates.currentVersionName).put("code", updates.currentVersionCode).toString()

        @JavascriptInterface
        fun checkUpdate() {
            main.post { checkForUpdate(manual = true) }
        }

        @JavascriptInterface
        fun openReleases() {
            main.post { openExternal(Uri.parse(UpdateManager.RELEASES_URL)) }
        }

        @JavascriptInterface
        fun rumble(deviceId: Int, ms: Int): Boolean = sensors.rumble(deviceId, ms)

        /** AI 解签 requests; the answer arrives through JoyConNativeEvents.onHttpLine / onHttpEnd. */
        @JavascriptInterface
        fun http(id: String, method: String, url: String, headersJson: String, body: String, stream: Boolean) {
            this@MainActivity.http.request(id, method, url, headersJson, body, stream)
        }

        /** Saves a recording to the app's external files dir (readable with adb pull); returns the path. */
        @JavascriptInterface
        fun saveRecording(json: String): String {
            val dir = File(getExternalFilesDir(null), "recordings").apply { mkdirs() }
            val stamp = SimpleDateFormat("yyyyMMdd-HHmmss-SSS", Locale.US).format(Date())
            val file = File(dir, "rec-$stamp.json")
            file.writeText(json)
            return file.absolutePath
        }
    }

    companion object {
        private const val TAG = "JoyconJiaobei"
        private const val START_URL = "https://${WebViewAssetLoader.DEFAULT_DOMAIN}/assets/index.html"
    }
}
