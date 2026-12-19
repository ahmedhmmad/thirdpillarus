package us.thirdpillar.field

import android.os.Bundle
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import java.net.Inet4Address
import android.view.WindowManager
import io.flutter.embedding.android.FlutterFragmentActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import okhttp3.tls.HeldCertificate
import java.util.concurrent.TimeUnit

// FlutterFragmentActivity: local_auth (Task 10) needs a FragmentActivity.
class MainActivity : FlutterFragmentActivity() {
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        val messenger = flutterEngine.dartExecutor.binaryMessenger
        MethodChannel(
            messenger, "us.thirdpillar.field/hub",
            io.flutter.plugin.common.StandardMethodCodec.INSTANCE,
            messenger.makeBackgroundTaskQueue(),
        ).setMethodCallHandler { call, result ->
            if (call.method == "gateway") {
                val manager = getSystemService(ConnectivityManager::class.java)
                @Suppress("DEPRECATION")
                val gateway = manager.allNetworks.asSequence()
                    .filter { manager.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true }
                    .flatMap { manager.getLinkProperties(it)?.routes.orEmpty().asSequence() }
                    .firstOrNull { it.isDefaultRoute && it.gateway is Inet4Address && it.gateway?.isSiteLocalAddress == true }
                    ?.gateway?.hostAddress
                result.success(gateway)
                return@setMethodCallHandler
            }
            if (call.method != "generate") {
                result.notImplemented()
                return@setMethodCallHandler
            }
            try {
                val identity = HeldCertificate.Builder()
                    .ecdsa256()
                    .commonName("field-hub.local")
                    .duration(30, TimeUnit.DAYS)
                    .build()
                result.success(mapOf(
                    "certificate" to identity.certificatePem(),
                    "privateKey" to identity.privateKeyPkcs8Pem(),
                ))
            } catch (_: Exception) {
                result.error("hub_identity", "Certificate generation failed", null)
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        // No screenshots, screen recording or recent-apps previews of beneficiary data.
        window.setFlags(
            WindowManager.LayoutParams.FLAG_SECURE,
            WindowManager.LayoutParams.FLAG_SECURE,
        )
        super.onCreate(savedInstanceState)
    }
}
