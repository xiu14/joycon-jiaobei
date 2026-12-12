package party.biatch.jiaobei

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors

data class UpdateInfo(
    val versionCode: Long,
    val versionName: String,
    val apkUrl: String,
    val size: Long,
    val sha256: String,
    val changelog: String,
)

/**
 * In-app update from the GitHub Release that CI publishes (.github/workflows/joycon-build.yml):
 * releases/latest/download/version.json -> compare versionCode -> download apkUrl -> verify sha256 -> system installer.
 * Callbacks run on the main thread.
 */
class UpdateManager(private val context: Context) {
    private val executor = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())

    private val packageInfo get() = context.packageManager.getPackageInfo(context.packageName, 0)
    val currentVersionCode: Long get() = packageInfo.longVersionCode
    val currentVersionName: String get() = packageInfo.versionName.orEmpty()

    /** Newer release, or null when up to date / nothing published yet. */
    fun check(callback: (Result<UpdateInfo?>) -> Unit) {
        executor.execute {
            val result = runCatching { fetchLatest() }
            main.post { callback(result) }
        }
    }

    /** Downloads to cacheDir/updates and verifies size + sha256; [onProgress] gets 0..100, or -1 when the size is unknown. */
    fun download(info: UpdateInfo, onProgress: (Int) -> Unit, callback: (Result<File>) -> Unit) {
        executor.execute {
            val result = runCatching { fetchApk(info) { percent -> main.post { onProgress(percent) } } }
            main.post { callback(result) }
        }
    }

    fun needsInstallPermission(): Boolean = !context.packageManager.canRequestPackageInstalls()

    fun openInstallPermissionSettings() {
        context.startActivity(
            Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
    }

    fun install(apk: File) {
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", apk)
        context.startActivity(
            Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION),
        )
    }

    private fun open(url: String): HttpURLConnection =
        (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 10_000
            readTimeout = 30_000
            instanceFollowRedirects = true
            setRequestProperty("Cache-Control", "no-cache")
        }

    private fun fetchLatest(): UpdateInfo? {
        // GitHub redirects latest/download/... to the asset; the timestamp avoids a stale cached redirect.
        val conn = open("$VERSION_URL?t=${System.currentTimeMillis()}")
        try {
            val code = conn.responseCode
            if (code == 404) return null // nothing published yet
            check(code == 200) { "更新服务器返回 HTTP $code" }
            val json = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
            val info = UpdateInfo(
                versionCode = json.getLong("versionCode"),
                versionName = json.optString("versionName"),
                apkUrl = json.getString("apkUrl"),
                size = json.optLong("size"),
                sha256 = json.optString("sha256").lowercase(),
                changelog = json.optString("changelog"),
            )
            require(info.apkUrl.startsWith(DOWNLOAD_PREFIX)) { "更新地址不属于本项目的 GitHub Release" }
            return info.takeIf { it.versionCode > currentVersionCode }
        } finally {
            conn.disconnect()
        }
    }

    private fun fetchApk(info: UpdateInfo, onProgress: (Int) -> Unit): File {
        require(Regex("^[0-9a-f]{64}$").matches(info.sha256)) { "版本信息缺少有效的 sha256，已拒绝安装" }
        val dir = File(context.cacheDir, "updates").apply { mkdirs() }
        dir.listFiles()?.forEach { it.delete() } // one update at a time; drop stale files
        val target = File(dir, "joycon-jiaobei-${info.versionCode}.apk")
        val digest = MessageDigest.getInstance("SHA-256")
        val conn = open(info.apkUrl)
        try {
            check(conn.responseCode == 200) { "下载失败：HTTP ${conn.responseCode}" }
            val total = conn.contentLengthLong.takeIf { it > 0 } ?: info.size
            conn.inputStream.use { input ->
                target.outputStream().use { output ->
                    val buffer = ByteArray(64 * 1024)
                    var done = 0L
                    var lastPercent = -2
                    while (true) {
                        val read = input.read(buffer)
                        if (read < 0) break
                        output.write(buffer, 0, read)
                        digest.update(buffer, 0, read)
                        done += read
                        val percent = if (total > 0) (done * 100 / total).toInt() else -1
                        if (percent != lastPercent) {
                            lastPercent = percent
                            onProgress(percent)
                        }
                    }
                }
            }
        } finally {
            conn.disconnect()
        }
        val actual = digest.digest().joinToString("") { "%02x".format(it) }
        if (actual != info.sha256 || (info.size > 0 && target.length() != info.size)) {
            target.delete()
            error("安装包校验失败（sha256 不一致），已删除，请重试")
        }
        return target
    }

    companion object {
        const val REPO = "https://github.com/xiu14/joycon-jiaobei"
        const val RELEASES_URL = "$REPO/releases"
        const val VERSION_URL = "$REPO/releases/latest/download/version.json"
        const val DOWNLOAD_PREFIX = "$REPO/releases/download/"
    }
}
