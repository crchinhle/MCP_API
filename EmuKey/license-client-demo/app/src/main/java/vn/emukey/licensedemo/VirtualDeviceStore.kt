package vn.emukey.licensedemo

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyStore
import java.time.Instant
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.Mac
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

internal data class DeviceCheck(
    val status: ActivationStatus,
    val time: Instant,
    val planName: String? = null,
)

internal data class VirtualDevice(
    val name: String,
    val code: String,
    val productId: String,
    val productName: String,
    val planId: String,
    val planName: String,
    val deviceId: String? = null,
    val latest: DeviceCheck? = null,
    val lastResponse: DeviceCheck? = null,
    val periodStart: Instant? = null,
    val expiresAt: Instant? = null,
    val activeDevices: Int? = null,
    val maxDevices: Int? = null,
)

@OptIn(ExperimentalStdlibApi::class)
internal fun deriveInstallationSecret(baseSecret: String, deviceCode: String): String {
    val algorithm = "HmacSHA256"
    return Mac.getInstance(algorithm).apply {
        init(SecretKeySpec(baseSecret.hexToByteArray(), algorithm))
    }.doFinal("device:$deviceCode".encodeToByteArray()).toHexString()
}

internal class VirtualDeviceStore(
    private val read: () -> String?,
    private val write: (String) -> Unit,
    private val wrappingKey: () -> SecretKey,
) {
    fun load(): List<VirtualDevice> {
        val stored = read() ?: return emptyList()
        val envelope = JSONObject(stored)
        val decoder = Base64.getDecoder()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, wrappingKey(), GCMParameterSpec(128, decoder.decode(envelope.getString("iv"))))
        val entries = JSONArray(cipher.doFinal(decoder.decode(envelope.getString("ciphertext"))).decodeToString())
        return List(entries.length()) { index ->
            val entry = entries.getJSONObject(index)
            VirtualDevice(
                name = entry.getString("name"),
                code = entry.getString("code"),
                productId = entry.getString("productId"),
                productName = entry.getString("productName"),
                planId = entry.getString("planId"),
                planName = entry.getString("planName"),
                deviceId = entry.optionalString("deviceId"),
                latest = entry.optJSONObject("latest")?.toCheck(),
                lastResponse = entry.optJSONObject("lastResponse")?.toCheck(),
                periodStart = entry.optionalString("periodStart")?.let(Instant::parse),
                expiresAt = entry.optionalString("expiresAt")?.let(Instant::parse),
                activeDevices = entry.optInt("activeDevices", -1).takeIf { it >= 0 },
                maxDevices = entry.optInt("maxDevices", -1).takeIf { it >= 0 },
            )
        }
    }

    fun save(devices: List<VirtualDevice>) {
        val entries = JSONArray()
        devices.forEach { device ->
            entries.put(JSONObject()
                .put("name", device.name).put("code", device.code)
                .put("productId", device.productId).put("productName", device.productName)
                .put("planId", device.planId).put("planName", device.planName)
                .put("deviceId", device.deviceId)
                .put("latest", device.latest?.toJson()).put("lastResponse", device.lastResponse?.toJson())
                .put("periodStart", device.periodStart?.toString()).put("expiresAt", device.expiresAt?.toString())
                .put("activeDevices", device.activeDevices).put("maxDevices", device.maxDevices))
        }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, wrappingKey())
        val encoder = Base64.getEncoder()
        write(JSONObject().put("iv", encoder.encodeToString(cipher.iv))
            .put("ciphertext", encoder.encodeToString(cipher.doFinal(entries.toString().encodeToByteArray())))
            .toString())
    }

    private fun JSONObject.optionalString(key: String): String? = if (isNull(key)) null else getString(key)

    private fun JSONObject.toCheck() = DeviceCheck(
        ActivationStatus.valueOf(getString("status")), Instant.parse(getString("time")), optionalString("planName"),
    )

    private fun DeviceCheck.toJson() = JSONObject()
        .put("status", status.name).put("time", time.toString()).put("planName", planName)

    companion object {
        fun open(context: Context): VirtualDeviceStore {
            val preferences = context.getSharedPreferences("virtual_devices", Context.MODE_PRIVATE)
            return VirtualDeviceStore(
                read = { preferences.getString("devices", null) },
                write = { check(preferences.edit().putString("devices", it).commit()) },
                wrappingKey = ::keystoreKey,
            )
        }

        private fun keystoreKey(): SecretKey {
            val alias = "emukey_virtual_devices_wrap"
            val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            (keyStore.getKey(alias, null) as? SecretKey)?.let { return it }
            return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
                init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .build())
            }.generateKey()
        }
    }
}
