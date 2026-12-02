package org.botyard.live

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import org.json.JSONObject

/**
 * The notifications: the ongoing status line the foreground service must show anyway, and one alert
 * per decision with its answers on it. Nothing here goes through any server but the PC's own door.
 */
object Alerts {
  const val STATUS_CHANNEL = "botyard-status"
  const val DECISION_CHANNEL = "botyard-decisions"
  const val STATUS_ID = 4201
  private const val GROUP = "botyard-decisions"

  fun channels(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = context.getSystemService(NotificationManager::class.java)
    nm.createNotificationChannel(NotificationChannel(STATUS_CHANNEL, "Crew status", NotificationManager.IMPORTANCE_LOW).apply {
      description = "Who works, what waits on you and the pace, kept up to date"
      setShowBadge(false)
    })
    nm.createNotificationChannel(NotificationChannel(DECISION_CHANNEL, "Decisions", NotificationManager.IMPORTANCE_HIGH).apply {
      description = "A decision that waits on you, the moment it does"
    })
  }

  private fun builder(context: Context, channel: String) =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(context, channel) else @Suppress("DEPRECATION") Notification.Builder(context)

  private fun openApp(context: Context, code: Int): PendingIntent? {
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
    launch.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED
    return PendingIntent.getActivity(context, code, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  }

  private fun icon(context: Context): Int {
    val id = context.resources.getIdentifier("notification_icon", "drawable", context.packageName)
    return if (id != 0) id else context.applicationInfo.icon
  }

  /** The status line, as the notification and the widget both say it. */
  fun line(working: Int, waiting: Int, pace: String): String {
    val parts = mutableListOf("$working working", "$waiting wait${if (waiting == 1) "s" else ""} on you")
    if (pace.isNotEmpty()) parts.add("pace ${pace.replaceFirstChar { it.uppercase() }}")
    return parts.joinToString(" · ")
  }

  fun status(context: Context, text: String, since: Long): Notification = builder(context, STATUS_CHANNEL)
    .setSmallIcon(icon(context))
    .setContentTitle(text)
    .setOngoing(true)
    .setOnlyAlertOnce(true)
    .setShowWhen(false)
    .setWhen(since)
    .setCategory(Notification.CATEGORY_STATUS)
    .setContentIntent(openApp(context, STATUS_ID))
    .build()

  fun idOf(key: String) = key.hashCode() and 0x7fffffff

  /** One decision's alert: its words; a tap opens the app. */
  fun decision(context: Context, d: JSONObject, note: String = ""): Notification {
    val kind = d.optString("kind")
    val b = builder(context, DECISION_CHANNEL)
      .setSmallIcon(icon(context))
      .setContentTitle(if (kind == "approval") "Needs your approval" else "Decision for you")
      .setContentText(if (note.isNotEmpty()) note else d.optString("title"))
      .setStyle(Notification.BigTextStyle().bigText(if (note.isNotEmpty()) "$note\n${d.optString("title")}" else d.optString("title")))
      .setCategory(Notification.CATEGORY_MESSAGE)
      .setAutoCancel(true)
      .setGroup(GROUP)
      .setContentIntent(openApp(context, idOf(d.getString("key"))))
    return b.build()
  }
}
