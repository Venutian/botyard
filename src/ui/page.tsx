/** What every list screen shares: a back button, a title, pull to refresh, and one loader with its error. */
import { ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { alpha } from '../theme/color';
import { Theme, useLook } from '../theme/prefs';
import { Icon } from './Icon';
import { Button, GlassButton, Sign, styles as kit, Txt } from './kit';

/**
 * Loads once, again every `every` ms while the app is in front (0: only when asked), and keeps the
 * last answer when a later one fails, saying why.
 */
export function useLoad<T>(read: () => Promise<T>, deps: unknown[], every = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const live = useRef(read);
  live.current = read;
  const load = useCallback(async () => {
    try {
      setData(await live.current());
      setError('');
    } catch (err) {
      setError((err as Error).message);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    load();
    if (!every) return;
    let timer: ReturnType<typeof setInterval> | null = setInterval(load, every);
    const front = AppState.addEventListener('change', (state) => {
      if (timer) clearInterval(timer);
      timer = state === 'active' ? setInterval(load, every) : null;
      if (state === 'active') load();
    });
    return () => {
      if (timer) clearInterval(timer);
      front.remove();
    };
  }, [load, every]);
  return { data, error, load, setData };
}

export function Page({ title, note, onBack, onRefresh, error, loading, right, children, top }: {
  title: string; note?: string; onBack: () => void; onRefresh?: () => Promise<void>; error?: string; loading?: boolean; right?: ReactNode; children?: ReactNode;
  /** When this changes, the page scrolls back to its top (a new view in the same screen). */ top?: string;
}) {
  const { t } = useLook();
  const insets = useSafeAreaInsets();
  const scroller = useRef<ScrollView>(null);
  useEffect(() => { if (top !== undefined) scroller.current?.scrollTo({ y: 0, animated: false }); }, [top]);
  const [refreshing, setRefreshing] = useState(false);
  const refresh = onRefresh ? async () => {
    setRefreshing(true);
    await onRefresh();
    setRefreshing(false);
  } : undefined;
  return (
    <ScrollView
      ref={scroller}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={[styles.page, { paddingTop: insets.top + 8, paddingBottom: insets.bottom + 28 }]}
      refreshControl={refresh ? <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={t.accent} colors={[t.accent]} progressBackgroundColor={t.card} /> : undefined}
    >
      <PageHead title={title} note={note} onBack={onBack} right={right} />
      {error ? <Txt size={14} color={t.bad} accessibilityLiveRegion="polite">{loading ? '' : 'Showing the last update. '}{error}</Txt> : null}
      {loading && !error ? <ActivityIndicator color={t.accent} style={styles.spinner} accessibilityLabel="Loading" /> : null}
      {loading && error && onRefresh ? <Button label="Try again" kind="quiet" onPress={onRefresh} /> : null}
      {children}
    </ScrollView>
  );
}

/** The top of a screen: the way back, what the screen is and one line under it, and the screen's own action on the right. */
export function PageHead({ title, note, onBack, right, children }: { title: string; note?: string; onBack: () => void; right?: ReactNode; /** Under the title, in its column: who it is about, where it stands. */ children?: ReactNode }) {
  const { t } = useLook();
  return (
    <View style={styles.head}>
      <View style={styles.back}><GlassButton icon="back" label="Back" kind="ghost" size={40} onPress={onBack} /></View>
      <View style={styles.headText}>
        <Sign accessibilityRole="header" size={26}>{title}</Sign>
        {note ? <Txt size={13} color={t.ink2}>{note}</Txt> : null}
        {children}
      </View>
      {right ? <View style={styles.headRight}>{right}</View> : null}
    </View>
  );
}

/** A tappable line in a list: a title, one line under it, and something on the right. */
export function Line({ title, detail, note, alert, right, tone, onPress, last, dot, extra, noteLines = 2, edge, face }: {
  title: string; detail?: string; note?: string; alert?: string; right?: ReactNode; tone?: string; onPress?: () => void; last?: boolean;
  /** A small coloured dot before the title: unread. */ dot?: string;
  /** Under the text, inside the row: small buttons. */ extra?: ReactNode;
  /** How many lines of the note show. */ noteLines?: number;
  /** The bot this row belongs to: its colour as a rule down the left side. */ edge?: string;
  /** The bot's face beside the title. */ face?: ReactNode;
}) {
  const { t } = useLook();
  const name = <Txt size={15} weight={600} numberOfLines={2} style={face ? kit.flex : undefined}>{dot ? <Txt size={15} color={dot}>{'● '}</Txt> : null}{title}</Txt>;
  const body = (pressed: boolean) => (
    <View style={[styles.line, !last && { borderBottomColor: t.line, borderBottomWidth: 1 }, edge ? styles.ruled : null, pressed && { backgroundColor: t.control }]}>
      {edge ? <View style={[styles.rule, { backgroundColor: edge }]} /> : null}
      <View style={styles.lineText}>
        {face ? <View style={styles.withFace}>{face}{name}</View> : name}
        {detail ? <Txt size={13} color={tone ?? t.ink2} numberOfLines={3}>{detail}</Txt> : null}
        {note ? <Txt size={12} color={t.ink3} numberOfLines={noteLines}>{note}</Txt> : null}
        {alert ? <Txt size={12} weight={600} color={t.bad} numberOfLines={2}>{alert}</Txt> : null}
        {extra}
      </View>
      {right}
      {onPress ? <Icon name="chevron" size={16} color={t.ink3} /> : null}
    </View>
  );
  const spoken = [dot ? 'New' : '', title, detail, note, alert].filter(Boolean).join('. ');
  return onPress ? <Pressable accessibilityRole="button" accessibilityLabel={spoken} onPress={onPress}>{({ pressed }) => body(pressed)}</Pressable> : body(false);
}

/** The ground, the ink and the dot of a state's chip, from the colour a screen names the state by. */
function chipOf(t: Theme, color: string): { ground: string; ink: string; dot: string | null; strong?: boolean } {
  if (color === t.go) return { ground: t.go, ink: t.goInk, dot: null, strong: true };
  if (color === t.good) return { ground: t.goodSoft, ink: t.good, dot: t.goodPaint };
  if (color === t.bad) return { ground: t.badSoft, ink: t.bad, dot: t.badPaint };
  if (color === t.warn) return { ground: t.warnSoft, ink: t.warn, dot: t.warnPaint };
  if (color === t.info || color === t.accentText || color === t.accent) return { ground: t.infoSoft, ink: t.info, dot: t.infoPaint };
  return { ground: t.control, ink: t.ink2, dot: t.greyPaint };
}

/**
 * A state in a word: a pill on a soft ground with a dot. The colour says the kind (`t.good` working or done,
 * `t.info` being checked, `t.warn` waits, `t.bad` stopped, `t.go` waits for the owner, anything else grey);
 * the word says the state.
 */
export function Tag({ text, color }: { text: string; color: string }) {
  const { t } = useLook();
  const chip = chipOf(t, color);
  return (
    <View style={[styles.tag, { backgroundColor: chip.ground }]}>
      {chip.dot ? <View style={[styles.tagDot, { backgroundColor: chip.dot }]} /> : null}
      <Txt size={12} weight={chip.strong ? 700 : 600} color={chip.ink} numberOfLines={1}>{text}</Txt>
    </View>
  );
}

/** How many, beside a name. `yours` is the owner's yellow: that many wait for you. */
export function Count({ n, yours }: { n: number | string; yours?: boolean }) {
  const { t } = useLook();
  return (
    <View style={[styles.count, { backgroundColor: yours ? t.go : t.control }]}>
      <Txt size={11} weight={700} color={yours ? t.goInk : t.ink2}>{n}</Txt>
    </View>
  );
}

/** One thing the screen must say before anything else, on the soft ground of its state. */
export function Banner({ tone = 'plain', children }: { tone?: 'plain' | 'yours' | 'good' | 'warn' | 'bad'; children: ReactNode }) {
  const { t } = useLook();
  const ground = tone === 'yours' ? t.yours : tone === 'good' ? t.goodSoft : tone === 'warn' ? t.warnSoft : tone === 'bad' ? t.badSoft : t.card;
  const edge = tone === 'yours' ? t.yoursLine : tone === 'good' ? alpha(t.good, 0.4) : tone === 'warn' ? alpha(t.warn, 0.4) : tone === 'bad' ? alpha(t.bad, 0.4) : t.line;
  return <View style={[styles.banner, { backgroundColor: ground, borderColor: edge, borderRadius: t.r.card }]}>{children}</View>;
}

/** Nothing here: one plain line that says so, and what to do if there is something to do. `bad`: it could not be read. */
export function None({ children, bad }: { children: ReactNode; bad?: boolean }) {
  const { t } = useLook();
  return (
    <View style={[styles.none, { borderColor: bad ? alpha(t.bad, 0.4) : t.lineStrong, borderRadius: t.r.card, borderStyle: bad ? 'solid' : 'dashed', backgroundColor: bad ? t.badSoft : 'transparent' }]}>
      <Txt size={13} color={bad ? t.bad : t.ink2}>{children}</Txt>
    </View>
  );
}

/** "Show more" under a list that pages. */
export function More({ label = 'Show more', onPress, busy }: { label?: string; onPress: () => void; busy?: boolean }) {
  const { t } = useLook();
  return (
    <Pressable accessibilityRole="button" disabled={busy} onPress={onPress} style={({ pressed }) => [styles.more, pressed && kit.dim]}>
      {busy ? <ActivityIndicator color={t.accent} /> : <Txt size={14} weight={600} color={t.accentText}>{label}</Txt>}
    </Pressable>
  );
}

export const tokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1_000 ? `${Math.round(n / 1_000)}K` : String(n));
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** How long ago a time in ms was: "just now", "10 min ago", "2 h ago", "3 d ago". */
export function ago(ms: number | string | null | undefined, now = Date.now()) {
  const at = typeof ms === 'string' ? Date.parse(ms) : ms;
  if (!at) return '';
  const minutes = Math.round((now - at) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

/** A time in ms ahead, as a weekday and a 24 h clock. */
export const dayClock = (ms: number | null | undefined) => (ms ? new Date(ms).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : '');

export const seconds = (s: number | null) => (s == null ? '' : s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);

const styles = StyleSheet.create({
  page: { gap: 10, paddingHorizontal: 16 },
  head: { alignItems: 'flex-start', flexDirection: 'row', gap: 4, marginBottom: 6 },
  back: { marginLeft: -10 },
  headText: { flex: 1, gap: 3, minWidth: 0, paddingTop: 4 },
  headRight: { alignItems: 'center', flexDirection: 'row', gap: 8 },
  spinner: { marginTop: 24 },
  line: { alignItems: 'center', flexDirection: 'row', gap: 10, minHeight: 52, paddingHorizontal: 14, paddingVertical: 11 },
  lineText: { flex: 1, gap: 1, minWidth: 0 },
  ruled: { paddingLeft: 17 },
  rule: { borderRadius: 2, bottom: 11, left: 6, position: 'absolute', top: 11, width: 3 },
  withFace: { alignItems: 'center', flexDirection: 'row', gap: 8, minWidth: 0 },
  tag: { alignItems: 'center', borderRadius: 999, flexDirection: 'row', gap: 6, minHeight: 22, paddingHorizontal: 9 },
  tagDot: { borderRadius: 3, height: 6, width: 6 },
  count: { alignItems: 'center', borderRadius: 10, height: 20, justifyContent: 'center', minWidth: 20, paddingHorizontal: 6 },
  banner: { borderWidth: 1, gap: 8, paddingHorizontal: 14, paddingVertical: 12 },
  none: { borderWidth: 1, paddingHorizontal: 14, paddingVertical: 14 },
  more: { alignItems: 'center', justifyContent: 'center', minHeight: 44 },
});
