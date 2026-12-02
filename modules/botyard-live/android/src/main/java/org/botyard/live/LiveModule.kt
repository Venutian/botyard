package org.botyard.live

import expo.modules.kotlin.exception.Exceptions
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

    Function("line") {
      Door.prefs(context).getString("line", null) ?: ""
    }
  }
}
