/** Chuyển yêu cầu và phản hồi bản quyền giữa ứng dụng Android và dịch vụ nhà cung cấp. */
package vn.emukey.licensedemo

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URI
import java.time.Instant

data class DemoPlan(val id: String, val name: String)
data class DemoProduct(val id: String, val name: String, val plans: List<DemoPlan>)

enum class ActivationStatus(val message: String) {
    ACTIVE("Còn hiệu lực"),
    INVALID("Mã không hợp lệ hoặc không tồn tại cho ứng dụng này."),
    REVOKED("Bị thu hồi"),
    SUSPENDED("Tạm ngưng"),
    EXPIRED("Hết hạn"),
    NOT_READY("Bản quyền hiện chưa sẵn sàng sử dụng."),
    DEVICE_LIMIT("Đủ số máy"),
    DEVICE_REMOVED("Đã bị gỡ"),
    PLAN_MISMATCH("Sai gói"),
    NO_KEY("Chưa nhập key"),
    OFFLINE("Không kết nối được"),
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
    val activeDevices: Int? = null,
) {
    val planLabel get() = planName ?: "Chưa có tên gói"
}

data class ActivationResult(
    val status: ActivationStatus,
    val license: ActivatedLicense? = null,
    val mismatchedPlanName: String? = null,
)

/** Đóng gói giao thức HTTP và chuyển phản hồi thành mô hình của app. */
class LicenseApi(endpoint: String) {
    val endpoint: String = normalize(endpoint)

    /** Tải danh mục sản phẩm và các gói được cung cấp cho demo. */
    fun products(): List<DemoProduct> {
        val products = request("/products").getJSONArray("products")
        return List(products.length()) { index ->
            val item = products.getJSONObject(index)
            val plans = item.optJSONArray("plans")
            DemoProduct(item.getString("id"), item.getString("name"), List(plans?.length() ?: 0) { planIndex ->
                val plan = requireNotNull(plans).getJSONObject(planIndex)
                DemoPlan(plan.getString("id"), plan.getString("name"))
            })
        }
    }

    /** Gửi license key và bằng chứng nhận diện bản cài đặt để kích hoạt. */
    fun activate(productId: String, licenseKey: String, installationSecret: String, planId: String, deviceName: String) =
        accessResult(request("/activations", JSONObject()
            .put("productId", productId).put("licenseKey", licenseKey.trim())
            .put("planId", planId).put("deviceName", deviceName)
            .put("installationSecret", installationSecret)))

    /** Kiểm tra quyền truy cập hiện tại theo thiết bị đã liên kết. */
    fun check(productId: String, deviceId: String, installationSecret: String, deviceName: String) =
        accessResult(request("/device-access", JSONObject()
            .put("productId", productId).put("deviceId", deviceId)
            .put("deviceName", deviceName)
            .put("installationSecret", installationSecret)))

    /** Chuyển dữ liệu phản hồi thành trạng thái và thông tin bản quyền hiển thị. */
    private fun accessResult(body: JSONObject): ActivationResult {
        val status = ActivationStatus.valueOf(body.getString("status"))
        val planName = body.optString("planName").takeIf { !body.isNull("planName") && it.isNotBlank() }
        if (status == ActivationStatus.PLAN_MISMATCH) return ActivationResult(status, mismatchedPlanName = planName)
        if (status != ActivationStatus.ACTIVE) return ActivationResult(status)
        return ActivationResult(status, ActivatedLicense(
            body.getString("deviceId"), body.getString("productName"),
            planName,
            Instant.parse(body.getString("periodStart")),
            Instant.parse(body.getString("expiresAt")),
            Instant.parse(body.getString("firstActivatedAt")),
            body.getBoolean("trackingComplete"),
            body.optInt("maxDevices").takeIf { it > 0 },
            body.optInt("activeDevices", -1).takeIf { it >= 0 },
        ))
    }

    /** Gửi JSON đến endpoint nhà cung cấp và báo lỗi HTTP cho caller. */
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

/** Mang mã trạng thái HTTP khi dịch vụ kiểm tra bản quyền báo lỗi. */
class LicenseRequestException(val status: Int) : Exception("Máy chủ nhà cung cấp chưa thể kiểm tra bản quyền.")
