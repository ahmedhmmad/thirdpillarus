package us.thirdpillar.field

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager

/**
 * Keeps the app running, the processor awake and the Wi-Fi on while this phone is the hub, also with the screen locked or another
 * app open. The hub itself is in the app (Dart); this service only stops Android from freezing it.
 */
class HubService : Service() {
    private var awake: PowerManager.WakeLock? = null
    private var wifi: WifiManager.WifiLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val notification = notification()
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
            } else {
                startForeground(NOTIFICATION, notification)
            }
        } catch (_: IllegalStateException) {
            // The app left the screen in the same moment and Android refuses: the hub works while the app is open.
            stopSelf()
            return START_NOT_STICKY
        }
        if (awake == null) {
            // No time limit: the hub runs as long as the distribution, and onDestroy lets go of both.
            awake = getSystemService(PowerManager::class.java)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "$packageName:hub")
                .apply { setReferenceCounted(false); acquire() }
            @Suppress("DEPRECATION") // the newer mode works only while the screen is on
            wifi = (applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager)
                .createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "$packageName:hub")
                .apply { setReferenceCounted(false); acquire() }
        }
        // Not restarted by itself: without the app there is no hub.
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        wifi?.release()
        awake?.release()
        super.onDestroy()
    }

    private fun notification(): Notification {
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, getString(R.string.field_hub_channel), NotificationManager.IMPORTANCE_LOW),
        )
        val open = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE,
        )
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_notify_sync_noanim)
            .setContentTitle(getString(R.string.field_hub_on))
            .setContentText(getString(R.string.field_hub_keep))
            .setContentIntent(open)
            .setOngoing(true)
            .build()
    }

    companion object {
        private const val CHANNEL = "hub"
        private const val NOTIFICATION = 1

        /**
         * Starts or stops it. startService, not startForegroundService: staff start the hub with the app open, and a hub that stops
         * again at once must not crash the app for a notification it never showed.
         */
        fun keep(context: Context, on: Boolean) {
            val intent = Intent(context, HubService::class.java)
            if (on) context.startService(intent) else context.stopService(intent)
        }
    }
}
