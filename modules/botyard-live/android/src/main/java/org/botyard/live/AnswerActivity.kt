package org.botyard.live

import android.app.Activity
import android.app.KeyguardManager
import android.app.NotificationManager
import android.app.RemoteInput
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.widget.Toast
import org.json.JSONArray
import org.json.JSONObject

/**
 * Answers a decision from its notification. It shows nothing of its own: the fingerprint prompt (or
 * the phone's PIN, when the finger is not taken), then the answer goes to the very door endpoint the
 * app's card screens use, and the alert says how it went.
 */
class AnswerActivity : Activity() {
  companion object {
    /** Only this activity takes the scheme, so a push's button never asks which app to open. */
    const val LINK_SCHEME = "botyard-answer"
  }

  private lateinit var decision: JSONObject
  private var verb = ""
  private var option = ""
  private var label = ""
  private var reply = ""

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val link = intent.data
    if (intent.action == Intent.ACTION_VIEW && link?.scheme == LINK_SCHEME) return fromLink(link)
    decision = try { JSONObject(intent.getStringExtra("decision") ?: "") } catch (_: Exception) { finish(); return }
    verb = intent.getStringExtra("verb") ?: ""
    option = intent.getStringExtra("option") ?: ""
    label = intent.getStringExtra("label") ?: ""
    reply = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(Alerts.REPLY)?.toString()?.trim() ?: ""
    ask()
  }

  /**
   * A button on a push from ntfy: `botyard-answer://card?key=approval:ap1&verb=yes`. The link names the
   * card and the answer and nothing else, so anything could have sent it. The card is read again from
   * the door with this phone's own key. Its words, and the label the fingerprint prompt shows, come
   * from there and not from the link. A card that no longer waits is said so, and nothing is sent.
   */
  private fun fromLink(link: Uri) {
    val key = link.getQueryParameter("key") ?: ""
    verb = link.getQueryParameter("verb") ?: ""
    option = link.getQueryParameter("option") ?: ""
    val door = Door.load(this)
    if (key.isEmpty() || verb !in setOf("yes", "no", "pick") || door == null) {
      // Not paired for alerts on this phone: the app opens, and the card is answered there.
      packageManager.getLaunchIntentForPackage(packageName)?.let { startActivity(it) }
      finish()
      return
    }
    Thread {
      val found = try { door.liveLine()?.optJSONArray("decisions")?.let { list -> (0 until list.length()).map { list.getJSONObject(it) }.firstOrNull { it.optString("key") == key } } } catch (_: Exception) { null }
      runOnUiThread {
        val words = found?.let { labelOf(it) }
        if (found == null || words == null) {
          Toast.makeText(this, if (found == null) "That card no longer waits, or your PC cannot be reached" else "Open Botyard to answer this one", Toast.LENGTH_LONG).show()
          if (found != null) packageManager.getLaunchIntentForPackage(packageName)?.let { startActivity(it) }
          finish()
        } else {
          decision = found
          label = words
          ask()
        }
      }
    }.start()
  }

  /** The answer's words as the door says them; null when this card cannot take that answer from a push. */
  private fun labelOf(d: JSONObject): String? = when {
    verb == "yes" && d.optString("kind") in setOf("approval", "confirm") -> d.optString("yes", "Yes")
    verb == "no" && d.optString("kind") in setOf("approval", "confirm") -> d.optString("no", "No")
    verb == "pick" && d.optString("kind") == "choice" -> d.optJSONArray("options")?.let { o -> (0 until o.length()).map { o.getJSONObject(it) }.firstOrNull { it.optString("id") == option }?.optString("label") }
    else -> null
  }

  private fun ask() {
    val keyguard = getSystemService(KeyguardManager::class.java)
    if (!keyguard.isDeviceSecure) {
      // Without a screen lock there is nothing to prove who is answering: the app opens instead.
      Toast.makeText(this, "Set a screen lock with a fingerprint to answer from alerts", Toast.LENGTH_LONG).show()
      packageManager.getLaunchIntentForPackage(packageName)?.let { startActivity(it) }
      finish()
      return
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) prompt() else legacy(keyguard)
  }

  private fun prompt() = Auth.prompt(this, "$label?", decision.optString("title")) { ok -> if (ok) send() else finish() }

  @Suppress("DEPRECATION")
  private fun legacy(keyguard: KeyguardManager) {
    val ask = keyguard.createConfirmDeviceCredentialIntent("$label?", decision.optString("title").take(120)) ?: return send()
    startActivityForResult(ask, 1)
  }

  @Deprecated("Deprecated in Java")
  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    super.onActivityResult(requestCode, resultCode, data)
    if (resultCode == RESULT_OK) send() else finish()
  }

  /** The path and body of the answer, as src/api.ts sends it from the card screens. */
  private fun request(): Pair<String, JSONObject>? {
    val id = decision.optString("id")
    val job = decision.optString("job")
    return when (decision.optString("kind")) {
      "approval" -> "/approvals/$id/${if (verb == "yes") "approve" else "reject"}" to JSONObject().apply { if (reply.isNotEmpty()) put("note", reply) }
      "confirm" -> if (verb == "yes") "/jobs/$job/questions/$id/accept" to JSONObject()
        else "/jobs/$job/questions/$id/reject" to JSONObject().apply { if (reply.isNotEmpty()) put("reason", reply) }
      "choice" -> if (option.isEmpty() || id.isEmpty()) null else "/jobs/$job/questions/$id/respond" to JSONObject().put("answers",
        JSONArray().put(JSONObject().put("questionId", decision.optString("item")).put("optionIds", JSONArray().put(option))))
      else -> null
    }
  }

  private fun send() {
    val key = decision.optString("key")
    val asked = request()
    val door = Door.load(this)
    if (asked == null || door == null) { finish(); return }
    getSystemService(NotificationManager::class.java).cancel(Alerts.idOf(key))
    Thread {
      val said = try {
        val (status, text) = door.post(asked.first, asked.second)
        Log.i(LiveService.TAG, "answered $key: $status")
        if (status in 200..299) "Sent: $label" else "Not sent: ${try { JSONObject(text).optString("error") } catch (_: Exception) { "the PC said $status" }}"
      } catch (e: Exception) {
        "Not sent: cannot reach your PC"
      }
      runOnUiThread {
        if (said.startsWith("Sent")) Alerts.done(this, key, said)
        else getSystemService(NotificationManager::class.java).notify(Alerts.idOf(key), Alerts.decision(this, decision, said))
        finish()
      }
    }.start()
  }
}
