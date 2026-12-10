package net.restrodine.app

import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager

/**
 * Keeps Restrodine running while the restaurant is open, also with the screen off: the local database,
 * sync, and printing tickets that other devices send to this phone's printers. Its notification says
 * whether the phone is online, offline or still has bills to send.
 */
class RuntimeService : Service() {
    private val main = Handler(Looper.getMainLooper())
    private var wake: PowerManager.WakeLock? = null
    private var lastText = ""

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        val n = notification("Starting Restrodine…")
        if (Build.VERSION.SDK_INT >= 34) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        else startForeground(ID, n)
        // Printing and sync must keep going with the screen off; the CPU only, never the screen.
        wake = (getSystemService(Context.POWER_SERVICE) as PowerManager).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "restrodine:runtime").apply {
            setReferenceCounted(false); acquire()
        }
        Runtime.start(this)
        main.post(tick)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        Runtime.start(this)
        return START_STICKY
    }

    override fun onDestroy() {
        main.removeCallbacks(tick)
        wake?.release()
        super.onDestroy()
    }

    private val tick = object : Runnable {
        override fun run() {
            Thread {
                val text = describe()
                if (text != lastText) {
                    lastText = text
                    getSystemService(android.app.NotificationManager::class.java).notify(ID, notification(text))
                }
            }.start()
            main.postDelayed(this, 8000)
        }
    }

    private fun describe(): String {
        if (Runtime.phase == Runtime.Phase.FAILED) return "Couldn't start: ${Runtime.message}"
        if (Runtime.phase != Runtime.Phase.READY) return Runtime.message.ifEmpty { "Starting Restrodine…" }
        val s = Runtime.status() ?: return "Starting Restrodine…"
        val pending = s.optInt("pending")
        return when {
            s.optBoolean("updateNeeded") -> "Restrodine was updated online: install the new app version to keep syncing"
            s.optString("mode") == "edge" && pending > 0 -> "Offline · $pending ${if (pending == 1) "bill" else "bills"} waiting to send"
            s.optString("mode") == "edge" -> "Offline · billing carries on"
            s.optString("mode") == "down" -> "No internet · sign in once online to bill offline"
            s.optBoolean("ready") -> "Online · ready offline"
            else -> "Online"
        }
    }

    private fun notification(text: String): Notification {
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, RestrodineApp.CHANNEL_STATUS)
            .setSmallIcon(R.drawable.ic_stat_restrodine)
            .setContentTitle("Restrodine")
            .setContentText(text)
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .build()
    }

    companion object {
        private const val ID = 1
        fun start(ctx: Context) {
            ctx.startForegroundService(Intent(ctx, RuntimeService::class.java))
        }
    }
}
