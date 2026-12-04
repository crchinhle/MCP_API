package vn.emukey.licensedemo

import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import java.security.SecureRandom
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.concurrent.Executors

class MainActivity : ComponentActivity() {
    private val work = Executors.newFixedThreadPool(2)
    private val requests = DemoRequestGeneration()
    private val settings by lazy { getSharedPreferences("demo_device", MODE_PRIVATE) }
    private val api by lazy { LicenseApi(BuildConfig.RECEIVER_URL) }
    private val installationSecret by lazy {
        settings.getString("installation", null) ?: ByteArray(32).let { bytes ->
            SecureRandom().nextBytes(bytes)
            bytes.joinToString("") { "%02x".format(it) }.also { secret ->
                check(settings.edit().putString("installation", secret).commit())
            }
        }
    }
    private var products by mutableStateOf<List<DemoProduct>>(emptyList())
    private var product by mutableStateOf<DemoProduct?>(null)
    private var catalogLoading by mutableStateOf(false)
    private var catalogError by mutableStateOf(false)
    private var licenseKey by mutableStateOf("")
    private var busy by mutableStateOf(false)
    private var result by mutableStateOf<ActivationResult?>(null)
    private var unavailable by mutableStateOf(false)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        setContent {
            MaterialTheme {
                Surface(Modifier.fillMaxSize()) {
                    Column(
                        Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)
                            .padding(24.dp).verticalScroll(rememberScrollState()),
                        verticalArrangement = Arrangement.spacedBy(16.dp),
                    ) {
                        Text("Kích hoạt bản quyền", style = MaterialTheme.typography.headlineSmall)
                        if (catalogLoading || busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                        if (catalogError) {
                            Text("Chưa tải được danh mục ứng dụng.")
                            OutlinedButton(onClick = ::loadCatalog) { Text("Thử lại") }
                        } else if (!catalogLoading && products.isEmpty()) {
                            Text("Chưa có ứng dụng demo. Kiểm tra danh mục trên máy chủ nhà cung cấp.")
                        } else if (products.isNotEmpty()) {
                            ProductPicker()
                        }
                        val selected = product
                        if (selected != null) {
                            OutlinedTextField(
                                licenseKey, { licenseKey = it; clearResult() },
                                label = { Text("Mã bản quyền") },
                                visualTransformation = PasswordVisualTransformation(),
                                modifier = Modifier.fillMaxWidth(), singleLine = true,
                            )
                            Button(onClick = { activate(selected) }, enabled = !busy && licenseKey.isNotBlank()) {
                                Text("Kích hoạt")
                            }
                            if (registration(selected) != null) {
                                OutlinedButton(onClick = { checkAccess(selected) }, enabled = !busy) {
                                    Text("Kiểm tra quyền sử dụng")
                                }
                            }
                        }
                        if (unavailable) Text("Chưa kiểm tra được. Vui lòng thử lại.")
                        result?.let { response ->
                            Text(response.status.message, style = MaterialTheme.typography.titleMedium)
                            response.license?.let { license ->
                                val date = DateTimeFormatter.ofPattern("dd/MM/yyyy").withZone(ZoneId.systemDefault())
                                val time = DateTimeFormatter.ofPattern("dd/MM/yyyy HH:mm:ss").withZone(ZoneId.systemDefault())
                                val firstLabel = if (license.trackingComplete) "Kích hoạt lần đầu" else "Lần đầu ghi nhận"
                                Text(license.productName)
                                Text(license.planLabel)
                                Text("Bắt đầu ${date.format(license.periodStart)} · Hết hạn ${date.format(license.expiresAt)}")
                                Text("$firstLabel · ${time.format(license.firstActivatedAt)}")
                                license.maxDevices?.let { Text("Gói cho phép tối đa $it thiết bị") }
                                Text("Thiết bị ${license.deviceId.take(8)}")
                            }
                        }
                    }
                }
            }
        }
        loadCatalog()
    }

    @Composable
    private fun ProductPicker() {
        var expanded by remember { mutableStateOf(false) }
        Box {
            OutlinedButton(onClick = { expanded = true }) { Text(product?.name ?: "Chọn ứng dụng") }
            DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
                products.forEach { candidate ->
                    DropdownMenuItem(text = { Text(candidate.name) }, onClick = {
                        expanded = false
                        select(candidate)
                    })
                }
            }
        }
    }

    private fun loadCatalog() {
        catalogLoading = true
        catalogError = false
        work.execute {
            val loaded = runCatching { api.products() }
            runOnUiThread {
                if (isDestroyed) return@runOnUiThread
                catalogLoading = false
                loaded.onSuccess { items ->
                    products = items
                    items.firstOrNull { it.id == settings.getString("selected_product", null) }?.let(::select)
                }.onFailure { catalogError = true }
            }
        }
    }

    private fun registration(product: DemoProduct) = settings.getString("device.${product.id}", null)

    private fun select(next: DemoProduct) {
        product = next
        licenseKey = ""
        settings.edit().putString("selected_product", next.id).apply()
        clearResult()
        checkAccess(next)
    }

    private fun clearResult() {
        requests.next()
        result = null
        unavailable = false
        busy = false
    }

    private fun activate(product: DemoProduct) {
        val input = licenseKey
        submit(product, storeRegistration = true) { api.activate(product.id, input, installationSecret) }
    }

    private fun checkAccess(product: DemoProduct) {
        val deviceId = registration(product) ?: return
        submit(product) { api.check(product.id, deviceId, installationSecret) }
    }

    private fun submit(product: DemoProduct, storeRegistration: Boolean = false, request: () -> ActivationResult) {
        clearResult()
        busy = true
        val generation = requests.next()
        work.execute {
            val response = runCatching(request)
            runOnUiThread {
                if (isDestroyed || !requests.accepts(generation)) return@runOnUiThread
                busy = false
                result = response.getOrNull()
                unavailable = response.isFailure
                if (storeRegistration) result?.license?.let {
                    settings.edit().putString("device.${product.id}", it.deviceId).apply()
                    licenseKey = ""
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        product?.let(::checkAccess)
    }

    override fun onStop() {
        licenseKey = ""
        clearResult()
        super.onStop()
    }

    override fun onDestroy() {
        work.shutdownNow()
        super.onDestroy()
    }
}
