# Tailscale or Headscale as a way in

A tailnet joins your own devices into one private network, over WireGuard. Botyard can use one to
reach the computer from the phone away from home. It works next to the home Wi-Fi, the WireGuard
tunnel and Cloudflare, and the app keeps whichever answers first. The order it tries them in is
home Wi-Fi, then WireGuard, then the tailnet, then Cloudflare.

- **Tailscale**: the personal plan is free. It needs a Tailscale account.
- **Headscale**: a free control server you run yourself. The Tailscale apps connect to it, so no
  Tailscale account is needed.

Botyard installs nothing and signs into nothing for this. You set the tailnet up, and Botyard only
notices it.

## Set it up

1. Install Tailscale on the computer that runs Botyard, and sign in (or point it at your Headscale
   server with `tailscale up --login-server https://your-headscale`).
2. Install the Tailscale app on the phone and join the same tailnet.
3. Restart Botyard, or just wait: the door reads the computer's addresses on each request.

That is all. The computer gets an address in `100.64.0.0/10` (like `100.101.102.103`). The door
finds it on the `tailscale0` interface, or on any interface with an address in that range, and:

- tells the app in `GET /v1/hello` (`tailnet: "100.101.102.103:5288"`), so a paired phone learns it
  the next time it reaches the computer;
- puts it in every new pairing link (`&tailnet=...`), so a phone paired now knows it from the start;
- shows it on **Pair a phone** on the map, where you can also pick it as the address to pair
  over, and under **Devices** on the phone.

## Pairing over the tailnet

On the map's **Pair a phone** step, pick the address marked **(Tailscale)**. The phone then pairs
over the tailnet, from anywhere, as long as Tailscale is on in the phone. The pairing code works
the same way as at home: good once, for ten minutes.

## Is it safe

The door listens on every address of the computer, and each phone still needs its own key. Only
devices in your tailnet can reach a tailnet address. Inside it the app talks plain HTTP, which the
tailnet encrypts, and it signs every request, so the phone's key never crosses the network.

## When it does not work

- **The tailnet row is missing.** Run `tailscale ip -4` on the computer. If it prints nothing,
  Tailscale is not up there.
- **The phone cannot reach it.** Check that Tailscale is on in the phone, and that both devices show
  as connected in the Tailscale app. On Windows, allow Botyard through the firewall for the
  Tailscale network too.
- **A phone hotspot.** Some mobile carriers also hand out addresses in `100.64.0.0/10`. The door
  prefers the address on Tailscale's own interface, so that one wins when both are there.
