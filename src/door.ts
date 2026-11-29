/**
 * What every request to the phone's door carries, and how the door's refusals are read. No screen and
 * no phone library in here, so the door's own tests can run it against a real door.
 *
 * On HTTPS the app sends its key, as it always did. On a way that is not HTTPS (home Wi-Fi, the
 * tunnel) it signs the request instead (sign.ts) when the door says it reads signatures, so the key
 * does not cross the network. Every request also says which version of the app sent it.
 */
import { pairOpen, pairRequest, signHeaders, wirePath } from './sign.ts';

/** The app's version, as in app.json. A test keeps the two the same. */
export const APP_VERSION = '1.16.0';
export const APP_HEADER = 'X-Botyard-App';

/** What the app holds of a pairing: its key, its id at the door, and what the door said it can do. */
export type Held = { token: string; deviceId?: string; features?: string[] };
/** One way to the door, as connection.ts makes it. */
export type Way = { base: string; headers: Record<string, string> };

/** Whether the door said it has a feature. The app asks this, and never compares version numbers. */
export const has = (c: Pick<Held, 'features'>, feature: string) => Boolean(c.features?.includes(feature));

export const isSecure = (base: string) => /^https:\/\//i.test(base);

/** Whether a request this way is signed rather than sent with the key. */
export const signs = (way: Way, c: Held) => !isSecure(way.base) && Boolean(c.deviceId) && has(c, 'signed-requests');

/** The path of a call as it is sent and signed: `/jobs?q=it's` becomes `/v1/jobs?q=it%27s`. */
export const doorPath = (path: string) => `/v1${wirePath(path)}`;

/**
 * The headers of one request: the way's own (a gate secret), the app's version, and either the key
 * or a signature. `body` is the body exactly as sent; `bodyHash` replaces it when the bytes were hashed elsewhere.
 */
export function doorHeaders(way: Way, c: Held, r: { method: string; path: string; body?: string | Uint8Array; bodyHash?: string; now?: number; nonce?: string }): Record<string, string> {
  const base = { ...way.headers, [APP_HEADER]: APP_VERSION };
  if (signs(way, c)) return { ...base, ...signHeaders({ deviceId: c.deviceId as string, key: c.token, method: r.method, path: doorPath(r.path), body: r.body, bodyHash: r.bodyHash, now: r.now, nonce: r.nonce }) };
  return c.token ? { ...base, Authorization: `Bearer ${c.token}` } : base;
}

/** A refusal in the door's own words, with its status and its code when it has one. */
export type Refusal = Error & { canInit?: boolean; status?: number; code?: string };

const clock = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** The error for an answer that was not a yes. A code the app knows gets the app's own plain words. */
export function refusalOf(status: number, data: unknown, now = Date.now()): Refusal {
  const d = (data && typeof data === 'object' ? data : {}) as { error?: unknown; code?: unknown; canInit?: unknown; now?: unknown };
  const code = typeof d.code === 'string' ? d.code : '';
  let message = typeof d.error === 'string' && d.error ? d.error : `The studio answered ${status}`;
  if (code === 'clock') {
    const said = typeof d.now === 'number' && Number.isFinite(d.now) ? ` The PC says ${clock(d.now)} and the phone says ${clock(now)}.` : '';
    message = `The phone's clock and the PC's clock disagree.${said} Set the phone's date and time to automatic, then try again.`;
  }
  if (code === 'app-too-old') message = 'Update the Botyard app. This one is too old for the Botyard on your PC.';
  return Object.assign(new Error(message), { status }, code ? { code } : {}, d.canInit === true ? { canInit: true } : {});
}

// ── an app the door no longer answers ──────────────────────────────────────────────────

let old = false;
const listeners = new Set<() => void>();
/** Set once the door answers 426 `app-too-old`; the app then shows one "Update the app" screen. */
export const tooOld = {
  get: () => old,
  set(value: boolean) {
    if (old === value) return;
    old = value;
    listeners.forEach((tell) => tell());
  },
  subscribe(tell: () => void) {
    listeners.add(tell);
    return () => { listeners.delete(tell); };
  },
};

// ── handing a pairing code in ──────────────────────────────────────────────────────────

/** The body of `POST /v1/pair` and the nonce to open the answer with. The code itself is not in it. */
export const pairAsk = (code: string) => pairRequest(code);

/**
 * What the door's answer to a pairing holds, or an error when it was not made with this code (a
 * wrong door, or an answer changed on its way).
 */
export function pairAnswer(code: string, nonce: string, answer: unknown): Required<Held> {
  const a = (answer && typeof answer === 'object' ? answer : {}) as { device?: unknown; sealed?: unknown; check?: unknown; features?: unknown };
  const opened = pairOpen(code, nonce, a);
  if (!opened) throw new Error('The PC\'s answer to the pairing code could not be read. Make a new code on the PC and try again.');
  const features = Array.isArray(a.features) ? a.features.filter((f): f is string => typeof f === 'string') : [];
  return { token: opened.key, deviceId: opened.deviceId, features };
}
