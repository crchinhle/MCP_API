/** Chuyển trạng thái kích hoạt thành nội dung và thành phần hiển thị Compose. */
package vn.emukey.licensedemo

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

enum class StatusTone {
    SUCCESS,
    WARNING,
    DANGER,
    INFO,
    NEUTRAL,
}

/** Ánh xạ trạng thái bản quyền sang nhóm màu nhất quán. */
fun ActivationStatus.tone(): StatusTone = when (this) {
    ActivationStatus.ACTIVE -> StatusTone.SUCCESS
    ActivationStatus.DEVICE_REMOVED,
    ActivationStatus.SUSPENDED,
    ActivationStatus.DEVICE_LIMIT,
    -> StatusTone.WARNING
    ActivationStatus.EXPIRED,
    ActivationStatus.REVOKED,
    ActivationStatus.PLAN_MISMATCH,
    ActivationStatus.INVALID,
    -> StatusTone.DANGER
    ActivationStatus.NOT_READY -> StatusTone.INFO
    ActivationStatus.NO_KEY,
    ActivationStatus.OFFLINE,
    -> StatusTone.NEUTRAL
}

internal data class StatusColors(
    val text: Color,
    val background: Color,
    val border: Color,
)

/** Cung cấp bảng màu tương ứng với nhóm trạng thái. */
internal fun StatusTone.colors(): StatusColors = when (this) {
    StatusTone.SUCCESS -> StatusColors(
        text = Color(0xFF166534),
        background = Color(0xFFF0FDF4),
        border = Color(0xFFBBF7D0),
    )
    StatusTone.WARNING -> StatusColors(
        text = Color(0xFF92400E),
        background = Color(0xFFFFFBEB),
        border = Color(0xFFFDE68A),
    )
    StatusTone.DANGER -> StatusColors(
        text = Color(0xFFB91C1C),
        background = Color(0xFFFEF2F2),
        border = Color(0xFFFECACA),
    )
    StatusTone.INFO -> StatusColors(
        text = Color(0xFF1D4ED8),
        background = Color(0xFFEFF6FF),
        border = Color(0xFFBFDBFE),
    )
    StatusTone.NEUTRAL -> StatusColors(
        text = Color(0xFF4B5563),
        background = Color(0xFFF3F4F6),
        border = Color(0xFFD1D5DB),
    )
}

internal val AppTeal = Color(0xFF0F766E)
internal val CardBorderColor = Color(0xFFE5E7EB)
internal val SecondaryTextColor = Color(0xFF4B5563)
internal val MutedTextColor = Color(0xFF6B7280)

/** Hiển thị nhãn trạng thái bản quyền ở dạng gọn. */
@Composable
internal fun StatusChip(
    status: ActivationStatus,
    modifier: Modifier = Modifier,
) {
    val palette = status.tone().colors()
    Surface(
        modifier = modifier.heightIn(min = 28.dp),
        shape = RoundedCornerShape(999.dp),
        color = palette.background,
        border = BorderStroke(1.dp, palette.border),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(8.dp)
                    .clip(CircleShape)
                    .background(palette.text),
            )
            Text(
                text = status.message,
                color = palette.text,
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/** Chọn tiêu đề chi tiết theo trạng thái kích hoạt. */
internal fun ActivationStatus.detailHeadline(): String = when (this) {
    ActivationStatus.INVALID -> "Không hợp lệ"
    ActivationStatus.NOT_READY -> "Chưa sẵn sàng"
    else -> message
}

/** Chọn lời giải thích phù hợp với kết quả kiểm tra bản quyền. */
internal fun statusExplanation(
    status: ActivationStatus,
    devicePlanName: String,
    mismatchedPlanName: String?,
    lastResponseSummary: String?,
): String = when (status) {
    ActivationStatus.ACTIVE -> "Máy đang dùng được key này."
    ActivationStatus.DEVICE_REMOVED -> "Máy đã bị gỡ khỏi key. Nhập lại key để dùng tiếp."
    ActivationStatus.EXPIRED -> "Key đã hết hạn."
    ActivationStatus.REVOKED -> "Key đã bị thu hồi."
    ActivationStatus.SUSPENDED -> "Key đang tạm ngưng."
    ActivationStatus.DEVICE_LIMIT -> "Key đã đủ số máy theo gói."
    ActivationStatus.PLAN_MISMATCH ->
        "Key thuộc gói ${mismatchedPlanName ?: "không rõ"}, máy này cần gói $devicePlanName."
    ActivationStatus.NO_KEY -> "Nhập key để kích hoạt máy này."
    ActivationStatus.OFFLINE ->
        if (lastResponseSummary != null) {
            "Không kết nối được máy chủ. Kết quả lần cuối: $lastResponseSummary."
        } else {
            "Không kết nối được máy chủ."
        }
    ActivationStatus.INVALID -> status.message
    ActivationStatus.NOT_READY -> status.message
}

/** Trình bày trạng thái chính và số liệu bản quyền của thiết bị. */
@Composable
internal fun StatusHeroCard(
    status: ActivationStatus,
    explanation: String,
    checkedAtLabel: String?,
    expiresAtLabel: String?,
    usageLabel: String?,
    modifier: Modifier = Modifier,
) {
    val palette = status.tone().colors()
    Column(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(palette.background)
            .border(1.dp, palette.border, RoundedCornerShape(16.dp))
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(12.dp)
                    .clip(CircleShape)
                    .background(palette.text),
            )
            Text(
                text = status.detailHeadline(),
                style = MaterialTheme.typography.headlineSmall,
                fontWeight = FontWeight.Bold,
                color = palette.text,
            )
        }
        Text(
            text = explanation,
            style = MaterialTheme.typography.bodyMedium,
            color = palette.text,
        )
        if (checkedAtLabel != null) {
            Text(
                text = "Kiểm tra lúc $checkedAtLabel",
                style = MaterialTheme.typography.labelSmall,
                color = MutedTextColor,
            )
        }
        if (status == ActivationStatus.ACTIVE) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                StatusMetricTile(
                    label = "Hết hạn",
                    value = expiresAtLabel ?: "—",
                    borderColor = palette.border,
                    modifier = Modifier.weight(1f),
                )
                StatusMetricTile(
                    label = "Thiết bị",
                    value = usageLabel ?: "—",
                    borderColor = palette.border,
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

@Composable
private fun StatusMetricTile(
    label: String,
    value: String,
    borderColor: Color,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(12.dp))
            .background(Color.White)
            .border(1.dp, borderColor, RoundedCornerShape(12.dp))
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = SecondaryTextColor,
        )
        Text(
            text = value,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold,
            color = Color(0xFF111827),
        )
    }
}
