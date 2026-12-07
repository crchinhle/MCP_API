package vn.emukey.licensedemo

import org.junit.Assert.assertEquals
import org.junit.Test

class StatusToneTest {
    @Test
    fun `every activation status maps to the expected web status tone`() {
        val expected = mapOf(
            ActivationStatus.ACTIVE to StatusTone.SUCCESS,
            ActivationStatus.DEVICE_REMOVED to StatusTone.WARNING,
            ActivationStatus.SUSPENDED to StatusTone.WARNING,
            ActivationStatus.DEVICE_LIMIT to StatusTone.WARNING,
            ActivationStatus.EXPIRED to StatusTone.DANGER,
            ActivationStatus.REVOKED to StatusTone.DANGER,
            ActivationStatus.PLAN_MISMATCH to StatusTone.DANGER,
            ActivationStatus.INVALID to StatusTone.DANGER,
            ActivationStatus.NOT_READY to StatusTone.INFO,
            ActivationStatus.NO_KEY to StatusTone.NEUTRAL,
            ActivationStatus.OFFLINE to StatusTone.NEUTRAL,
        )

        assertEquals(expected, ActivationStatus.entries.associateWith { it.tone() })
    }

    @Test
    fun `status explanations cover plan mismatch and offline summaries`() {
        assertEquals(
            "Key thuộc gói Pro, máy này cần gói Cơ bản.",
            statusExplanation(
                status = ActivationStatus.PLAN_MISMATCH,
                devicePlanName = "Cơ bản",
                mismatchedPlanName = "Pro",
                lastResponseSummary = null,
            ),
        )
        assertEquals(
            "Không kết nối được máy chủ. Kết quả lần cuối: Còn hiệu lực, 09:30.",
            statusExplanation(
                status = ActivationStatus.OFFLINE,
                devicePlanName = "Cơ bản",
                mismatchedPlanName = null,
                lastResponseSummary = "Còn hiệu lực, 09:30",
            ),
        )
    }
}
