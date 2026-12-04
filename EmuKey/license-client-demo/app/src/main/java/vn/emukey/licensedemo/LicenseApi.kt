package vn.emukey.licensedemo

import android.os.Build
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URI
import java.time.Instant

data class DemoProduct(val id: String, val name: String)

enum class ActivationStatus(val message: String) {
    ACTIVE("Bản quyền hợp lệ"),
    INVALID("Mã không hợp lệ hoặc không tồn tại cho ứng dụng này."),
    REVOKED("Đã thu hồi"),
    SUSPENDED("Tạm ngưng"),
    EXPIRED("Hết hạn"),
    NOT_READY("Bản quyền hiện chưa sẵn sàng sử dụng."),
    DEVICE_LIMIT("Đã đủ số thiết bị theo gói."),
    DEVICE_REMOVED("Thiết bị này đã mất quyền sử dụng. Bạn có thể kích hoạt lại bằng mã còn hiệu lực.")
}

data class ActivatedLicense(
    val deviceId: String,
    val productName: String,
    val planName: String?,
    val periodStart: Instant,
    val expiresAt: Instant,
    val firstActivatedAt: Instant,
    val trackingComplete: Boolean,
    val maxDevices: Int?,
) {
    val planLabel get() = planName ?: "Chưa có tên gói"
}

data class ActivationResult(val status: ActivationStatus, val license: ActivatedLicense? = null)

/** The generation belongs to the current product, input and foreground session. */
class DemoRequestGeneration {
    private var generation = 0L
    fun next(): Long = ++generation
    fun accepts(request: Long) = generation == request
}

class LicenseApi(endpoint: String) {
    val endpoint: String = normalize(endpoint)

    fun products(): List<DemoProduct> {
        val products = request("/products").getJSONArray("products")
        return List(products.length()) { index ->
            val item = products.getJSONObject(index)
            DemoProduct(item.getString("id"), item.getString("name"))
        }
    }

    fun activate(productId: String, licenseKey: String, installationSecret: String) =
        accessResult(request("/activations", JSONObject()
            .put("productId", productId).put("licenseKey", licenseKey.trim())
            .put("deviceName", Build.MODEL.take(80))
            .put("installationSecret", installationSecret)))

    fun check(productId: String, deviceId: String, installationSecret: String) =
        accessResult(request("/device-access", JSONObject()
            .put("productId", productId).put("deviceId", deviceId)
            .put("deviceName", Build.MODEL.take(80))
            .put("installationSecret", installationSecret)))

    private fun accessResult(body: JSONObject): ActivationResult {
        val status = ActivationStatus.valueOf(body.getString("status"))
        if (status != ActivationStatus.ACTIVE) return ActivationResult(status)
        return ActivationResult(status, ActivatedLicense(
            body.getString("deviceId"), body.getString("productName"),
            body.optString("planName").takeIf { !body.isNull("planName") && it.isNotBlank() },
            Instant.parse(body.getString("periodStart")),
            Instant.parse(body.getString("expiresAt")),
            Instant.parse(body.getString("firstActivatedAt")),
            body.getBoolean("trackingComplete"),
            body.optInt("maxDevices").takeIf { it > 0 },
        ))
    }

    private fun request(path: String, input: JSONObject? = null): JSONObject {
        val connection = URI("$endpoint$path").toURL().openConnection() as HttpURLConnection
        try {
            connection.connectTimeout = 8_000
            connection.readTimeout = 8_000
            connection.instanceFollowRedirects = false
            if (input != null) {
                connection.requestMethod = "POST"
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.outputStream.use { it.write(input.toString().toByteArray(Charsets.UTF_8)) }
            }
            if (connection.responseCode != 200) throw LicenseRequestException(connection.responseCode)
            val body = connection.inputStream.bufferedReader(Charsets.UTF_8).use { reader ->
                val text = StringBuilder()
                val buffer = CharArray(1024)
                var count = reader.read(buffer)
                while (count != -1) {
                    require(text.length + count <= 65_536) { "Phản hồi máy chủ quá lớn." }
                    text.append(buffer, 0, count)
                    count = reader.read(buffer)
                }
                text.toString()
            }
            return JSONObject(body)
        } finally { connection.disconnect() }
    }

    companion object {
        fun normalize(value: String): String {
            val normalized = value.trim().trimEnd('/')
            val uri = URI(normalized)
            require(uri.host != null && uri.userInfo == null && uri.query == null && uri.fragment == null) { "URL không được chứa thông tin đăng nhập hoặc tham số." }
            val localDebug = BuildConfig.DEBUG && uri.scheme == "http" && uri.host in setOf("10.0.2.2", "localhost", "127.0.0.1")
            require(uri.scheme == "https" || localDebug) { "Máy chủ phải dùng HTTPS. Bản debug chỉ cho phép HTTP tới máy phát triển." }
            return normalized
        }
    }
}

class LicenseRequestException(val status: Int) : Exception("Máy chủ nhà cung cấp chưa thể kiểm tra bản quyền.")
