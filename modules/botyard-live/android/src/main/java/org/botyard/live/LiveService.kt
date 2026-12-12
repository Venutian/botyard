package org.botyard.live

import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.IBinder
import android.util.Log
import org.json.JSONObject
import java.net.HttpURLConnection

/**
 * Keeps one stream open to the door's `GET /v1/live` and turns each line it sends into the status
 * notification, the widget and an alert per new decision. Android needs an ongoing notification for a
 * service like this; it is the status line, so it is worth having.
 *
 * Battery: one idle TCP connection. The door writes only when the line changes, and a ping every
 * 45 s keeps Cloudflare (100 s) and home routers from closing it. A lost connection is tried again at
 * once when the network changes, otherwise after 2, 5, 15 and then 30 s.
 */
class LiveService : Service() {
  @Volatile private var running = false
  @Volatile private var current: HttpURLConnection? = null
  private var worker: Thread? = null
  private var callback: ConnectivityManager.NetworkCallback? = null
  private val lock = Object()

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    Alerts.channels(this)
    val text = Door.prefs(this).getString("line", null) ?: "Connecting to your PC…"
    val n = Alerts.status(this, text, System.currentTimeMillis())
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(Alerts.STATUS_ID, n, if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING else 0)
    } else {
      startForeground(Alerts.STATUS_ID, n)
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == STOP) {
      stopSelf()
      return START_NOT_STICKY
    }
    if (worker == null) {
      running = true
      worker = Thread({ loop() }, "botyard-live").apply { start() }
      watchNetwork()
    } else {
      // New details from the app (another way, a new key): start the stream again with them.
      current?.disconnect()
    }
    return START_STICKY
  }

  override fun onDestroy() {
    running = false
    current?.disconnect()
    worker?.interrupt()
    callback?.let { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(it) }
    super.onDestroy()
  }

  private fun watchNetwork() {
    val cb = object : ConnectivityManager.NetworkCallback() {
      private var now: Network? = null
      // Another network (home Wi-Fi back, or mobile data): the stream may be on a dead route, so start over.
      // Android names the network in use the moment this is registered; that one is no change.
      override fun onAvailable(network: Network) {
        val before = now
        now = network
        if (before == null || before == network) return
        current?.disconnect()
        synchronized(lock) { lock.notifyAll() }
      }
    }
    getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(cb)
    callback = cb
  }

  private fun loop() {
    var failures = 0
    while (running) {
      val door = Door.load(this)
      if (door == null) { stopSelf(); return }
      var heard = false
      for (way in door.ways) {
        if (!running) return
        try {
          val c = door.open(way, "GET", "/live", readTimeoutMs = 120_000)
          current = c
          if (c.responseCode != 200) {
            Log.w(TAG, "the door answered ${c.responseCode} on ${way.base}")
            c.disconnect()
            continue
          }
          heard = true
          failures = 0
          Log.i(TAG, "listening on ${way.base}")
          c.inputStream.bufferedReader().use { reader ->
            while (running) {
              val text = reader.readLine() ?: break
              if (text.startsWith("data: ")) onLine(JSONObject(text.substring(6)))
            }
          }
        } catch (e: Exception) {
          if (running) Log.i(TAG, "lost ${way.base}: ${e.message}")
        } finally {
          current?.disconnect()
          current = null
        }
        if (heard) break
      }
      if (!running) return
      if (!heard) failures += 1
      showStatus(Door.prefs(this).getString("line", null)?.let { "$it · reconnecting" } ?: "Cannot reach your PC · trying again", "Reconnecting")
      val wait = if (heard) 1_000L else listOf(2_000L, 5_000L, 15_000L, 30_000L)[minOf(failures - 1, 3)]
      synchronized(lock) { try { lock.wait(wait) } catch (_: InterruptedException) { return } }
    }
  }

  private fun showStatus(text: String, state: String) {
    getSystemService(NotificationManager::class.java).notify(Alerts.STATUS_ID, Alerts.status(this, text, System.currentTimeMillis()))
    LiveWidget.show(this, state)
  }

  private fun onLine(json: JSONObject) {
    val line = Alerts.line(json.optInt("working"), json.optInt("waiting"), json.optString("pace"))
    val prefs = Door.prefs(this)
    prefs.edit().putString("line", line).apply()
    val spend = json.optJSONObject("spend")
    LiveWidget.keep(this, json.optString("pace"), json.optInt("waiting"), json.optInt("jobs"), spend?.optLong("cents") ?: 0, spend?.optLong("tokens") ?: 0)
    showStatus(line, "Live")

    val nm = getSystemService(NotificationManager::class.java)
    val decisions = json.optJSONArray("decisions")
    val keys = HashSet<String>()
    val first = !prefs.contains("seen")
    val seen = HashSet(prefs.getStringSet("seen", emptySet()) ?: emptySet())
    if (decisions != null) for (i in 0 until decisions.length()) {
      val d = decisions.getJSONObject(i)
      val key = d.getString("key")
      keys.add(key)
      // The first line only learns what already waits, so turning this on does not set off a burst.
      if (!first && key !in seen) {
        Log.i(TAG, "alert $key at ${System.currentTimeMillis()}")
        nm.notify(Alerts.idOf(key), Alerts.decision(this, d))
      }
    }
    // A fault the PC marks urgent (the yard has stood still) alerts once as well; the other faults are read in the app.
    val faults = json.optJSONArray("faults")
    if (faults != null) for (i in 0 until faults.length()) {
      val f = faults.getJSONObject(i)
      if (!f.optBoolean("urgent")) continue
      val key = f.getString("key")
      keys.add(key)
      if (!first && key !in seen) {
        Log.i(TAG, "alert $key at ${System.currentTimeMillis()}")
        nm.notify(Alerts.idOf(key), Alerts.fault(this, f))
      }
    }
    // A decision answered anywhere else leaves the phone too, and so does a fault that is over.
    for (key in seen - keys) nm.cancel(Alerts.idOf(key))
    prefs.edit().putStringSet("seen", keys).apply()
  }

  companion object {
    const val TAG = "BotyardLive"
    const val STOP = "org.botyard.live.STOP"

    fun start(context: Context) {
      val i = Intent(context, LiveService::class.java)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(i) else context.startService(i)
    }

    fun stop(context: Context) {
      context.stopService(Intent(context, LiveService::class.java))
      context.getSystemService(NotificationManager::class.java).cancel(Alerts.STATUS_ID)
      LiveWidget.show(context, "Off")
    }
  }
}
