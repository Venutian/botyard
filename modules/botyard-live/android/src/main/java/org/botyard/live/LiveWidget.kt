package org.botyard.live

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.RemoteViews
import java.util.Locale

/**
 * The home-screen widget: the pace, the cards that wait on you, the jobs running and what the crew used
 * today, from the live line the service keeps (LiveService). Each number is a tap into its own screen
 * (`botyard://open/<place>`, read by src/openLink.ts). The widget fetches nothing of its own.
 */
class LiveWidget : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    show(context)
  }

  companion object {
    /** The numbers from one line of the door's live stream, kept for the widget. */
    fun keep(context: Context, pace: String, waiting: Int, jobs: Int, cents: Long, tokens: Long) {
      Door.prefs(context).edit()
        .putString("w_pace", pace).putInt("w_waiting", waiting).putInt("w_jobs", jobs)
        .putLong("w_cents", cents).putLong("w_tokens", tokens).apply()
    }

    /** `state` is what the header says: Live, Reconnecting, Off. Null keeps the last one. */
    fun show(context: Context, state: String? = null) {
      val prefs = Door.prefs(context)
      if (state != null) prefs.edit().putString("w_state", state).apply()
      val manager = AppWidgetManager.getInstance(context)
      val ids = manager.getAppWidgetIds(ComponentName(context, LiveWidget::class.java))
      if (ids.isEmpty()) return
      val known = prefs.contains("w_waiting")
      val views = RemoteViews(context.packageName, R.layout.botyard_live_widget)
      views.setTextViewText(R.id.botyard_live_state, prefs.getString("w_state", null) ?: "Not connected")
      views.setTextViewText(R.id.botyard_live_pace_value, if (known) paceWord(prefs.getString("w_pace", "") ?: "") else "–")
      views.setTextViewText(R.id.botyard_live_cards_value, if (known) prefs.getInt("w_waiting", 0).toString() else "–")
      views.setTextViewText(R.id.botyard_live_jobs_value, if (known) prefs.getInt("w_jobs", 0).toString() else "–")
      val (spend, label) = spendWords(prefs.getLong("w_cents", 0), prefs.getLong("w_tokens", 0))
      views.setTextViewText(R.id.botyard_live_spend_value, if (known) spend else "–")
      views.setTextViewText(R.id.botyard_live_spend_label, label)
      views.setOnClickPendingIntent(R.id.botyard_live_head, open(context, "home", 4210))
      views.setOnClickPendingIntent(R.id.botyard_live_pace, open(context, "pace", 4211))
      views.setOnClickPendingIntent(R.id.botyard_live_cards, open(context, "tray", 4212))
      views.setOnClickPendingIntent(R.id.botyard_live_jobs, open(context, "jobs", 4213))
      views.setOnClickPendingIntent(R.id.botyard_live_spend, open(context, "spend", 4214))
      manager.updateAppWidget(ids, views)
    }

    fun paceWord(pace: String) = if (pace.isEmpty()) "–" else pace.replaceFirstChar { it.uppercase() }

    /** Money when the crew spent any; tokens when it ran on subscriptions, which bill nothing. */
    fun spendWords(cents: Long, tokens: Long): Pair<String, String> = when {
      cents > 0 -> String.format(Locale.US, "$%.2f", cents / 100.0) to "Spent today"
      tokens >= 1_000_000 -> String.format(Locale.US, "%.1fM", tokens / 1_000_000.0) to "Tokens today"
      tokens >= 1_000 -> "${tokens / 1_000}k" to "Tokens today"
      else -> tokens.toString() to "Tokens today"
    }

    /** The app at one place. Aimed at this package, so no other app is offered the link. */
    private fun open(context: Context, place: String, code: Int): PendingIntent {
      val intent = Intent(Intent.ACTION_VIEW, Uri.parse("botyard://open/$place"))
        .setPackage(context.packageName)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      return PendingIntent.getActivity(context, code, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
  }
}
