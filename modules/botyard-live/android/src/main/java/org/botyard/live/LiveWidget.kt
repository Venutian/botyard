package org.botyard.live

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews

/** A one-line home-screen widget: the same words as the status notification. */
class LiveWidget : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    show(context, Door.prefs(context).getString("line", null) ?: "Not connected")
  }

  companion object {
    fun show(context: Context, text: String) {
      val manager = AppWidgetManager.getInstance(context)
      val ids = manager.getAppWidgetIds(ComponentName(context, LiveWidget::class.java))
      if (ids.isEmpty()) return
      val views = RemoteViews(context.packageName, R.layout.botyard_live_widget)
      views.setTextViewText(R.id.botyard_live_line, text)
      context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
        views.setOnClickPendingIntent(R.id.botyard_live_root, PendingIntent.getActivity(context, 4202, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
      }
      manager.updateAppWidget(ids, views)
    }
  }
}
