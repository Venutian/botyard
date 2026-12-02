package org.botyard.live

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Starts the live line again after the phone starts or the app is updated, when it was on. */
class BootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
    if (Door.prefs(context).getBoolean("on", false)) try { LiveService.start(context) } catch (_: Exception) { /* not allowed now; the app starts it when opened */ }
  }
}
