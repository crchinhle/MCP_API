/** Điều phối giao diện Compose và các thao tác bản quyền trên thiết bị ảo. */
package vn.emukey.licensedemo

import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.pullToRefresh
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import java.security.SecureRandom
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.concurrent.Executors

/** Quản lý màn hình, danh mục sản phẩm và thao tác bản quyền theo vòng đời Android. */
class MainActivity : ComponentActivity() {
    private val work = Executors.newFixedThreadPool(2)
    private val settings by lazy { getSharedPreferences("demo_device", MODE_PRIVATE) }
    private val store by lazy { VirtualDeviceStore.open(this) }
    private val api by lazy { LicenseApi(BuildConfig.RECEIVER_URL) }
    private val installationSecret by lazy {
        settings.getString("installation", null) ?: ByteArray(32).let { bytes ->
            SecureRandom().nextBytes(bytes)
            bytes.joinToString("") { "%02x".format(it) }.also { secret ->
                check(settings.edit().putString("installation", secret).commit())
            }
        }
    }

    private var devices by mutableStateOf<List<VirtualDevice>>(emptyList())
    private var products by mutableStateOf<List<DemoProduct>>(emptyList())
    private var catalogLoading by mutableStateOf(false)
    private var catalogError by mutableStateOf(false)
    private val busyDevices = mutableStateMapOf<String, Unit>()
    private var foreground by mutableStateOf(false)
    private var creating by mutableStateOf(false)
    private var selectedCode by mutableStateOf<String?>(null)
    private var selectedCodes by mutableStateOf<Set<String>>(emptySet())
    private var confirmDelete by mutableStateOf(false)
    private var licenseKey by mutableStateOf("")
    private var storeReadable = true
    private var storageError by mutableStateOf(false)

    /** Khởi tạo trạng thái ứng dụng và gắn giao diện Compose. */
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        runCatching { store.load() }
            .onSuccess { devices = it }
            .onFailure { storeReadable = false; storageError = true }

        setContent {
            MaterialTheme(
                colorScheme = lightColorScheme(
                    primary = AppTeal,
                    onPrimary = Color.White,
                    background = Color(0xFFF9FAFB),
                    surface = Color(0xFFF9FAFB),
                ),
            ) {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                    val selected = devices.firstOrNull { it.code == selectedCode }
                    val selecting = !creating && selected == null && selectedCodes.isNotEmpty()
                    BackHandler(enabled = creating || selected != null || selecting) {
                        if (creating || selected != null) showList() else clearSelection()
                    }
                    LaunchedEffect(selected?.code, foreground) {
                        if (selected == null || !foreground) return@LaunchedEffect
                        while (true) {
                            delay(30_000)
                            devices.firstOrNull { it.code == selected.code }?.let(::checkAccess)
                        }
                    }
                    Column(
                        Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing).imePadding().padding(20.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        if (storageError) Text("Không lưu hoặc đọc được danh sách máy.", color = MaterialTheme.colorScheme.error)
                        when {
                            creating -> CreateDevice()
                            selected != null -> DeviceDetail(selected)
                            else -> DeviceList()
                        }
                    }
                }
            }
        }
    }

    /** Hiển thị thiết bị ảo và thông tin trạng thái để người dùng chọn. */
    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    private fun DeviceList() {
        val refreshing = busyDevices.isNotEmpty()
        val selecting = selectedCodes.isNotEmpty()
        val haptic = LocalHapticFeedback.current
        val pullState = rememberPullToRefreshState()
        val cardShape = RoundedCornerShape(12.dp)
        Text("Máy ảo", style = MaterialTheme.typography.headlineSmall)
        if (selecting) {
            SelectionBar(
                count = selectedCodes.size,
                allSelected = devices.isNotEmpty() && selectedCodes.size == devices.size,
                onSelectAll = { selectedCodes = devices.mapTo(LinkedHashSet()) { it.code } },
                onDelete = { confirmDelete = true },
                onCancel = ::clearSelection,
            )
        } else {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(onClick = {
                    creating = true
                    loadCatalog()
                }, enabled = storeReadable) { Text("Tạo máy mới") }
                OutlinedButton(onClick = ::refreshDevices, enabled = !refreshing) { Text("Làm mới") }
            }
        }
        if (confirmDelete && selecting) {
            DeleteDevicesDialog(
                count = selectedCodes.size,
                onConfirm = ::deleteSelectedDevices,
                onDismiss = { confirmDelete = false },
            )
        }
        Box(
            modifier = Modifier
                .fillMaxSize()
                .pullToRefresh(
                    isRefreshing = refreshing && !selecting,
                    state = pullState,
                    enabled = !selecting,
                    onRefresh = ::refreshDevices,
                ),
        ) {
            LazyColumn(Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (devices.isEmpty()) item { Text("Chưa có máy ảo.") }
                items(devices, key = { it.code }) { device ->
                    val status = device.currentStatus()
                    val palette = status.tone().colors()
                    val summaryLine = device.summaryLine(status)
                    val isSelected = device.code in selectedCodes
                    Card(
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 48.dp)
                            .clip(cardShape)
                            .combinedClickable(
                                onClick = {
                                    if (selecting) toggleSelection(device.code) else showDevice(device.code)
                                },
                                onLongClick = {
                                    if (!selecting) haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                    toggleSelection(device.code)
                                },
                            ),
                        shape = cardShape,
                        colors = CardDefaults.cardColors(
                            containerColor = if (isSelected) Color(0xFFF0FDFA) else Color.White,
                        ),
                        border = BorderStroke(if (isSelected) 2.dp else 1.dp, if (isSelected) AppTeal else CardBorderColor),
                    ) {
                        Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min)) {
                            Box(
                                modifier = Modifier
                                    .width(4.dp)
                                    .fillMaxHeight()
                                    .background(palette.text),
                            )
                            if (selecting) {
                                Box(
                                    modifier = Modifier
                                        .padding(start = 12.dp)
                                        .align(Alignment.CenterVertically),
                                ) {
                                    Checkbox(checked = isSelected, onCheckedChange = null)
                                }
                            }
                            Column(
                                modifier = Modifier
                                    .weight(1f)
                                    .padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = device.name,
                                        style = MaterialTheme.typography.titleMedium,
                                        fontWeight = FontWeight.SemiBold,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    StatusChip(
                                        status = status,
                                        modifier = Modifier.widthIn(max = 190.dp),
                                    )
                                }
                                Text(
                                    text = "${device.code} · ${device.productName} · ${device.planName}",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = SecondaryTextColor,
                                )
                                if (summaryLine != null) {
                                    Text(
                                        text = summaryLine,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = Color(0xFF1F2937),
                                    )
                                }
                                device.latest?.let {
                                    Text(
                                        text = "Kiểm tra lúc ${it.time.asTime()}",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MutedTextColor,
                                    )
                                }
                            }
                        }
                    }
                }
            }
            if (!selecting) {
                PullToRefreshDefaults.Indicator(
                    state = pullState,
                    isRefreshing = refreshing,
                    modifier = Modifier.align(Alignment.TopCenter),
                )
            }
        }
    }

    /** Hiển thị thanh thao tác khi người dùng chọn nhiều máy ảo. */
    @Composable
    private fun SelectionBar(
        count: Int,
        allSelected: Boolean,
        onSelectAll: () -> Unit,
        onDelete: () -> Unit,
        onCancel: () -> Unit,
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Đã chọn $count máy", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TextButton(onClick = onSelectAll, enabled = !allSelected) { Text("Chọn tất cả") }
                Button(
                    onClick = onDelete,
                    colors = ButtonDefaults.buttonColors(
                        containerColor = MaterialTheme.colorScheme.error,
                        contentColor = MaterialTheme.colorScheme.onError,
                    ),
                ) { Text("Xóa") }
                OutlinedButton(onClick = onCancel) { Text("Hủy") }
            }
        }
    }

    /** Hộp thoại xác nhận xóa cục bộ các máy ảo đã chọn. */
    @Composable
    private fun DeleteDevicesDialog(
        count: Int,
        onConfirm: () -> Unit,
        onDismiss: () -> Unit,
    ) {
        AlertDialog(
            onDismissRequest = onDismiss,
            title = { Text("Xóa $count máy ảo?") },
            text = {
                Text(
                    "Máy sẽ bị xóa khỏi ứng dụng này. Chỗ máy trên bản quyền vẫn được giữ; " +
                        "gỡ máy trên web hoặc ứng dụng quản lý nếu muốn giải phóng.",
                )
            },
            confirmButton = {
                TextButton(
                    onClick = onConfirm,
                    colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
                ) { Text("Xóa") }
            },
            dismissButton = {
                TextButton(onClick = onDismiss) { Text("Hủy") }
            },
        )
    }

    /** Thu thập thông tin sản phẩm và gói khi thêm thiết bị ảo. */
    @Composable
    private fun CreateDevice() {
        var name by remember { mutableStateOf("") }
        var code by remember { mutableStateOf("") }
        var product by remember { mutableStateOf<DemoProduct?>(null) }
        var plan by remember { mutableStateOf<DemoPlan?>(null) }
        val existing = devices.firstOrNull { it.code == code.trim() }
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            OutlinedButton(onClick = ::showList) { Text("Danh sách máy") }
            Text("Tạo máy mới", style = MaterialTheme.typography.headlineSmall)
            OutlinedTextField(name, { if (it.length <= 80) name = it }, label = { Text("Tên máy") },
                singleLine = true, modifier = Modifier.fillMaxWidth())
            OutlinedTextField(code, { code = it }, label = { Text("Mã máy") },
                singleLine = true, modifier = Modifier.fillMaxWidth())
            if (catalogLoading) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (catalogError) {
                Text("Chưa tải được danh mục ứng dụng.")
                OutlinedButton(onClick = ::loadCatalog) { Text("Thử lại") }
            } else if (!catalogLoading && products.isEmpty()) {
                Text("Chưa có ứng dụng demo.")
            }
            Picker("Ứng dụng", product?.name, products, { it.name }) {
                product = it
                plan = null
            }
            Picker("Gói bản quyền", plan?.name, product?.plans.orEmpty(), { it.name }) { plan = it }
            if (product?.plans?.isEmpty() == true) Text("Ứng dụng này chưa có gói bản quyền.")
            val selectedProduct = product
            val selectedPlan = plan
            Button(
                enabled = existing != null || (code.isNotBlank() && name.isNotBlank() && selectedProduct != null && selectedPlan != null),
                onClick = {
                    if (existing != null) {
                        showDevice(existing.code)
                    } else if (selectedProduct != null && selectedPlan != null) {
                        val device = VirtualDevice(name.trim(), code.trim(), selectedProduct.id, selectedProduct.name,
                            selectedPlan.id, selectedPlan.name)
                        if (saveDevices(devices + device)) showDevice(device.code)
                    }
                },
            ) { Text("Tạo") }
        }
    }

    @Composable
    private fun <T> Picker(label: String, selected: String?, options: List<T>, name: (T) -> String, onSelect: (T) -> Unit) {
        var expanded by remember { mutableStateOf(false) }
        Column {
            Text(label)
            Box {
                OutlinedButton(onClick = { expanded = true }, enabled = options.isNotEmpty()) {
                    Text(selected ?: "Chọn ${label.lowercase()}")
                }
                DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
                    options.forEach { option ->
                        DropdownMenuItem(text = { Text(name(option)) }, onClick = {
                            expanded = false
                            onSelect(option)
                        })
                    }
                }
            }
        }
    }

    /** Hiển thị tình trạng bản quyền và thao tác áp dụng cho thiết bị đang chọn. */
    @Composable
    private fun DeviceDetail(device: VirtualDevice) {
        val busy = device.code in busyDevices
        val status = device.currentStatus()
        val removed = device.lastResponse?.status == ActivationStatus.DEVICE_REMOVED
        val lastSummary = device.lastResponse?.let { "${it.status.message}, ${it.time.asTime()}" }
        val explanation = statusExplanation(
            status = status,
            devicePlanName = device.planName,
            mismatchedPlanName = device.latest?.planName,
            lastResponseSummary = lastSummary,
        )
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            OutlinedButton(onClick = ::showList) { Text("Danh sách máy") }
            Text("${device.name} · ${device.code}", style = MaterialTheme.typography.headlineSmall)
            StatusHeroCard(
                status = status,
                explanation = explanation,
                checkedAtLabel = device.latest?.time?.asTime(),
                expiresAtLabel = device.expiresAt?.asDate(),
                usageLabel = device.usage(),
            )
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = Color.White),
                border = BorderStroke(1.dp, CardBorderColor),
            ) {
                Column(
                    modifier = Modifier.padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text("Ứng dụng · ${device.productName}")
                    Text("Gói bản quyền · ${device.planName}")
                    Text("Bắt đầu · ${device.periodStart?.asDate() ?: "—"}")
                    Text("Hết hạn · ${device.expiresAt?.asDate() ?: "—"}")
                    Text("Số máy · ${device.usage() ?: "—"}")
                    Text("Mã thiết bị · ${device.deviceId ?: "—"}")
                }
            }
            if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (device.deviceId != null) {
                OutlinedButton(onClick = { checkAccess(device) }, enabled = !busy) { Text("Kiểm tra lại") }
            }
            if (device.deviceId == null || removed) {
                OutlinedTextField(licenseKey, { licenseKey = it }, label = { Text("Mã bản quyền") },
                    singleLine = true, visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                    modifier = Modifier.fillMaxWidth(), enabled = !busy)
                Button(onClick = { activate(device) }, enabled = !busy && licenseKey.isNotBlank()) {
                    Text(if (removed) "Nhập lại key" else "Kích hoạt")
                }
            }
        }
    }

    private fun showList() {
        creating = false
        selectedCode = null
        licenseKey = ""
    }

    private fun showDevice(code: String) {
        creating = false
        selectedCode = code
        licenseKey = ""
        devices.firstOrNull { it.code == code }?.let(::checkAccess)
    }

    /** Tải danh mục cho thao tác tạo thiết bị. */
    private fun loadCatalog() {
        if (catalogLoading) return
        catalogLoading = true
        catalogError = false
        work.execute {
            val result = runCatching { api.products() }
            runOnUiThread {
                if (isDestroyed) return@runOnUiThread
                catalogLoading = false
                result.onSuccess { products = it }.onFailure { catalogError = true }
            }
        }
    }

    /** Cập nhật kết quả kiểm tra của các thiết bị cần làm mới. */
    private fun refreshDevices() {
        devices.forEach(::checkAccess)
    }

    /** Gửi yêu cầu kích hoạt và cập nhật kết quả cho thiết bị đã chọn. */
    private fun activate(device: VirtualDevice) {
        val input = licenseKey
        licenseKey = ""
        submit(device, activation = true) { secret ->
            api.activate(device.productId, input, secret, device.planId, device.name)
        }
    }

    /** Yêu cầu nhà cung cấp kiểm tra quyền của thiết bị đã liên kết. */
    private fun checkAccess(device: VirtualDevice) {
        val id = device.deviceId ?: return
        submit(device, activation = false) { secret -> api.check(device.productId, id, secret, device.name) }
    }

    /** Điều phối lời gọi bản quyền và cập nhật kết quả vào trạng thái thiết bị. */
    private fun submit(device: VirtualDevice, activation: Boolean, request: (String) -> ActivationResult) {
        if (!foreground || device.code in busyDevices) return
        // Tách secret theo mã thiết bị để mỗi thiết bị ảo được nhà cung cấp nhận diện riêng.
        val secret = deriveInstallationSecret(installationSecret, device.code)
        busyDevices[device.code] = Unit
        work.execute {
            val result = runCatching { request(secret) }.getOrNull()
            val check = DeviceCheck(result?.status ?: ActivationStatus.OFFLINE, Instant.now(), result?.mismatchedPlanName)
            runOnUiThread {
                if (isDestroyed) return@runOnUiThread
                busyDevices.remove(device.code)
                val license = result?.license
                val lastResponse = if (result != null && (!activation || license != null)) check else device.lastResponse
                val updated = device.copy(
                    deviceId = license?.deviceId ?: device.deviceId,
                    latest = check,
                    lastResponse = lastResponse,
                    periodStart = license?.periodStart ?: device.periodStart,
                    expiresAt = license?.expiresAt ?: device.expiresAt,
                    activeDevices = if (license != null) license.activeDevices else device.activeDevices,
                    maxDevices = if (license != null) license.maxDevices else device.maxDevices,
                )
                saveDevices(devices.map { if (it.code == device.code) updated else it })
            }
        }
    }

    /** Đảo trạng thái chọn của một máy ảo và tự thoát khi không còn mục nào. */
    private fun toggleSelection(code: String) {
        selectedCodes = if (code in selectedCodes) selectedCodes - code else selectedCodes + code
        if (selectedCodes.isEmpty()) confirmDelete = false
    }

    /** Hủy chế độ chọn nhiều và đóng hộp thoại xóa nếu đang mở. */
    private fun clearSelection() {
        selectedCodes = emptySet()
        confirmDelete = false
    }

    /** Loại bỏ các mã đã chọn không còn tồn tại trong danh sách máy hiện tại. */
    private fun pruneSelection(current: List<VirtualDevice>) {
        if (selectedCodes.isEmpty()) return
        val valid = current.mapTo(HashSet()) { it.code }
        val pruned = selectedCodes.filterTo(LinkedHashSet()) { it in valid }
        if (pruned.size != selectedCodes.size) selectedCodes = pruned
        if (selectedCodes.isEmpty()) confirmDelete = false
    }

    /** Xóa cục bộ các máy ảo đang chọn và dọn trạng thái bận tương ứng. */
    private fun deleteSelectedDevices() {
        val toDelete = selectedCodes
        confirmDelete = false
        if (toDelete.isEmpty()) return
        if (saveDevices(devices.withoutCodes(toDelete))) {
            toDelete.forEach { busyDevices.remove(it) }
            clearSelection()
        }
    }

    /** Lưu danh sách thiết bị và phản ánh kết quả lưu cho caller. */
    private fun saveDevices(next: List<VirtualDevice>): Boolean =
        runCatching { store.save(next) }
            .onSuccess {
                devices = next
                storageError = false
                pruneSelection(next)
            }
            .onFailure { storageError = true }
            .isSuccess

    override fun onStart() {
        super.onStart()
        foreground = true
        refreshDevices()
    }

    override fun onStop() {
        foreground = false
        licenseKey = ""
        super.onStop()
    }

    override fun onDestroy() {
        work.shutdownNow()
        super.onDestroy()
    }
}

private fun Instant.asDate(): String = DateTimeFormatter.ofPattern("dd/MM/yyyy").withZone(ZoneId.systemDefault()).format(this)
private fun Instant.asTime(): String = DateTimeFormatter.ofPattern("HH:mm").withZone(ZoneId.systemDefault()).format(this)

private fun VirtualDevice.usage(): String? {
    val max = maxDevices ?: return null
    return "${activeDevices ?: "—"}/$max máy"
}

private fun VirtualDevice.currentStatus(): ActivationStatus = latest?.status ?: ActivationStatus.NO_KEY

private fun VirtualDevice.summaryLine(status: ActivationStatus): String? = when (status) {
    ActivationStatus.ACTIVE -> listOfNotNull(
        expiresAt?.let { "Hết hạn ${it.asDate()}" },
        usage(),
    ).joinToString(" · ").takeIf { it.isNotEmpty() }
    ActivationStatus.OFFLINE -> lastResponse?.let { "Lần cuối: ${it.status.message}, ${it.time.asTime()}" }
    ActivationStatus.PLAN_MISMATCH -> "Key thuộc gói ${latest?.planName ?: "không rõ"}"
    else -> null
}
