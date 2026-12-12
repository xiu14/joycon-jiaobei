package party.biatch.jiaobei

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * HTTP for the page (AI 解签), done natively so the WebView's CORS rules don't apply.
 * Results go back to the page as JavaScript:
 *   JoyConNativeEvents.onHttpLine(id, line)   each response line, when streaming a 2xx response
 *   JoyConNativeEvents.onHttpEnd(id, status, body)   once; body is the whole response when not
 *     streaming (or on errors), status 0 means the request itself failed (body = message)
 */
class HttpBridge(private val emit: (String) -> Unit) {
    private val executor = Executors.newCachedThreadPool()

    fun request(id: String, method: String, url: String, headersJson: String, body: String, stream: Boolean) {
        executor.execute {
            try {
                run(id, method, url, headersJson, body, stream)
            } catch (e: Exception) {
                end(id, 0, e.message ?: e.javaClass.simpleName)
            }
        }
    }

    private fun run(id: String, method: String, url: String, headersJson: String, body: String, stream: Boolean) {
        require(url.startsWith("https://")) { "接口地址要用 https://" }
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 15_000
            readTimeout = 120_000
            val headers = JSONObject(headersJson.ifBlank { "{}" })
            headers.keys().forEach { setRequestProperty(it, headers.getString(it)) }
        }
        try {
            if (body.isNotEmpty()) {
                conn.doOutput = true
                conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            }
            val status = conn.responseCode
            val ok = status in 200..299
            val input = if (ok) conn.inputStream else conn.errorStream
            if (stream && ok) {
                input.bufferedReader(Charsets.UTF_8).use { reader ->
                    while (true) {
                        val line = reader.readLine() ?: break
                        if (line.isNotEmpty()) emit("JoyConNativeEvents.onHttpLine(${q(id)},${q(line)})")
                    }
                }
                end(id, status, "")
            } else {
                end(id, status, input?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: "")
            }
        } finally {
            conn.disconnect()
        }
    }

    private fun end(id: String, status: Int, body: String) {
        emit("JoyConNativeEvents.onHttpEnd(${q(id)},$status,${q(body)})")
    }

    // A JSON string literal is a valid JavaScript string literal.
    private fun q(s: String) = JSONObject.quote(s)
}
