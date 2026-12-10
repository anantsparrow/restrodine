package net.restrodine.app

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager

class RestrodineApp : Application() {
    override fun onCreate() {
        super.onCreate()
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL_STATUS, "Restrodine status", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Shows whether Restrodine is online, offline or waiting to send bills."
            setShowBadge(false)
        })
    }

    companion object {
        const val CHANNEL_STATUS = "status"
    }
}
