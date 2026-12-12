package org.botyard.live

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.Context
import android.content.Intent
import android.os.Build
import org.json.JSONObject

/**
 * The notifications: the ongoing status line the foreground service must show anyway, one alert
 * per decision with its answers on it, and one per urgent fault (the yard has stood still). Nothing here goes through any server but the PC's own door.
 */
object Alerts {
  const val STATUS_CHANNEL = "botyard-status"
  const val DECISION_CHANNEL = "botyard-decisions"
  const val FAULT_CHANNEL = "botyard-faults"
  const val STATUS_ID = 4201
  const val REPLY = "reply"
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
    nm.createNotificationChannel(NotificationChannel(FAULT_CHANNEL, "Yard stands still", NotificationManager.IMPORTANCE_HIGH).apply {
      description = "Little or nothing ran for an hour while jobs are open"
    })
  }

  private fun builder(context: Context, channel: String) =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(context, channel) else @Suppress("DEPRECATION") Notification.Builder(context)

  private fun openApp(context: Context, code: Int): PendingIntent? {
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
    launch.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED
    return PendingIntent.getActivity(context, code, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  }

  /** The yard's hex nut in one colour: Android draws a notification icon as a silhouette, so the app's own would be a blob. */
  private fun icon(context: Context) = R.drawable.botyard_live_icon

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

  private fun answer(context: Context, d: JSONObject, verb: String, label: String, option: String = "", reply: Boolean = false): Notification.Action {
    val intent = Intent(context, AnswerActivity::class.java)
      .setAction("org.botyard.live.ANSWER.${d.getString("key")}.$verb.$option")
      .putExtra("decision", d.toString())
      .putExtra("verb", verb)
      .putExtra("option", option)
      .putExtra("label", label)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION)
    // A reply's text is written into the intent by the system, so that one must stay mutable.
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or if (reply && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else PendingIntent.FLAG_IMMUTABLE
    val pending = PendingIntent.getActivity(context, (d.getString("key") + verb + option).hashCode(), intent, flags)
    val action = Notification.Action.Builder(null, label, pending)
    if (reply) action.addRemoteInput(RemoteInput.Builder(REPLY).setLabel("Why not?").build())
    return action.build()
  }

  /** One decision's alert: its words, and the answers it can take here. */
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
    if (kind == "approval" || kind == "confirm") {
      b.addAction(answer(context, d, "yes", d.optString("yes", "Yes")))
      b.addAction(answer(context, d, "no", d.optString("no", "No")))
      b.addAction(answer(context, d, "no", "${d.optString("no", "No")}, saying why", reply = true))
    } else {
      val options = d.optJSONArray("options")
      if (options != null) for (i in 0 until minOf(3, options.length())) {
        val o = options.getJSONObject(i)
        b.addAction(answer(context, d, "pick", o.getString("label"), o.getString("id")))
      }
    }
    return b.build()
  }

  /** A fault that cannot wait for the next look at the app: its words, and a tap opens the app. */
  fun fault(context: Context, f: JSONObject): Notification {
    val detail = f.optString("detail")
    val b = builder(context, FAULT_CHANNEL)
      .setSmallIcon(icon(context))
      .setContentTitle(f.optString("title"))
      .setCategory(Notification.CATEGORY_ERROR)
      .setAutoCancel(true)
      .setContentIntent(openApp(context, idOf(f.getString("key"))))
    if (detail.isNotEmpty()) b.setContentText(detail).setStyle(Notification.BigTextStyle().bigText(detail))
    return b.build()
  }

  /** A short word after an answer went in; it goes away by itself. */
  fun done(context: Context, key: String, text: String) {
    val n = builder(context, DECISION_CHANNEL).setSmallIcon(icon(context)).setContentTitle(text).setAutoCancel(true)
      .setGroup(GROUP).setOnlyAlertOnce(true)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) n.setTimeoutAfter(4_000)
    context.getSystemService(NotificationManager::class.java).notify(idOf(key), n.build())
  }
}
