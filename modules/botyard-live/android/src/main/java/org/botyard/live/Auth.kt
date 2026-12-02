package org.botyard.live

import android.app.Activity
import android.app.KeyguardManager
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal

/** The fingerprint, with the phone's PIN when the finger is not taken. False when the phone has no lock at all. */
object Auth {
  fun prompt(activity: Activity, title: String, subtitle: String, done: (Boolean) -> Unit) {
    if (!activity.getSystemService(KeyguardManager::class.java).isDeviceSecure || Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return done(false)
    val b = BiometricPrompt.Builder(activity).setTitle(title)
    if (subtitle.isNotEmpty()) b.setSubtitle(subtitle.take(120))
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      b.setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL)
    } else {
      @Suppress("DEPRECATION") b.setDeviceCredentialAllowed(true)
    }
    b.build().authenticate(CancellationSignal(), activity.mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
      override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult?) = done(true)
      override fun onAuthenticationError(errorCode: Int, errString: CharSequence?) = done(false)
    })
  }
}
