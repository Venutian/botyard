/**
 * Whether a newer phone app is published, read from Botyard's latest GitHub release. No screen and no
 * phone library in here, so tools/update-test.mjs runs it as it is. The screen is screens/Update.tsx.
 *
 * A release carries the phone app as `Botyard-phone-<version>-android-arm64.apk` (.github/workflows/release.yml).
 * Its version is the app's own (app.json, APP_VERSION), not the release's tag, which is the desktop app's.
 */
export const LATEST = 'https://api.github.com/repos/Venutian/botyard/releases/latest'; // the repository's own releases. release-check: allow
const APK = /^Botyard-phone-(\d+\.\d+\.\d+)-android-arm64\.apk$/;

export type Apk = { version: string; name: string; url: string; size: number };
type Release = { draft?: boolean; prerelease?: boolean; assets?: { name?: unknown; browser_download_url?: unknown; size?: unknown }[] };

const parse = (version: string) => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:$|[-+])/.exec(String(version || '').trim());
  return m ? m.slice(1, 4).map(Number) : null;
};

/** Whether version `a` is newer than version `b`. Anything unreadable is never newer. */
export function newer(a: string, b: string): boolean {
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** The phone app a release carries, or null. */
export function phoneApk(release: unknown): Apk | null {
  const r = (release && typeof release === 'object' ? release : {}) as Release;
  if (r.draft || r.prerelease) return null;
  for (const a of r.assets || []) {
    const m = typeof a.name === 'string' ? APK.exec(a.name) : null;
    if (m && typeof a.browser_download_url === 'string' && /^https:\/\//.test(a.browser_download_url)) {
      return { version: m[1], name: a.name as string, url: a.browser_download_url, size: Number(a.size) || 0 };
    }
  }
  return null;
}

const PAGE = 'https://github.com/Venutian/botyard/releases'; // the repository's own releases. release-check: allow
const PAGE_APK = /\/releases\/download\/(v[\w.-]+)\/(Botyard-phone-(\d+\.\d+\.\d+)-android-arm64\.apk)/;

/**
 * The latest release's phone app read from the plain release pages, for when GitHub's API says no. Its limit is
 * 60 asks an hour for each address, and a phone network often shares one address among many phones. The pages have
 * no such limit: /latest leads to the newest release's own page, and its file list names the APK.
 */
export async function pageApk(get: typeof fetch = fetch): Promise<Apk | null> {
  const latest = await get(`${PAGE}/latest`, { redirect: 'follow' });
  const tag = /\/releases\/tag\/(v[\w.-]+)/.exec(String(latest.url || ''))?.[1];
  if (!tag) throw new Error('GitHub did not say which release is the latest');
  const res = await get(`${PAGE}/expanded_assets/${tag}`);
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const m = PAGE_APK.exec(await res.text());
  return m && m[1] === tag ? { version: m[3], name: m[2], url: `${PAGE}/download/${m[1]}/${m[2]}`, size: 0 } : null;
}

/** The latest release's phone app when it is newer than `current`, else null. The API first, the pages when it fails. */
export async function newerApk(current: string, get: typeof fetch = fetch): Promise<Apk | null> {
  let apk: Apk | null;
  try {
    const res = await get(LATEST, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': `Botyard-phone/${current}` } });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    apk = phoneApk(await res.json());
  } catch {
    apk = await pageApk(get);
  }
  return apk && newer(apk.version, current) ? apk : null;
}
