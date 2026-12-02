package org.botyard.live

import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** The app's handle on the live line: start it with the door's details, or stop it. */
class LiveModule : Module() {
  private val context get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("BotyardLive")

    /** `config` is JSON: { ways: [{ base, headers }], token, deviceId, signed, app }. */
    Function("start") { config: String ->
      Door.save(context, config)
      LiveService.start(context)
    }

    Function("stop") {
      Door.forget(context)
      LiveService.stop(context)
    }

    /** The fingerprint before something that needs it (the PC's screen). Resolves false when not given. */
    AsyncFunction("authenticate") { title: String, promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null) promise.resolve(false) else Auth.prompt(activity, title, "") { ok -> promise.resolve(ok) }
    }.runOnQueue(Queues.MAIN)

    Function("line") {
      Door.prefs(context).getString("line", null) ?: ""
    }
  }
}
