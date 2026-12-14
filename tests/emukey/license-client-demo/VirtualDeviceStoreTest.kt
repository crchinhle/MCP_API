package vn.emukey.licensedemo

import org.junit.Assert.*
import org.junit.Test
import java.time.Instant
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.json.JSONObject

class VirtualDeviceStoreTest {
    @Test fun `installation secret is stable and scoped to a device code`() {
        val base = "a0".repeat(32)
        val first = deriveInstallationSecret(base, "laptop")
        assertEquals("1aac278bd7194cbb446fdbdcbb24d38c6e7aea5d67041875a8a40ecc24c8c5e0", first)
        assertEquals(first, deriveInstallationSecret(base, "laptop"))
        assertNotEquals(first, deriveInstallationSecret(base, "tablet"))
    }

    @Test fun `receiver and local statuses have Vietnamese labels`() {
        val labels = mapOf(
            "ACTIVE" to "Còn hiệu lực",
            "DEVICE_REMOVED" to "Đã bị gỡ",
            "EXPIRED" to "Hết hạn",
            "SUSPENDED" to "Tạm ngưng",
            "REVOKED" to "Bị thu hồi",
            "NO_KEY" to "Chưa nhập key",
            "OFFLINE" to "Không kết nối được",
            "DEVICE_LIMIT" to "Đủ số máy",
            "PLAN_MISMATCH" to "Sai gói",
            "INVALID" to "Mã không hợp lệ hoặc không tồn tại cho ứng dụng này.",
            "NOT_READY" to "Bản quyền hiện chưa sẵn sàng sử dụng.",
        )
        assertEquals(labels, ActivationStatus.entries.associate { it.name to it.message })
    }

    @Test fun `removing selected devices keeps the rest in order and persists`() {
        val wrappingKey = SecretKeySpec(ByteArray(32) { 7 }, "AES")
        var stored: String? = null
        fun store() = VirtualDeviceStore({ stored }, { stored = it }, { wrappingKey })
        val devices = listOf("a", "b", "c", "d").map { VirtualDevice("Máy $it", it, "app", "Demo", "plan", "Thử") }
        val remaining = devices.withoutCodes(setOf("b", "d", "missing"))
        assertEquals(listOf("a", "c"), remaining.map { it.code })
        assertEquals(devices, devices.withoutCodes(emptySet()))
        store().save(remaining)
        assertEquals(remaining, store().load())
    }

    @Test fun `device list round trips in encrypted storage with no license key field`() {
        val wrappingKey = SecretKeySpec(ByteArray(32) { 42 }, "AES")
        var stored: String? = null
        fun store() = VirtualDeviceStore({ stored }, { stored = it }, { wrappingKey })
        val time = Instant.parse("2026-12-06T10:00:00Z")
        val registered = VirtualDevice("Máy demo", "laptop", "app", "Demo", "plan", "Thử", "registration",
            latest = DeviceCheck(ActivationStatus.ACTIVE, time), lastResponse = DeviceCheck(ActivationStatus.ACTIVE, time),
            periodStart = time, expiresAt = time.plusSeconds(3600), activeDevices = 1, maxDevices = 2)
        val devices = listOf(registered, VirtualDevice("Máy hai", "tablet", "app", "Demo", "plan", "Thử"))
        store().save(devices)
        assertEquals(devices, store().load())
        val encrypted = requireNotNull(stored)
        assertFalse(encrypted.contains("laptop"))
        val envelope = JSONObject(encrypted)
        val decoder = Base64.getDecoder()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, wrappingKey, GCMParameterSpec(128, decoder.decode(envelope.getString("iv"))))
        val payload = cipher.doFinal(decoder.decode(envelope.getString("ciphertext"))).decodeToString()
        assertFalse(payload.contains("licenseKey", ignoreCase = true))
        assertTrue(payload.contains("registration"))
    }
}
