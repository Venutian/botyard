/**
 * Reading a pairing link, the text behind the code the PC shows: `botyard://connect?host=...`.
 * One reader for both ways a link arrives: opened from the camera, or pasted into the first screen.
 *
 *   host    the PC on the home network, `192.168.1.20:5288`
 *   code    a pairing code, good once: the app hands it in at the door for a key of its own
 *   token   (older links) the key itself, with `device`, that key's id
 *   edge    an HTTPS address that reaches the PC from anywhere, with `gate`, the secret that way asks for
 *   tailnet the PC on a tailnet (Tailscale or Headscale), `100.x.y.z:5288`, so pairing works over it too
 *
 * Anything else in a link is ignored, so a newer PC can add to it without breaking this app.
 */
import { isTailnet } from './connection.ts';

export type LinkEdge = { host: string; gate: string };
export type PairLink =
  | { kind: 'code'; host: string; code: string; edge?: LinkEdge; tailnet?: string }
  | { kind: 'key'; host: string; token: string; deviceId?: string; away?: string; tailnet?: string; edge?: LinkEdge };

const LINK = /botyard:\/\/connect\/?\?([^\s"'<>]+)/i;
const CODE = /^[0-9a-f]{64}$/;

/** Whether some text is, or holds, a pairing link: the first screen uses it to tell a link from an address. */
export const holdsLink = (text: string | null | undefined) => LINK.test(text || '');

export function parsePairLink(text: string | null | undefined): PairLink | null {
  const query = LINK.exec(text || '')?.[1];
  if (!query) return null;
  const params: Record<string, string> = {};
  for (const part of query.split('&')) {
    const at = part.indexOf('=');
    if (at <= 0) continue;
    try {
      params[decodeURIComponent(part.slice(0, at))] ??= decodeURIComponent(part.slice(at + 1));
    } catch {
      // A part that is not written as a link's part is left out.
    }
  }
  if (!params.host) return null;
  // The way in from away from home is taken only over HTTPS with a well-formed gate, as the PC's own hello is.
  const edge = /^https:\/\/[a-z0-9.-]+$/.test(params.edge || '') && /^[0-9a-f]{64}$/.test(params.gate || '') ? { host: params.edge, gate: params.gate } : undefined;
  const tailnet = isTailnet(params.tailnet) ? { tailnet: params.tailnet } : {};
  if (CODE.test(params.code || '')) return { kind: 'code', host: params.host, code: params.code, ...(edge ? { edge } : {}), ...tailnet };
  if (params.token) return { kind: 'key', host: params.host, token: params.token, deviceId: params.device || undefined, away: params.away || undefined, edge, ...tailnet };
  return null;
}

/**
 * What to say when connecting by hand did not work. An HTTPS address that answers 404 is the way in
 * from away from home turning away a request without its gate secret, which only the full link carries.
 */
export function connectProblem(host: string, err: { status?: number; message?: string } | null | undefined): string {
  const secure = /^\s*https:\/\//i.test(host);
  if (err?.status === 404 && secure) return 'This address needs the full pairing link. On the PC, make a pairing code for away from home, then paste the whole link here.';
  if (err?.status === 404) return 'That address answered, but it is not Botyard\'s phone door. Check the address and the port (5288 unless you changed it).';
  if (err?.status === 401) return 'The PC did not accept that token. Check it, or paste a new pairing link.';
  return err?.message || 'That did not work. Check the address and try again.';
}

/** What to say when some pasted text is not a pairing link. */
export const NOT_A_LINK = 'That is not a pairing link. Paste the whole text, starting with botyard://connect';
