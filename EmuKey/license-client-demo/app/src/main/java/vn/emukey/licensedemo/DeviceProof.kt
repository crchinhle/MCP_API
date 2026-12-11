/** Tạo chữ ký chứng minh sở hữu khóa và kiểm tra quyền xuất dữ liệu demo. */
package vn.emukey.licensedemo

import org.web3j.crypto.ECKeyPair
import org.web3j.crypto.Keys
import org.web3j.crypto.Sign
import org.web3j.utils.Numeric
import java.time.Instant

/** Dedicated installation identity; never use an Ethereum wallet holding funds. */
/** Ký challenge bằng khóa riêng của thiết bị. */
class DeviceProof(privateHex: String) {
    private val key = ECKeyPair.create(Numeric.toBigInt(privateHex))
    val address: String = "0x" + Keys.getAddress(key.publicKey)
    /** Ký dữ liệu challenge theo định dạng mà bên xác minh yêu cầu. */
    fun sign(challenge: String): String {
        // Thêm tiền tố thông điệp Ethereum để chữ ký challenge theo cùng quy ước với bên xác minh.
        val signed = Sign.signPrefixedMessage(challenge.toByteArray(Charsets.UTF_8), key)
        return Numeric.toHexString(signed.r + signed.s + signed.v)
    }
}

/** Lưu các điều kiện được dùng để quyết định quyền xuất dữ liệu. */
data class DemoAccess(val verified: Boolean, val desktop: Boolean, val expiresAt: Instant) {
    /** Chỉ cấp quyền xuất khi bản quyền đã xác minh, có quyền desktop và còn hạn. */
    fun canExport(now: Instant): Boolean = verified && desktop && expiresAt.isAfter(now)
}
