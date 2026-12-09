/**
 * A run as its bot's own transcript, the way a session with the bot reads: what it said as prose, each tool it ran
 * as ONE short line that opens on a tap to what went in and what came back, its thinking folded to a first line,
 * and what went wrong standing out. A run still going is read again every few seconds. The words for a tool are
 * the PC page's (src/runFeed.ts).
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Pressable, StyleSheet, View } from 'react-native';
import { Connection, getRun, RunDetail, RunStep } from '../api';
import { feedKeys, feedSays, firstLine, heldBack, TOOL_STATE_WORDS, toolState, toolWords } from '../runFeed';
import { Theme, useLook } from '../theme/prefs';
import { MONO } from './form';
import { Icon } from './Icon';
import { cardOf, Dot, styles as kit, Txt } from './kit';
import { Markdown } from './Markdown';

/** How often a run that is still going is read again. */
const LIVE_MS = 3_000;
/** The most lines of a tool's input or result shown on a phone; the PC shows all of it. */
const IO_LINES = 60;

/**
 * Reads a run and keeps reading it while it is going, never while the app is in the background, and stops when
 * the screen is left. `onEnd` is called once when a run that was going has ended, so the screen can read what the
 * end changed. With no id it reads nothing.
 */
export function useRunFeed(connection: Connection, runId: string, startLive: boolean, onEnd?: () => void) {
  // What was read, with the id it was asked by: a read of the run shown before is never taken for this one.
  const [read, setRead] = useState<{ id: string; run: RunDetail } | null>(null);
  const [error, setError] = useState('');
  const ended = useRef(onEnd);
  ended.current = onEnd;
  const load = useCallback(async () => {
    if (!runId) return;
    try {
      const run = await getRun(connection, runId);
      setRead({ id: runId, run });
      setError('');
    } catch (err) {
      setError((err as Error).message);
    }
  }, [connection, runId]);
  useEffect(() => {
    load();
  }, [load]);
  const run = read && read.id === runId ? read.run : null;
  // An older door sends no feed and never says a run is live: then nothing is read again.
  const live = run ? Boolean(run.feed) && (run.live || run.status === 'running' || run.status === 'queued') : Boolean(runId) && startLive;
  const was = useRef(false);
  useEffect(() => {
    if (was.current && run && !live) ended.current?.();
    was.current = Boolean(run) && live;
  }, [run, live]);
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => { if (AppState.currentState === 'active') load(); }, LIVE_MS);
    return () => clearInterval(timer);
  }, [live, load]);
  return { run, error, live };
}

const dotOf = (state: string, t: Theme) => (state === 'running' ? t.goodPaint : state === 'failed' ? t.badPaint : state === 'unfinished' ? t.warnPaint : t.lineStrong);

/** Text as a computer wrote it: a command, a file, what a tool printed. Cut to a screenful; the PC has the rest. */
function Io({ label, text, bad }: { label: string; text: string; bad?: boolean }) {
  const { t } = useLook();
  const lines = text.split('\n');
  const cut = lines.length > IO_LINES;
  return (
    <View style={styles.io}>
      <Txt size={12} weight={600} color={t.ink3}>{label}</Txt>
      <View style={[styles.pre, { backgroundColor: t.control, borderRadius: t.r.button }]}>
        <Txt size={12} color={bad ? t.bad : t.ink} selectable style={[MONO, styles.mono]}>{cut ? lines.slice(0, IO_LINES).join('\n') : text}</Txt>
      </View>
      {cut ? <Txt size={12} color={t.ink3}>{`${lines.length - IO_LINES} more lines are on the PC.`}</Txt> : null}
    </View>
  );
}

const Step = memo(function Step({ item, live, open, onToggle }: { item: RunStep; live: boolean; open: boolean; onToggle: () => void }) {
  const { t } = useLook();
  const sub = item.depth ? styles.sub : null;
  if (item.kind === 'said') return <View style={[styles.said, sub]}><Markdown text={item.text} ink={t.ink} size={14} /></View>;
  if (item.kind === 'error') {
    return (
      <View accessibilityRole="alert" style={[styles.error, sub, { backgroundColor: t.badSoft, borderRadius: t.r.button }]}>
        <Txt size={13} weight={700} color={t.bad}>!</Txt>
        <Txt size={12} color={t.bad} selectable style={[MONO, styles.mono, kit.flex]}>{item.text}</Txt>
      </View>
    );
  }
  if (item.kind === 'note') {
    return (
      <View style={[styles.note, sub]}>
        <Txt size={13} color={t.ink3}>·</Txt>
        <Txt size={13} color={t.ink3} style={kit.flex}>{item.text}</Txt>
      </View>
    );
  }
  if (item.kind === 'thinking') {
    const first = firstLine(item.text);
    const more = item.text.trim() !== first;
    return (
      <View style={sub}>
        <Pressable accessibilityRole="button" accessibilityLabel={`Thinking: ${first}`} accessibilityState={{ expanded: open, disabled: !more }} disabled={!more} onPress={onToggle}
          style={({ pressed }) => [styles.line, { borderRadius: t.r.button }, pressed && { backgroundColor: t.control }]}>
          <Txt size={13} color={t.ink3}>✻</Txt>
          <Txt size={13} color={t.ink3} numberOfLines={1} style={kit.flex}>{first}</Txt>
        </Pressable>
        {open ? <Txt size={13} color={t.ink2} selectable style={styles.thought}>{item.text}</Txt> : null}
      </View>
    );
  }
  const state = toolState(item, live);
  const [words, rest] = toolWords(item, live);
  const can = Boolean(item.input || item.output);
  return (
    <View style={sub}>
      <Pressable accessibilityRole="button" accessibilityLabel={[`${words} ${rest}`.trim(), TOOL_STATE_WORDS[state]].filter(Boolean).join('. ')} accessibilityHint={can ? (open ? 'Hides what went in and what came back' : 'Shows what went in and what came back') : undefined}
        accessibilityState={{ expanded: can ? open : undefined, disabled: !can }} disabled={!can} onPress={onToggle}
        style={({ pressed }) => [styles.line, { borderRadius: t.r.button }, pressed && { backgroundColor: t.control }]}>
        <Dot color={dotOf(state, t)} size={7} />
        <Txt size={13} weight={600}>{words}</Txt>
        <Txt size={12} color={state === 'failed' ? t.bad : t.ink2} numberOfLines={1} style={[MONO, styles.rest]}>{rest}</Txt>
        {can ? <Icon name={open ? 'up' : 'down'} size={13} color={t.ink3} /> : null}
      </Pressable>
      {open && can ? (
        <View style={styles.opened}>
          {item.input ? <Io label="Input" text={item.input} /> : null}
          {item.output ? <Io label={state === 'failed' ? 'Error' : 'Result'} text={item.output} bad={state === 'failed'} /> : state === 'running' ? <Txt size={12} color={t.ink3}>Still running…</Txt> : null}
        </View>
      ) : null}
    </View>
  );
});

/**
 * The steps of a run, oldest first. `keep` shows only the last so many until the reader asks for the earlier
 * ones: a job's screen shows where a long run has got to, not its whole history. 0 shows them all.
 */
export function RunFeed({ feed, live, trimmed, keep = 0 }: { feed: RunStep[]; live: boolean; trimmed: boolean; keep?: number }) {
  const { t } = useLook();
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const keys = useMemo(() => feedKeys(feed), [feed]);
  const held = all ? 0 : heldBack(feed.length, keep);
  const toggle = useCallback((key: string) => setOpen((now) => {
    const next = new Set(now);
    if (!next.delete(key)) next.add(key);
    return next;
  }), []);
  return (
    <View style={[cardOf(t), styles.box]}>
      <View style={styles.state}>
        {live ? <Dot color={t.goodPaint} /> : null}
        <Txt size={13} color={t.ink2} style={kit.flex} accessibilityLiveRegion="polite">{feedSays(feed.length, live, trimmed)}</Txt>
      </View>
      {trimmed && live ? <Txt size={12} color={t.ink3}>Earlier steps are left out: this is the end of a long run.</Txt> : null}
      {held ? (
        <Pressable accessibilityRole="button" onPress={() => setAll(true)} style={({ pressed }) => [styles.earlier, pressed && kit.dim]}>
          <Txt size={13} weight={600} color={t.accentText}>{`Show the ${held} earlier step${held === 1 ? '' : 's'}`}</Txt>
        </Pressable>
      ) : null}
      {feed.length ? (
        <View style={[styles.steps, { borderLeftColor: t.line }]}>
          {feed.slice(held).map((item, n) => {
            const key = keys[held + n];
            return <Step key={key} item={item} live={live} open={open.has(key)} onToggle={() => toggle(key)} />;
          })}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: 6, paddingHorizontal: 12, paddingVertical: 10 },
  state: { alignItems: 'center', flexDirection: 'row', gap: 8, minHeight: 22 },
  earlier: { alignSelf: 'flex-start', justifyContent: 'center', minHeight: 36 },
  steps: { borderLeftWidth: 2, gap: 2, paddingLeft: 10 },
  sub: { marginLeft: 14 },
  said: { paddingVertical: 6 },
  line: { alignItems: 'center', flexDirection: 'row', gap: 8, marginLeft: -6, minHeight: 34, paddingHorizontal: 6 },
  rest: { flex: 1, minWidth: 0 },
  opened: { gap: 6, marginBottom: 6, marginLeft: 15 },
  io: { gap: 3 },
  pre: { paddingHorizontal: 10, paddingVertical: 8 },
  mono: { lineHeight: 18 },
  thought: { marginBottom: 6, marginLeft: 15 },
  error: { alignItems: 'flex-start', flexDirection: 'row', gap: 8, marginVertical: 3, paddingHorizontal: 10, paddingVertical: 8 },
  note: { alignItems: 'flex-start', flexDirection: 'row', gap: 8, paddingVertical: 3 },
});
