/**
 * Updating the phone app from Botyard's published releases (src/update.ts says whether one is newer).
 *
 * The app looks when it starts and again when it comes to the front after a few hours. A newer app shows as one
 * small offer on Home; a press downloads the APK and hands it to Android's package installer, which asks the
 * owner to confirm (and, the first time, to let Botyard install apps). The pairing is kept: it is the same app.
 * The too-old screen below uses the same press, for when the PC's Botyard no longer answers this app.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { AppState, Linking, Platform, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { APP_VERSION } from '../door';
import { BotBadge } from '../mascot/BotBadge';
import { portraitOf } from '../mascot/look';
import { useLook } from '../theme/prefs';
import { Button, Title, Txt } from '../ui/kit';
import { Apk, newerApk } from '../update';

const HOST = portraitOf({ name: 'Lead', role: 'lead' });
const APP_PAGE = 'https://github.com/Venutian/botyard/releases/latest';
// Looked again when the app comes to the front this long after the last look; Home's pull-down and the
// "Check for update" row on Style look at once.
const AGAIN_MS = 30 * 60 * 1000;
const ANDROID = Platform.OS === 'android';

// ── one look at the releases, shared by every screen that shows it ─────────────────────────

type State = { apk: Apk | null; busy: boolean; progress: number; problem: string; looking: boolean; looked: number; failed: string };
let state: State = { apk: null, busy: false, progress: 0, problem: '', looking: false, looked: 0, failed: '' };
let lookedAt = 0;
const listeners = new Set<() => void>();
const set = (change: Partial<State>) => {
  state = { ...state, ...change };
  listeners.forEach((tell) => tell());
};
const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => { listeners.delete(tell); };
};

function look(force = false) {
  if (!ANDROID || (!force && Date.now() - lookedAt < AGAIN_MS)) return;
  lookedAt = Date.now();
  set({ looking: true });
  newerApk(APP_VERSION).then(
    (apk) => set({ apk, looking: false, looked: Date.now(), failed: '' }),
    (err) => { lookedAt = 0; set({ looking: false, failed: err instanceof Error ? err.message : String(err) }); },
  );
}

/** Look at the releases now, whenever it was last done: Home's pull-down and the Style page's row. */
export const checkForUpdate = () => look(true);

/** Download the newer APK and open Android's installer on it. */
async function install() {
  const apk = state.apk;
  if (!apk || state.busy) return;
  set({ busy: true, progress: 0, problem: '' });
  try {
    const FileSystem = require('expo-file-system/legacy') as typeof import('expo-file-system/legacy');
    const IntentLauncher = require('expo-intent-launcher') as typeof import('expo-intent-launcher');
    const file = `${FileSystem.cacheDirectory}${apk.name}`;
    const have = await FileSystem.getInfoAsync(file);
    if (!have.exists || (apk.size && have.size !== apk.size)) {
      const download = FileSystem.createDownloadResumable(apk.url, file, {}, ({ totalBytesWritten, totalBytesExpectedToWrite }) => {
        set({ progress: totalBytesExpectedToWrite > 0 ? totalBytesWritten / totalBytesExpectedToWrite : 0 });
      });
      const done = await download.downloadAsync();
      if (!done || done.status !== 200) throw new Error('The download did not finish.');
    }
    await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
      data: await FileSystem.getContentUriAsync(file),
      type: 'application/vnd.android.package-archive',
      flags: 1, // FLAG_GRANT_READ_URI_PERMISSION: the installer may read the file
    });
    set({ busy: false });
  } catch (err) {
    set({ busy: false, problem: `${err instanceof Error ? err.message : String(err)} You can get it from the release page instead.` });
  }
}

/** The newest published phone app when it is newer than this one, looked for at start and every few hours. */
function useAppUpdate() {
  const now = useSyncExternalStore(subscribe, () => state, () => state);
  useEffect(() => {
    look();
    const front = AppState.addEventListener('change', (s) => s === 'active' && look());
    return () => front.remove();
  }, []);
  return now;
}

const label = (s: State) => (s.busy ? (s.progress ? `Downloading ${Math.round(s.progress * 100)}%` : 'Downloading…') : `Install version ${s.apk?.version}`);

/** One small offer on Home when a newer app is out; nothing otherwise. */
export function UpdateOffer() {
  const { t } = useLook();
  const s = useAppUpdate();
  const [later, setLater] = useState('');
  if (!s.apk || later === s.apk.version) return null;
  return (
    <View style={[styles.offer, { backgroundColor: t.card, borderRadius: t.r.button }]}>
      <Txt size={14} weight={600}>A newer Botyard app is out ({s.apk.version})</Txt>
      <Txt size={13} color={t.ink2}>Android asks you to confirm the install. Your pairing is kept.</Txt>
      {s.problem ? <Txt size={13} color={t.bad} accessibilityLiveRegion="polite">{s.problem}</Txt> : null}
      <View style={styles.row}>
        <Button label={label(s)} disabled={s.busy} onPress={install} />
        {s.problem ? <Button label="Release page" kind="quiet" onPress={() => { Linking.openURL(APP_PAGE).catch(() => undefined); }} /> : <Button label="Later" kind="quiet" onPress={() => setLater(s.apk?.version || '')} />}
      </View>
    </View>
  );
}

/** The app's version and a check-now, for the Style page: says what the last look found. */
export function useUpdateRow() {
  const s = useAppUpdate();
  const detail = !ANDROID ? `Version ${APP_VERSION}`
    : s.looking ? `Version ${APP_VERSION}. Looking for a newer one…`
    : s.apk ? `Version ${APP_VERSION}. Version ${s.apk.version} is out`
    : s.failed ? `Version ${APP_VERSION}. Could not look: ${s.failed}`
    : s.looked ? `Version ${APP_VERSION}, the newest`
    : `Version ${APP_VERSION}`;
  return { detail, apk: s.apk, busy: s.busy || s.looking, label: s.apk ? label(s) : 'Check for update', press: s.apk ? install : checkForUpdate, problem: s.problem };
}

/** Shown instead of everything else when the PC's Botyard no longer answers an app this old. */
export function UpdateScreen({ onAgain }: { onAgain: () => void }) {
  const { t } = useLook();
  const insets = useSafeAreaInsets();
  const s = useAppUpdate();
  useEffect(() => look(true), []);
  return (
    <View style={[styles.page, { paddingTop: insets.top + 48, paddingBottom: insets.bottom + 32 }]}>
      <View style={styles.hero}>
        <BotBadge who={HOST} size={132} state="waiting" />
      </View>
      <Title>Update the app</Title>
      <Txt color={t.ink2}>This app (version {APP_VERSION}) is too old for the Botyard on your PC. Install the newest app, then open it again. Your pairing is kept.</Txt>
      {s.problem ? <Txt size={14} color={t.bad} accessibilityLiveRegion="polite">{s.problem}</Txt> : null}
      {s.apk ? <Button label={label(s)} disabled={s.busy} onPress={install} /> : null}
      <Button label="Open the release page" kind={s.apk ? 'quiet' : 'primary'} onPress={() => { Linking.openURL(APP_PAGE).catch(() => undefined); }} />
      <Button label="Try again" kind="quiet" onPress={onAgain} />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, gap: 14, paddingHorizontal: 22 },
  hero: { alignItems: 'center', marginBottom: 12 },
  offer: { gap: 6, marginTop: 12, padding: 14 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 4 },
});
