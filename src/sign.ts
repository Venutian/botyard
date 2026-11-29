/**
 * Signing a request to the phone's door, and opening a pairing code's answer. Plain JavaScript with
 * no imports, so the app (which has no crypto library) and the door's tests run the very same code
 * and cannot drift apart.
 *
 * A signed request, on a way that is not HTTPS, carries no key. It carries:
 *
 *   X-Botyard-Device   the device's id
 *   X-Botyard-Time     the phone's clock, in milliseconds since 1970
 *   X-Botyard-Nonce    32 hex characters, new for every request
 *   X-Botyard-Body     SHA-256 of the body, in hex (of nothing, when there is no body)
 *   X-Botyard-Sign     HMAC-SHA256, in hex, over the lines
 *                        botyard-request-v1 / METHOD / path with its query / time / nonce / body hash
 *                      keyed with the hex SHA-256 of the device's key
 *
 * The door keeps exactly that SHA-256 of each key, so it can check a signature without knowing the key.
 *
 * A pairing code is never sent either. The phone proves it holds the code, and the door answers with
 * the new key sealed under the code, so someone listening on the network learns neither.
 */

export const HEADERS = {
  device: 'X-Botyard-Device',
  time: 'X-Botyard-Time',
  nonce: 'X-Botyard-Nonce',
  body: 'X-Botyard-Body',
  sign: 'X-Botyard-Sign',
};

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Text as the bytes it is sent as. */
export function utf8(text: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    let c = text.charCodeAt(i);
    if (c >= 0xd800 && c < 0xdc00 && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low < 0xe000) {
        c = 0x10000 + ((c - 0xd800) << 10) + (low - 0xdc00);
        i += 1;
      }
    }
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return Uint8Array.from(out);
}

export const toHex = (bytes: Uint8Array) => {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
  return out;
};

export function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length >> 1);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' + 'abcdefghijklmnopqrstuvwxyz' + '0123456789+/';
/** A file read as base64 (the only way the phone's file reader hands bytes over), as its bytes. */
export function fromBase64(text: string): Uint8Array {
  const clean = text.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let at = 0;
  for (let i = 0; i + 1 < clean.length; i += 4) {
    const a = B64.indexOf(clean[i]);
    const b = B64.indexOf(clean[i + 1]);
    const c = i + 2 < clean.length ? B64.indexOf(clean[i + 2]) : -1;
    const d = i + 3 < clean.length ? B64.indexOf(clean[i + 3]) : -1;
    out[at++] = (a << 2) | (b >> 4);
    if (c >= 0) out[at++] = ((b & 15) << 4) | (c >> 2);
    if (d >= 0) out[at++] = ((c & 3) << 6) | d;
  }
  return out.subarray(0, at);
}

const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

export function sha256(data: Uint8Array): Uint8Array {
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const padded = new Uint8Array(((data.length + 9 + 63) >> 6) << 6);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor((data.length * 8) / 0x100000000));
  view.setUint32(padded.length - 4, (data.length * 8) >>> 0);
  const w = new Uint32Array(64);
  for (let at = 0; at < padded.length; at += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(at + i * 4);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, hh] = [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7]];
    for (let i = 0; i < 64; i += 1) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i += 1) outView.setUint32(i * 4, h[i]);
  return out;
}

const bytesOf = (value: string | Uint8Array) => (typeof value === 'string' ? utf8(value) : value);

export const sha256Hex = (value: string | Uint8Array) => toHex(sha256(bytesOf(value)));

export function hmac(key: string | Uint8Array, message: string | Uint8Array): Uint8Array {
  let k = bytesOf(key);
  if (k.length > 64) k = sha256(k);
  const inner = new Uint8Array(64).fill(0x36);
  const outer = new Uint8Array(64).fill(0x5c);
  for (let i = 0; i < k.length; i += 1) {
    inner[i] ^= k[i];
    outer[i] ^= k[i];
  }
  const text = bytesOf(message);
  const first = new Uint8Array(64 + text.length);
  first.set(inner);
  first.set(text, 64);
  const second = new Uint8Array(96);
  second.set(outer);
  second.set(sha256(first), 64);
  return sha256(second);
}

export const hmacHex = (key: string | Uint8Array, message: string | Uint8Array) => toHex(hmac(key, message));

let counter = 0;
/** 32 hex characters that are not used twice. Unguessable where the system offers real randomness. */
export function newNonce(): string {
  const random = (globalThis as { crypto?: { getRandomValues?: (into: Uint8Array) => Uint8Array } }).crypto;
  if (random?.getRandomValues) return toHex(random.getRandomValues(new Uint8Array(16)));
  counter += 1;
  return sha256Hex(`${Date.now()}:${counter}:${Math.random()}:${Math.random()}`).slice(0, 32);
}

/**
 * The path as it goes on the wire. The few marks a phone's network library would rewrite on its own
 * are written out here first, so the path that is signed is the path the door receives.
 */
export const wirePath = (path: string) => path.replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** What is signed: one line each, so no part can run into the next. */
export const signedText = (r: { method: string; path: string; time: string | number; nonce: string; bodyHash: string }) =>
  ['botyard-request-v1', r.method.toUpperCase(), r.path, String(r.time), r.nonce, r.bodyHash].join('\n');

/** What the door keeps of a key, and so what both sides sign with. */
export const signingKey = (key: string) => sha256Hex(key);

/**
 * The headers of a signed request. `path` is the whole path as sent, `/v1/...` with its query; `body`
 * is the body as sent (text or bytes), or nothing. `bodyHash` may be given when the body was hashed elsewhere.
 */
export function signHeaders(r: { deviceId: string; key: string; method: string; path: string; body?: string | Uint8Array; bodyHash?: string; now?: number; nonce?: string }): Record<string, string> {
  const time = String(r.now ?? Date.now());
  const nonce = r.nonce ?? newNonce();
  const bodyHash = r.bodyHash ?? sha256Hex(r.body ?? '');
  return {
    [HEADERS.device]: r.deviceId,
    [HEADERS.time]: time,
    [HEADERS.nonce]: nonce,
    [HEADERS.body]: bodyHash,
    [HEADERS.sign]: hmacHex(signingKey(r.key), signedText({ method: r.method, path: r.path, time, nonce, bodyHash })),
  };
}

// ── pairing codes ──────────────────────────────────────────────────────────────────

/** The name a code is looked up by. It says nothing about the code itself. */
export const pairId = (code: string) => sha256Hex(`botyard-pair-id:${code}`).slice(0, 24);
/** What the door keeps of a code: enough to check a proof and seal the key, never the code. */
export const pairSecret = (code: string) => sha256Hex(`botyard-pair-secret:${code}`);
export const pairProof = (secret: string, id: string, nonce: string) => hmacHex(secret, `pair:${id}:${nonce}`);
export const pairCheck = (secret: string, nonce: string, device: string, sealed: string) => hmacHex(secret, `answer:${nonce}:${device}:${sealed}`);

/** The key (64 hex characters) sealed under the code for this one exchange, and opened again: the same step both ways. */
export function pairSeal(secret: string, nonce: string, hexKey: string): string {
  const pad = hmac(secret, `key:${nonce}`);
  const bytes = fromHex(hexKey);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] ^= pad[i % pad.length];
  return toHex(bytes);
}

/** What the app sends to `POST /v1/pair`: proof that it holds the code, not the code. */
export function pairRequest(code: string, nonce = newNonce()): { id: string; nonce: string; proof: string } {
  const id = pairId(code);
  return { id, nonce, proof: pairProof(pairSecret(code), id, nonce) };
}

/** The device id and key out of the door's answer, or null when the answer was not made with this code. */
export function pairOpen(code: string, nonce: string, answer: { device?: unknown; sealed?: unknown; check?: unknown } | null | undefined): { deviceId: string; key: string } | null {
  const device = typeof answer?.device === 'string' ? answer.device : '';
  const sealed = typeof answer?.sealed === 'string' ? answer.sealed : '';
  if (!device || !/^[0-9a-f]{64}$/.test(sealed)) return null;
  const secret = pairSecret(code);
  if (answer?.check !== pairCheck(secret, nonce, device, sealed)) return null;
  return { deviceId: device, key: pairSeal(secret, nonce, sealed) };
}
