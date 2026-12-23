package us.thirdpillar.field

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import java.io.IOException
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import android.view.WindowManager
import io.flutter.embedding.android.FlutterFragmentActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import okhttp3.tls.HeldCertificate
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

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
            if (call.method == "wifiTunnel") {
                val port = call.argument<Int>("port")!!
                val timeout = call.argument<Int>("timeoutMs")!!
                // On its own thread: calls are taken one after the other, and a hub that does not answer must not hold the next one.
                thread(isDaemon = true) {
                    val local = try {
                        Result.success(wifiTunnel(port, timeout))
                    } catch (e: Exception) {
                        Result.failure(e)
                    }
                    runOnUiThread {
                        local.fold(
                            { result.success(it) },
                            { result.error("hub_unreachable", "The hub did not answer on the Wi-Fi network", null) },
                        )
                    }
                }
                return@setMethodCallHandler
            }
            if (call.method == "keepServing") {
                val on = call.arguments == true
                runOnUiThread {
                    try {
                        HubService.keep(this, on)
                        serving = on
                        result.success(null)
                        if (on) askForNotifications()
                    } catch (_: RuntimeException) {
                        // Android does not let an app in the background start it: the hub works while the app is open.
                        result.error("hub_service", "The hub service did not start", null)
                    }
                }
                return@setMethodCallHandler
            }
            if (call.method == "keepScreenOn") {
                val on = call.arguments == true
                runOnUiThread {
                    if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                }
                result.success(null)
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

    /**
     * Connects to the hub (the gateway of the joined Wi-Fi) and returns a port of this phone that leads to it, once; null without
     * Wi-Fi. A hub has no internet, so Android keeps mobile data as the default network and an ordinary socket would never reach the
     * hub. Only this socket is opened on the Wi-Fi network: binding the whole app to it would catch the API calls too. The bytes are
     * TLS from end to end; Dart checks the hub's pinned certificate.
     */
    private fun wifiTunnel(port: Int, timeoutMs: Int): Int? {
        val manager = getSystemService(ConnectivityManager::class.java)
        @Suppress("DEPRECATION")
        val (network, gateway) = manager.allNetworks.asSequence()
            .filter { manager.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true }
            .firstNotNullOfOrNull { network ->
                manager.getLinkProperties(network)?.routes.orEmpty()
                    .firstOrNull { it.isDefaultRoute && it.gateway is Inet4Address && it.gateway?.isSiteLocalAddress == true }
                    ?.gateway?.let { network to it }
            } ?: return null
        val hub = network.socketFactory.createSocket()
        val entry: ServerSocket
        try {
            hub.connect(InetSocketAddress(gateway, port), timeoutMs)
            entry = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))
        } catch (e: IOException) {
            hub.close()
            throw e
        }
        val local = entry.localPort
        thread(isDaemon = true) {
            try {
                val app = entry.use {
                    // The app connects at once, or it gave up: then the hub gets its place back.
                    it.soTimeout = TUNNEL_ACCEPT_MS
                    it.accept()
                }
                app.use {
                    // Neither end may hold the threads for ever; the app gives up long before this.
                    hub.soTimeout = TUNNEL_IDLE_MS
                    app.soTimeout = TUNNEL_IDLE_MS
                    val back = thread(isDaemon = true) { pipe(hub, app) }
                    pipe(app, hub)
                    back.join()
                }
            } catch (_: IOException) {
                // the app sees a closed connection and treats the hub as out of reach
            } finally {
                hub.close()
            }
        }
        return local
    }

    /** Copies one direction until it ends, then closes both ends: every exchange is one question and one answer. */
    private fun pipe(from: Socket, to: Socket) {
        try {
            from.getInputStream().copyTo(to.getOutputStream())
        } catch (_: IOException) {
        } finally {
            from.close()
            to.close()
        }
    }

    private companion object {
        const val TUNNEL_ACCEPT_MS = 2_000
        const val TUNNEL_IDLE_MS = 20_000
        const val ASK_NOTIFICATIONS = 4_801
    }

    private var serving = false

    /** Android 13 and later show the hub's notification only if the person allows it. The hub does not wait for the answer. */
    private fun askForNotifications() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return
        requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), ASK_NOTIFICATIONS)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        // The service started before the answer, so its notification is shown again now that it may be seen.
        if (requestCode != ASK_NOTIFICATIONS || !serving) return
        if (grantResults.firstOrNull() != PackageManager.PERMISSION_GRANTED) return
        try {
            HubService.keep(this, true)
        } catch (_: RuntimeException) {
            // The hub goes on; only its notification is missing.
        }
    }

    /** The hub lives in the app, which ends here: a service left behind would claim that this phone still answers. */
    override fun cleanUpFlutterEngine(flutterEngine: FlutterEngine) {
        HubService.keep(this, false)
        super.cleanUpFlutterEngine(flutterEngine)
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
