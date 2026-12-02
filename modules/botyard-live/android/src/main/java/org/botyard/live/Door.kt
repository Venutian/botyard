package org.botyard.live

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.Mac
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/** One way to the door, as the app's connection.ts makes it: an address and the headers it needs. */
data class Way(val base: String, val headers: Map<String, String>)

/**
 * What the service needs to reach the PC's door: the ways in order, the device key and id, and whether
 * the door reads signed requests. The same rules as the app's src/door.ts: on HTTPS the key goes as a
 * bearer token; on a way that is not HTTPS the request is signed (src/sign.ts) so the key never crosses
 * the network.
 */
class Door(val ways: List<Way>, private val token: String, private val deviceId: String, private val signed: Boolean, val appVersion: String) {

  fun headers(way: Way, method: String, path: String, body: ByteArray = ByteArray(0)): Map<String, String> {
    val out = HashMap(way.headers)
    out["X-Botyard-App"] = appVersion
    val secure = way.base.startsWith("https://", ignoreCase = true)
    if (!secure && signed && deviceId.isNotEmpty()) {
      val time = System.currentTimeMillis().toString()
      val nonce = hex(ByteArray(16).also { SecureRandom().nextBytes(it) })
      val bodyHash = hex(sha256(body))
      val text = listOf("botyard-request-v1", method.uppercase(), "/v1$path", time, nonce, bodyHash).joinToString("\n")
      val mac = Mac.getInstance("HmacSHA256")
      mac.init(SecretKeySpec(hex(sha256(token.toByteArray())).toByteArray(), "HmacSHA256"))
      out["X-Botyard-Device"] = deviceId
      out["X-Botyard-Time"] = time
      out["X-Botyard-Nonce"] = nonce
      out["X-Botyard-Body"] = bodyHash
      out["X-Botyard-Sign"] = hex(mac.doFinal(text.toByteArray()))
    } else {
      out["Authorization"] = "Bearer $token"
    }
    return out
  }

  /** Opens `path` on one way. The caller reads and closes it. */
  fun open(way: Way, method: String, path: String, body: ByteArray? = null, readTimeoutMs: Int = 15_000): HttpURLConnection {
    val c = URL("${way.base}/v1$path").openConnection() as HttpURLConnection
    c.requestMethod = method
    c.connectTimeout = 5_000
    c.readTimeout = readTimeoutMs
    c.useCaches = false
    for ((k, v) in headers(way, method, path, body ?: ByteArray(0))) c.setRequestProperty(k, v)
    if (body != null) {
      c.doOutput = true
      c.setRequestProperty("Content-Type", "application/json")
      c.setFixedLengthStreamingMode(body.size)
      c.outputStream.use { it.write(body) }
    }
    return c
  }

  /**
   * Posts JSON, trying each way in turn while none has answered: a change is sent once, so a way that
   * answered (even with a refusal) is never tried again. Returns the status and the answer's text.
   */
  fun post(path: String, json: JSONObject): Pair<Int, String> {
    var last: Exception? = null
    for (way in ways) {
      val c = try { open(way, "POST", path, json.toString().toByteArray()) } catch (e: Exception) { last = e; continue }
      try {
        val status = c.responseCode
        val text = (if (status < 400) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
        return status to text
      } catch (e: Exception) {
        last = e
      } finally {
        c.disconnect()
      }
    }
    throw last ?: IllegalStateException("No way to the PC")
  }

  /**
   * The door's live line as it is now: the first line `GET /v1/live` sends, from the first way that
   * answers. Used to read a card again before answering it from a push.
   */
  fun liveLine(): JSONObject? {
    for (way in ways) {
      val c = try { open(way, "GET", "/live", readTimeoutMs = 15_000) } catch (_: Exception) { continue }
      try {
        if (c.responseCode != 200) continue
        c.inputStream.bufferedReader().use { reader ->
          while (true) {
            val text = reader.readLine() ?: break
            if (text.startsWith("data: ")) return JSONObject(text.substring(6))
          }
        }
      } catch (_: Exception) {
        // The next way, if there is one.
      } finally {
        c.disconnect()
      }
    }
    return null
  }

  companion object {
    fun sha256(b: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(b)
    fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }

    fun from(json: JSONObject): Door {
      val ways = ArrayList<Way>()
      val list = json.optJSONArray("ways") ?: JSONArray()
      for (i in 0 until list.length()) {
        val w = list.getJSONObject(i)
        val h = HashMap<String, String>()
        val hs = w.optJSONObject("headers") ?: JSONObject()
        for (k in hs.keys()) h[k] = hs.getString(k)
        ways.add(Way(w.getString("base").trimEnd('/'), h))
      }
      return Door(ways, json.getString("token"), json.optString("deviceId"), json.optBoolean("signed"), json.optString("app", "1.0.0"))
    }

    // ── the door's details, kept sealed under a key in the Android Keystore ──
    private const val PREFS = "botyard-live"
    private const val ALIAS = "botyard-live"

    private fun key(): SecretKey {
      val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
      (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
      val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
      gen.init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
      return gen.generateKey()
    }

    fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun save(context: Context, config: String) {
      val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
      val sealed = cipher.iv + cipher.doFinal(config.toByteArray())
      prefs(context).edit().putString("door", Base64.encodeToString(sealed, Base64.NO_WRAP)).putBoolean("on", true).apply()
    }

    fun load(context: Context): Door? = try {
      val sealed = Base64.decode(prefs(context).getString("door", null) ?: return null, Base64.NO_WRAP)
      val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, sealed, 0, 12)) }
      from(JSONObject(String(cipher.doFinal(sealed, 12, sealed.size - 12))))
    } catch (e: Exception) {
      null
    }

    fun forget(context: Context) {
      prefs(context).edit().remove("door").putBoolean("on", false).apply()
    }
  }
}
