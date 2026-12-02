# Pushes through ntfy

[ntfy](https://ntfy.sh) is a free push service with a free Android app. Botyard can send three
things to it:

- each card that waits on you, with its answers as buttons (Approve and Reject, or up to three picks);
- each job that finishes;
- each fault: a failed run, a stuck job, the Claude bots paused at your limit.

Turn it on in **Settings → Pushes to the phone** on the map, or in the phone app under
**Style → Pushes through ntfy**. Both change the same settings.

## Subscribe the phone

1. Install **ntfy** on the phone, from Google Play or F-Droid.
2. Scan the QR code Settings shows (also on the **Pair a phone** step), or tap **Subscribe** in the
   Botyard app. ntfy opens on the topic. Tap **Subscribe**.
3. Press **Send a test push**.

## Answering from a push

A button on a card's push opens `botyard-answer://card?key=...&verb=...` in the Botyard app on the
same phone. The app:

1. reads the card again from the computer, with the phone's own key;
2. shows the fingerprint prompt (or the phone's PIN) with the card's words from the computer;
3. sends the answer through the same door the card screens use.

The link holds no key and no secret. Someone who could read the topic learns only that a card waits,
and cannot answer it. A card answered elsewhere first is said to be gone, and nothing is sent.
Answering from a push needs the Botyard app paired on that phone, with alerts on.

## Which server

- **ntfy.sh**, the free public server, is the default. Anyone who knows a topic's name can read it,
  so Botyard makes a long random topic, and the push says only that something happened. Card and
  job titles stay out unless you turn on **Say what each one is about**.
- **A server of your own.** ntfy is free to run yourself. Enter its address in Settings. If it is
  locked, add an access token. The token is kept on the computer, sent to that server as a header
  only, and never shown again. On your own server, pushes say what each card is about by default.

**New topic** makes a fresh topic. Pushes to the old one stop, so subscribe to the new one in ntfy.
