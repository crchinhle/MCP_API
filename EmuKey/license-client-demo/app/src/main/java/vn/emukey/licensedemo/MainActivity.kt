package vn.emukey.licensedemo

import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import java.security.SecureRandom
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.concurrent.Executors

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
    private var licenseKey by mutableStateOf("")
    private var storeReadable = true
    private var storageError by mutableStateOf(false)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        runCatching { store.load() }
            .onSuccess { devices = it }
            .onFailure { storeReadable = false; storageError = true }

        setContent {
            MaterialTheme {
                Surface(Modifier.fillMaxSize()) {
                    val selected = devices.firstOrNull { it.code == selectedCode }
                    BackHandler(enabled = creating || selected != null, onBack = ::showList)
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

    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    private fun DeviceList() {
        val refreshing = busyDevices.isNotEmpty()
        Text("Máy ảo", style = MaterialTheme.typography.headlineSmall)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = {
                creating = true
                loadCatalog()
            }, enabled = storeReadable) { Text("Tạo máy mới") }
            OutlinedButton(onClick = ::refreshDevices, enabled = !refreshing) { Text("Làm mới") }
        }
        PullToRefreshBox(isRefreshing = refreshing, onRefresh = ::refreshDevices, modifier = Modifier.fillMaxSize()) {
            LazyColumn(Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (devices.isEmpty()) item { Text("Chưa có máy ảo.") }
                items(devices, key = { it.code }) { device ->
                    OutlinedCard(onClick = { showDevice(device.code) }, modifier = Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text("${device.name} · ${device.code}", style = MaterialTheme.typography.titleMedium)
                            Text("${device.productName} / ${device.planName}")
                            Text(device.statusText())
                            device.latest?.let { Text("Kiểm tra lúc ${it.time.asTime()}") }
                        }
                    }
                }
            }
        }
    }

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

    @Composable
    private fun DeviceDetail(device: VirtualDevice) {
        val busy = device.code in busyDevices
        val removed = device.lastResponse?.status == ActivationStatus.DEVICE_REMOVED
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            OutlinedButton(onClick = ::showList) { Text("Danh sách máy") }
            Text("${device.name} · ${device.code}", style = MaterialTheme.typography.headlineSmall)
            Text("Ứng dụng · ${device.productName}")
            Text("Gói bản quyền · ${device.planName}")
            Text("Bắt đầu · ${device.periodStart?.asDate() ?: "—"}")
            Text("Hết hạn · ${device.expiresAt?.asDate() ?: "—"}")
            Text("Số máy · ${device.usage() ?: "—"}")
            Text("Mã thiết bị · ${device.deviceId ?: "—"}")
            Text(device.statusText(), style = MaterialTheme.typography.titleMedium)
            device.latest?.let { check ->
                Text("Kiểm tra lúc ${check.time.asTime()}")
                if (check.status == ActivationStatus.PLAN_MISMATCH) {
                    Text("Key thuộc gói ${check.planName ?: "không rõ"}, máy này cần gói ${device.planName}")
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

    private fun refreshDevices() {
        devices.forEach(::checkAccess)
    }

    private fun activate(device: VirtualDevice) {
        val input = licenseKey
        licenseKey = ""
        submit(device, activation = true) { secret ->
            api.activate(device.productId, input, secret, device.planId, device.name)
        }
    }

    private fun checkAccess(device: VirtualDevice) {
        val id = device.deviceId ?: return
        submit(device, activation = false) { secret -> api.check(device.productId, id, secret, device.name) }
    }

    private fun submit(device: VirtualDevice, activation: Boolean, request: (String) -> ActivationResult) {
        if (!foreground || device.code in busyDevices) return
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

    private fun saveDevices(next: List<VirtualDevice>): Boolean =
        runCatching { store.save(next) }
            .onSuccess { devices = next; storageError = false }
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

private fun VirtualDevice.statusText(): String {
    val status = latest?.status ?: ActivationStatus.NO_KEY
    return when (status) {
        ActivationStatus.ACTIVE -> listOfNotNull(status.message, expiresAt?.let { "hết hạn ${it.asDate()}" }, usage()).joinToString(" · ")
        ActivationStatus.OFFLINE -> lastResponse?.let { "${status.message} (lần cuối: ${it.status.message}, ${it.time.asTime()})" }
            ?: status.message
        else -> status.message
    }
}
