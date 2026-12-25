import AsyncStorage from '@react-native-async-storage/async-storage';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BotNow, Connection, Digest, DigestCard, FeedItem, Flow, FlowWindow, getDigest, getFlow, getManager, getNow, getOwnPages, OwnPage, getTray, JobPile, Manager, markCards, ManagerProject, NeedsYou, StepState, TrayItem, WorkLine, WorkTab } from '../api';
import { BotBadge } from '../mascot/BotBadge';
import { Portrait, portraitOf } from '../mascot/look';
import { readable } from '../theme/color';
import { Crew, isDecision, leadOf, Nav, Route, waitingCount } from '../crew';
import { Theme, useLook } from '../theme/prefs';
import { ConnectionBadge } from '../ui/ConnectionBadge';
import { CrewTree } from '../ui/CrewTree';
import { DigestCards } from '../ui/Digest';
import { PcLoadCard } from '../ui/PcLoad';
import { Icon, isIcon } from '../ui/Icon';
import { DESCRIBE } from '../ui/describe';
import { Button, cardOf, Dot, GlassButton, Group, Hinted, Label, Shortcut, Sign, styles as kit, Txt, Words } from '../ui/kit';
import { Count, Tag } from '../ui/page';
import { nothingWaits } from '../cardActs';
import { clock } from '../ui/time';
import { NeedsYouCard } from './Studio';
import { checkForUpdate, UpdateOffer } from './Update';
import { TrayBar } from './Tray';
import { WORK_TABS } from '../workList';

const REFRESH_MS = 15_000;
/** The last answer, kept on the phone so the screen is full the moment the app opens. */
const STORE_KEY = 'manager:last';
const SHOWN_FEED = 8;
/** Waiting work shown before "Show all": what is being worked on is never cut. */
const SHOWN_WAITING = 3;
const SHOWN_PROJECTS = 6;
/** Open work with nothing done for this many hours is folded away as not moving. */
const STALL_HOURS = 3;
/** The tabs of the Work list that hold work still in hand: the ones Home counts. */
const OPEN_TABS: WorkTab[] = ['running', 'next', 'blocked', 'backlog'];

/** The top line, short: who is working and what needs a look, without the list of jobs ("7 bots are working: Fred on ...  and more."). */
export const headline = (state: string) => state.replace(/:[^.]*(?:\.\.\.|…)?[^.]*\./, '.').replace(/\s+/g, ' ').trim();

/** The jobs pile a problem line opens, when it names one. */
const troublePile = (text: string): JobPile | undefined => (/blocked/i.test(text) ? 'blocked' : /in progress/i.test(text) ? 'inhand' : undefined);

const STEP_NAMES = ['Build', 'Check', 'Final check', 'Merge', 'Push'];
const STEP_SHORT = ['Build', 'Check', 'Final', 'Merge', 'Push'];

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** Everything but the time it was made, so an answer that says nothing new redraws nothing. */
const sameAs = (a: Manager | null, b: Manager) => Boolean(a) && JSON.stringify({ ...a, at: 0 }) === JSON.stringify({ ...b, at: 0 });

function stepColor(state: StepState, t: Theme) {
  if (state === 'done') return t.goodPaint;
  // The step a run is on is the one picked out: the accent, as anything current is.
  if (state === 'now') return t.accent;
  if (state === 'failed') return t.badPaint;
  // Waiting is grey, a shade above not started.
  if (state === 'queued') return t.ink3;
  return t.edge;
}

/** The five steps a piece of work goes through, each a short bar with its name under it: done, now, waiting or failed. */
const Steps = memo(function Steps({ steps }: { steps: StepState[] }) {
  const { t } = useLook();
  const label = steps.map((s, i) => `${STEP_NAMES[i]}: ${s}`).join(', ');
  return (
    <View accessible accessibilityLabel={label} style={styles.steps}>
      {steps.map((state, index) => {
        const active = state === 'now' || state === 'failed' || state === 'queued';
        return (
          <View key={index} style={styles.stepBox}>
            <View style={[styles.step, { backgroundColor: stepColor(state, t), opacity: state === 'skipped' ? 0.4 : 1 }]} />
            <Txt size={11} weight={active ? 600 : 400} color={active ? t.ink : t.ink3} numberOfLines={1}>{STEP_SHORT[index]}</Txt>
          </View>
        );
      })}
    </View>
  );
});

/** What is happening on a line of work, in one word, and the colour of its chip: a run is going, it waits for a bot, it failed, or nobody has touched it. */
function lineState(line: WorkLine, stalled: boolean, t: Theme): { word: string; color: string } {
  if (line.steps.includes('failed')) return { word: 'Stopped', color: t.bad };
  if (stalled) return { word: 'Not moving', color: t.warn };
  if (line.steps.includes('now')) return { word: 'Working', color: t.good };
  if (line.steps.includes('queued')) return { word: line.late ? 'Waiting long' : 'Waiting', color: line.late ? t.warn : t.ink3 };
  return { word: 'Open', color: t.ink3 };
}

/** What a working bot is doing now and the files it changed, under its line or on a row of its own. */
function NowLine({ now }: { now: BotNow }) {
  const { t } = useLook();
  return (
    <>
      <Txt size={13} color={t.good} numberOfLines={2}>{now.doing}</Txt>
      {now.files.length ? <Txt size={12} color={t.ink3} numberOfLines={2}>{`Changed: ${now.files.join(', ')}`}</Txt> : null}
    </>
  );
}

/**
 * A line of work: the bot on it with its face and name, what is happening in a word, the job, and the five
 * steps by name. The bot's colour is a rule down the side. One nobody is on says so.
 */
const LineRow = memo(function LineRow({ line, who, stalled, now, onOpen }: { line: WorkLine; who: Portrait | null; stalled?: boolean; now?: BotNow; onOpen: (id: string) => void }) {
  const { t } = useLook();
  const state = lineState(line, Boolean(stalled), t);
  const colour = who?.colour ? readable(who.colour, [t.card], 3, t.ink) : t.lineStrong;
  const tone = state.word === 'Stopped' ? t.bad : line.late || stalled ? t.warn : t.ink2;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${line.bot || 'No bot'}, ${state.word}. ${line.ref} ${line.title}. ${line.note}`}
      onPress={() => onOpen(line.id)}
      style={({ pressed }) => [cardOf(t), styles.card, { borderLeftColor: colour }, pressed && kit.dim]}
    >
      <View style={styles.lineHead}>
        {who ? <BotBadge who={who} size={26} tag={false} state={state.word === 'Working' ? 'working' : undefined} /> : <View style={[styles.noBot, { borderColor: t.edge }]} />}
        <Txt size={13} weight={600} color={who ? t.ink : t.ink3} numberOfLines={1} style={styles.shrink}>{line.bot || 'No bot on it'}</Txt>
        <View style={kit.flex} />
        <Tag text={state.word} color={state.color} />
      </View>
      <Txt size={15} weight={600} numberOfLines={2}>{line.title}</Txt>
      <Txt size={12} color={t.ink3} numberOfLines={1}>{line.ref} · {line.project}</Txt>
      {line.note ? <Txt size={13} color={tone} numberOfLines={2}>{line.note}{line.fixes ? `, ${plural(line.fixes, 'fix', 'fixes')} so far` : ''}</Txt> : null}
      {now ? <NowLine now={now} /> : null}
      <Steps steps={line.steps} />
    </Pressable>
  );
});

function projectLine(project: ManagerProject) {
  const parts = [
    project.running && `${project.running} running`,
    project.queued && `${project.queued} waiting`,
    project.blocked && `${project.blocked} blocked`,
    project.doneToday && `${project.doneToday} done today`,
    project.unpushed && `${project.unpushed} not pushed`,
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : 'Quiet';
}

const FeedRow = memo(function FeedRow({ item, last, onOpen }: { item: FeedItem; last: boolean; onOpen: (id: string) => void }) {
  const { t } = useLook();
  const tone = item.kind === 'blocking' || item.kind === 'stopped' ? t.badPaint : item.kind === 'merged' || item.kind === 'check' || item.kind === 'done' ? t.goodPaint : t.greyPaint;
  return (
    <Pressable
      accessibilityRole={item.id ? 'button' : 'text'}
      disabled={!item.id}
      onPress={() => onOpen(item.id)}
      style={({ pressed }) => [styles.feed, !last && { borderBottomColor: t.line, borderBottomWidth: 1 }, pressed && { backgroundColor: t.control }]}
    >
      <View style={styles.feedDot}><Dot color={tone} /></View>
      <Txt size={12} color={t.ink3} style={styles.feedTime}>{clock(new Date(item.at).toISOString())}</Txt>
      <Txt size={13} color={t.ink2} style={kit.flex}>{item.text}</Txt>
    </Pressable>
  );
});

/** A heading over a part of the work in hand: what the lines under it share, a light for it, and how many. */
function GroupName({ name, n, paint }: { name: string; n: number; paint: string }) {
  const { t } = useLook();
  return (
    <View style={styles.groupName} accessibilityRole="header">
      <Dot color={paint} />
      <Txt size={13} weight={600} color={t.ink2}>{name}</Txt>
      <Count n={n} />
    </View>
  );
}

/** A row that opens what is folded under it. */
function Fold({ open, onPress, children }: { open: boolean; onPress: () => void; children: React.ReactNode }) {
  const { t } = useLook();
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={onPress} style={({ pressed }) => [cardOf(t), styles.fold, pressed && { backgroundColor: t.control }]}>
      {children}
      <Icon name={open ? 'up' : 'down'} size={16} color={t.ink3} />
    </Pressable>
  );
}

/** The manager's home: what is going on in the studio right now, on one screen. What needs you, then who is working, then the projects. */
export function HomeScreen({ connection, crew, nav, onTalk, leadName, leadUnread }: { connection: Connection; crew: Crew; nav: Nav; /** Opens the lead's chat. */ onTalk: () => void; leadName?: string; /** The lead said something not yet read. */ leadUnread?: boolean }) {
  const { p, t } = useLook();
  const insets = useSafeAreaInsets();
  const [view, setView] = useState<Manager | null>(null);
  const [tray, setTray] = useState<TrayItem[]>([]);
  const [digest, setDigest] = useState<Digest | null>(null);
  const [traySaid, setTraySaid] = useState('');
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [allFeed, setAllFeed] = useState(false);
  const [allWork, setAllWork] = useState(false);
  const [showStalled, setShowStalled] = useState(false);
  const [showCrew, setShowCrew] = useState(false);
  const shown = useRef<Manager | null>(null);
  const [flow, setFlow] = useState<Flow | null>(null);
  const [flowWindow, setFlowWindow] = useState<FlowWindow>('now');
  const windowRef = useRef<FlowWindow>('now');
  const [now, setNow] = useState<BotNow[]>([]);
  const scroller = useRef<ScrollView>(null);
  const needsAt = useRef(0);

  const show = useCallback((next: Manager) => {
    if (sameAs(shown.current, next)) return;
    shown.current = next;
    setView(next);
  }, []);

  const load = useCallback(async () => {
    try {
      const next = await getManager(connection);
      show(next);
      // The door keeps the last answer it had when the engine is down, and says so.
      setError(next.error || '');
      // The crew map rides on the same poll; a studio without one answers null and the plain crew shows.
      getFlow(connection, windowRef.current).then(setFlow);
      // The answers held in the tray, the same ones the PC map holds.
      getTray(connection).then((tray) => setTray(tray.items)).catch(() => undefined);
      // What each working bot is doing this minute; an older door has none and nothing is shown.
      getNow(connection).then(setNow);
      // The decision digest; an older door has none and nothing is shown.
      getDigest(connection).then(setDigest).catch(() => undefined);
      AsyncStorage.setItem(STORE_KEY, JSON.stringify(next)).catch(() => undefined);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [connection, show]);

  useEffect(() => {
    AsyncStorage.getItem(STORE_KEY).then((saved) => {
      if (saved && !shown.current) show(JSON.parse(saved));
    }).catch(() => undefined);
    load();
    // Nothing is asked while the app is in the background; it asks again the moment it is back.
    let timer: ReturnType<typeof setInterval> | null = setInterval(load, REFRESH_MS);
    const front = AppState.addEventListener('change', (state) => {
      if (timer) clearInterval(timer);
      timer = null;
      if (state !== 'active') return;
      load();
      timer = setInterval(load, REFRESH_MS);
    });
    return () => {
      if (timer) clearInterval(timer);
      front.remove();
    };
  }, [load, show]);

  const chooseWindow = useCallback((next: FlowWindow) => {
    windowRef.current = next;
    setFlowWindow(next);
    getFlow(connection, next).then(setFlow);
  }, [connection]);

  const refresh = async () => {
    setRefreshing(true);
    checkForUpdate();
    await load();
    setRefreshing(false);
  };
  const openJob = useCallback((id: string) => nav.push({ name: 'job', id }), [nav]);
  const openBot = useCallback((botId: string) => nav.push({ name: 'bot', botId }), [nav]);
  // A question the lead asked in its chat opens there. Any other bot's opens on its job page, where the
  // card is answered and a reply goes to that bot: the phone chats with the lead alone.
  const leadId = leadOf(crew.bots)?.id;
  // The owner's read and archive marks, shown at once and kept on the PC, where the map shows them too.
  const [marks, setMarks] = useState<Record<string, { read?: boolean; archived?: boolean }>>({});
  const [showArchived, setShowArchived] = useState(false);
  const mark = useCallback((items: NeedsYou[], change: { read?: boolean; archived?: boolean }) => {
    const keys = items.map((i) => i.key).filter((k): k is string => Boolean(k));
    if (!keys.length) return;
    const after = { ...change, ...(change.archived ? { read: true } : {}) };
    setMarks((m) => ({ ...m, ...Object.fromEntries(keys.map((k) => [k, { ...m[k], ...after }])) }));
    markCards(connection, keys, change).catch(() => {
      setMarks((m) => Object.fromEntries(Object.entries(m).filter(([k]) => !keys.includes(k))));
    });
  }, [connection]);

  // The owner's own pages that have a phone view, beside Engram. An older door, or none, is simply none.
  const [ownPages, setOwnPages] = useState<OwnPage[]>([]);
  useEffect(() => {
    let live = true;
    getOwnPages(connection).then((r) => { if (live) setOwnPages((r?.pages ?? []).filter((p) => p.phone && !p.status)); }).catch(() => { if (live) setOwnPages([]); });
    return () => { live = false; };
  }, [connection]);

  // A digest card opens where it is answered: the lead's chat, or the job it was asked on.
  const openDigest = useCallback((card: DigestCard) => {
    if (card.chat && card.botId === leadId) nav.push({ name: 'chat', botId: card.botId });
    else nav.push({ name: 'job', id: card.jobId });
  }, [nav, leadId]);

  const openNeed = useCallback((item: NeedsYou) => {
    if (!item.read) mark([item], { read: true });
    if (item.repository) nav.push({ name: 'repository', id: item.repository.projectId, folder: item.repository.folderId });
    else if (item.botId && item.botId === leadId) nav.push({ name: 'chat', botId: item.botId });
    else if (item.id) nav.push({ name: 'job', id: item.id });
  }, [nav, leadId]);

  if (!view) {
    return (
      <View style={[styles.waiting, { paddingTop: insets.top }]}>
        {error ? <Txt color={t.bad} style={styles.centerText} accessibilityLiveRegion="polite">{error}</Txt> : <ActivityIndicator color={t.accent} accessibilityLabel="Loading" />}
        {error ? <Button label="Try again" kind="quiet" onPress={load} /> : null}
      </View>
    );
  }

  const open = view.lines.filter((line) => line.open);
  // Work nobody has touched for hours is not work going on: it is shown apart, folded, so what moves is on top.
  const isStalled = (line: WorkLine) => ['build', 'check', 'fix', 'ruling'].includes(line.stage) && view.at - line.at >= STALL_HOURS * 3_600_000;
  const moving = open.filter((line) => !isStalled(line));
  const stalled = open.filter(isStalled);
  // Each bot's face by its name, the one its robot wears: a line carries the face and the colour of the bot on it.
  const faces = new Map(view.bots.map((b) => [b.name, portraitOf(b, p.bots[b.id])]));
  // A card is the bot's that asked it, when it names one: the same faces as a line's, so its colour is one source.
  const cardFace = (item: NeedsYou) => { const bot = item.botId ? crew.bots?.find((b) => b.id === item.botId) : undefined; return bot ? portraitOf(bot, p.bots[bot.id]) : null; };
  // A run is going on these; the rest of what moves waits for a bot. Working first, so the top of the list is what is happening.
  const isWorking = (line: WorkLine) => line.steps.includes('now') && !line.steps.includes('failed');
  const working = moving.filter(isWorking);
  const stoppedLines = moving.filter((line) => line.steps.includes('failed'));
  // Each working line gets its bot's run: the one on that very job, else the bot's only run.
  const nowOf = (line: WorkLine) => now.find((r) => r.name === line.bot && r.job === line.id) ?? (now.filter((r) => r.name === line.bot).length === 1 ? now.find((r) => r.name === line.bot) : undefined);
  const shownNow = new Set(working.map(nowOf).filter(Boolean));
  const otherNow = now.filter((r) => !shownNow.has(r));
  const waitingLines = moving.filter((line) => !isWorking(line) && !line.steps.includes('failed'));
  const feed = allFeed ? view.feed : view.feed.slice(0, SHOWN_FEED);
  const cards = view.needsYou.map((item) => ({ ...item, ...(item.key ? marks[item.key] : undefined) }));
  // New first, then read; archived ones fold away at the bottom.
  const shownCards = cards.filter((c) => !c.archived).sort((a, b) => Number(Boolean(a.read)) - Number(Boolean(b.read)));
  const archivedCards = cards.filter((c) => c.archived);
  const unread = shownCards.filter((c) => !c.read);
  // Needs you holds the decisions only; the rest is informational and sits under "Also going on".
  const decisions = shownCards.filter(isDecision);
  const others = shownCards.filter((c) => !isDecision(c));
  const waiting = waitingCount(cards);
  const calm = !decisions.length;
  const unreadDecisions = unread.filter(isDecision);
  // How much work stands where. A door with the Work list counts pieces of work, and each number is the number of
  // rows its tab shows there; an older door sends its piles of jobs, and each opens that pile as before.
  const tiles: { id: string; name: string; count: number; route: Route }[] = view.work
    ? WORK_TABS.filter(([id]) => OPEN_TABS.includes(id)).map(([id, name]) => ({ id, name, count: view.work![id as Exclude<WorkTab, 'all'>], route: { name: 'jobs', tab: id } }))
    : (view.piles ?? []).map((pile) => ({ id: pile.id, name: pile.name, count: pile.count, route: { name: 'jobs', pile: pile.id } }));

  return (
    <ScrollView
      ref={scroller}
      contentContainerStyle={{ paddingTop: insets.top + 12, paddingBottom: insets.bottom + 84, paddingHorizontal: 16 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={t.accent} colors={[t.accent]} progressBackgroundColor={t.card} />}
    >
      <View style={styles.head}>
        <View style={styles.headText}>
          <Sign size={24} accessibilityRole="header">{headline(view.state)}</Sign>
          <View style={styles.asOf}>
            <Txt size={12} color={t.ink3}>As of {clock(new Date(view.at).toISOString())}</Txt>
            <ConnectionBadge connection={connection} />
          </View>
        </View>
        <View style={styles.headButtons}>
          <GlassButton icon="chat" label={leadName ? `Talk to ${leadName}` : 'Talk to the crew'} dot={leadUnread} onPress={onTalk} />
          <GlassButton icon="plus" label="New job" kind="primary" hint={DESCRIBE.icon.newJob} onPress={() => nav.push({ name: 'new' })} />
        </View>
      </View>
      {error ? <Txt size={14} color={t.bad} accessibilityLiveRegion="polite">Showing the last update. {error}</Txt> : null}
      <UpdateOffer />

      {/* The owner's other views, one tap from the top: Engram (the notes), Status, and the owner's own pages on screens of their own. */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.views} style={styles.bleed}>
        <Shortcut icon="sparkle" label="Engram" hint={DESCRIBE.home.engram} onPress={() => nav.push({ name: 'engram' })} />
        <Shortcut icon="check" label="Status" onPress={() => nav.push({ name: 'status' })} />
        {ownPages.map((page) => <Shortcut key={page.name} icon={isIcon(page.icon) ? page.icon : 'book'} label={page.title} onPress={() => nav.push({ name: 'own', page: page.name, title: page.title })} />)}
      </ScrollView>

      {/* The decisions first: five at most, the ones only the owner may answer on top (ui/Digest.tsx). */}
      <DigestCards digest={digest} connection={connection} onOpen={openDigest} onChange={(next) => { setDigest(next); load(); }} />

      <View onLayout={(e) => { needsAt.current = e.nativeEvent.layout.y; }} style={styles.needsHead}>
        <Sign size={17} accessibilityRole="header" accessibilityLabel={`Needs you (${waiting})`}>Needs you</Sign>
        {waiting ? <Count n={waiting} yours /> : null}
        <View style={kit.flex} />
        {unreadDecisions.length > 1 ? (
          <Hinted hint={DESCRIBE.home.markAllRead}>
            <Pressable accessibilityRole="button" accessibilityHint={DESCRIBE.home.markAllRead} hitSlop={10} onPress={() => mark(unreadDecisions, { read: true })} style={({ pressed }) => pressed && kit.dim}>
              <Txt size={13} weight={600} color={t.accentText}>Mark all {unreadDecisions.length} read</Txt>
            </Pressable>
          </Hinted>
        ) : null}
      </View>
      {calm ? <Txt size={14} color={t.ink2}>{nothingWaits(cards)}</Txt> : null}
      {traySaid ? <Txt size={14} weight={600} color={t.good} accessibilityLiveRegion="polite">{traySaid}</Txt> : null}
      <View style={styles.stack}>
        <TrayBar connection={connection} items={tray} onChange={(next, words) => { setTray(next); if (words) { setTraySaid(words); load(); } }} />
        {decisions.map((item) => <NeedsYouCard key={item.key || `${item.kind}-${item.id}`} item={item} connection={connection} onDone={load} onOpen={openNeed} onMark={(i, change) => mark([i], change)} who={cardFace(item)} />)}
        {decisions.some((d) => d.kind === 'question') ? <Button label="Answer several, send once" kind="quiet" icon="check" hint={DESCRIBE.home.several} onPress={() => nav.push({ name: 'tray' })} /> : null}
      </View>

      {view.trouble.length ? <Label>{`Problems (${view.trouble.length})`}</Label> : null}
      {view.trouble.length ? (
        <Group>
          {view.trouble.map((item, index) => {
            const pile = troublePile(item.text);
            const row = (pressed: boolean) => (
              <View style={[styles.trouble, index < view.trouble.length - 1 && { borderBottomColor: t.line, borderBottomWidth: 1 }, pressed && { backgroundColor: t.control }]}>
                <Dot color={item.level === 'bad' ? t.badPaint : item.level === 'warn' ? t.warnPaint : t.greyPaint} />
                <Txt size={14} color={item.level === 'bad' ? t.bad : t.ink} style={kit.flex} numberOfLines={2}>{item.text}</Txt>
                {pile ? <Icon name="chevron" size={16} color={t.ink3} /> : null}
              </View>
            );
            return pile ? <Pressable key={item.text} accessibilityRole="button" onPress={() => nav.push({ name: 'jobs', pile })}>{({ pressed }) => row(pressed)}</Pressable> : <View key={item.text}>{row(false)}</View>;
          })}
        </Group>
      ) : null}

      {others.length ? <Label>Also going on</Label> : null}
      <View style={styles.stack}>
        {others.map((item) => <NeedsYouCard key={item.key || `${item.kind}-${item.id}`} item={item} connection={connection} onDone={load} onOpen={openNeed} onMark={(i, change) => mark([i], change)} who={cardFace(item)} />)}
      </View>

      {archivedCards.length ? (
        <Hinted hint={DESCRIBE.home.archived}>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: showArchived }} onPress={() => setShowArchived((v) => !v)} style={({ pressed }) => [styles.link, pressed && kit.dim]}>
            <Txt size={13} weight={600} color={t.ink2}>{showArchived ? 'Hide archived' : `Archived (${archivedCards.length})`}</Txt>
            <Icon name={showArchived ? 'up' : 'down'} size={14} color={t.ink3} />
          </Pressable>
        </Hinted>
      ) : null}
      {showArchived ? (
        <View style={styles.stack}>
          {archivedCards.map((item) => <NeedsYouCard key={item.key || `${item.kind}-${item.id}`} item={item} connection={connection} onDone={load} onOpen={openNeed} onMark={(i, change) => mark([i], change)} who={cardFace(item)} />)}
        </View>
      ) : null}

      <Label>Work in hand</Label>
      {/* How much work stands where, in one row that scrolls sideways: each number opens the list on its tab, and is the number of rows that tab shows. */}
      {tiles.length ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.piles} style={styles.bleed}>
          {tiles.map((tile) => {
            const bad = tile.id === 'blocked' && tile.count > 0;
            return (
              <Pressable key={tile.id} accessibilityRole="button" accessibilityLabel={`${tile.name}: ${tile.count}`} onPress={() => nav.push(tile.route)}
                style={({ pressed }) => [cardOf(t), styles.pile, pressed && { backgroundColor: t.control }]}>
                <Txt size={12} color={t.ink2} numberOfLines={1}>{tile.name}</Txt>
                <Sign size={24} color={bad ? t.bad : t.ink}>{tile.count}</Sign>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}
      {open.length === 0 ? <Txt size={14} color={t.ink2}>No open work.</Txt> : null}
      {working.length || otherNow.length ? <GroupName name="Working now" n={working.length + otherNow.length} paint={t.goodPaint} /> : null}
      <View style={styles.stack}>
        {working.map((line) => <LineRow key={line.id} line={line} who={faces.get(line.bot) ?? null} now={nowOf(line)} onOpen={openJob} />)}
        {otherNow.map((r) => (
          <Pressable key={r.run} accessibilityRole="button" onPress={() => r.job && openJob(r.job)} style={({ pressed }) => [cardOf(t), styles.card, { borderLeftColor: t.lineStrong }, pressed && kit.dim]}>
            <Txt size={13} weight={600} numberOfLines={1}>{r.name}</Txt>
            <NowLine now={r} />
          </Pressable>
        ))}
      </View>
      {stoppedLines.length ? <GroupName name="Stopped" n={stoppedLines.length} paint={t.badPaint} /> : null}
      <View style={styles.stack}>
        {stoppedLines.map((line) => <LineRow key={line.id} line={line} who={faces.get(line.bot) ?? null} onOpen={openJob} />)}
      </View>
      {waitingLines.length ? <GroupName name="Waiting for a bot" n={waitingLines.length} paint={t.greyPaint} /> : null}
      <View style={styles.stack}>
        {(allWork ? waitingLines : waitingLines.slice(0, SHOWN_WAITING)).map((line) => <LineRow key={line.id} line={line} who={faces.get(line.bot) ?? null} onOpen={openJob} />)}
      </View>
      {waitingLines.length > SHOWN_WAITING && !allWork ? (
        <Pressable accessibilityRole="button" onPress={() => setAllWork(true)} style={({ pressed }) => [styles.more, pressed && kit.dim]}>
          <Txt size={14} weight={600} color={t.accentText}>Show all {waitingLines.length} waiting</Txt>
          <Icon name="chevron" size={16} color={t.accentText} />
        </Pressable>
      ) : null}
      {stalled.length ? (
        <View style={styles.foldGap}>
          <Fold open={showStalled} onPress={() => setShowStalled((v) => !v)}>
            <Dot color={t.warnPaint} />
            <Txt size={14} weight={600} style={kit.flex}>{`${stalled.length} not moving: nothing done for ${STALL_HOURS} hours or more`}</Txt>
          </Fold>
        </View>
      ) : null}
      {showStalled ? <View style={[styles.stack, styles.foldGap]}>{stalled.map((line) => <LineRow key={line.id} line={line} who={faces.get(line.bot) ?? null} stalled onOpen={openJob} />)}</View> : null}
      {view.work
        ? <Words title="What the dots mean" from={{ Dots: DESCRIBE.home.dots }} words={open.length ? ['Dots'] : []} />
        : view.piles?.length ? <Words title="What the piles and dots mean" from={{ ...DESCRIBE.pile, Dots: DESCRIBE.home.dots }} words={[...view.piles.map((pile) => pile.name), ...(open.length ? ['Dots'] : [])]} /> : null}

      {/* The crew: the pace, and who works on what. The tree is long, so it waits to be opened. */}
      <PcLoadCard connection={connection} />
      <Label>Crew</Label>
      <Fold open={showCrew} onPress={() => setShowCrew((v) => !v)}>
        <Icon name="people" size={18} color={t.ink2} weight={1.8} />
        <Txt size={14} weight={600} style={kit.flex}>{showCrew ? 'Hide the crew map' : 'Show the crew map: who works on what'}</Txt>
      </Fold>
      {showCrew ? <View style={styles.foldGap}><CrewTree flow={flow} fallback={view} waiting={waiting} window={flowWindow} onWindow={chooseWindow} onOpenBot={openBot} onOwner={() => scroller.current?.scrollTo({ y: Math.max(0, needsAt.current - 8), animated: true })} /></View> : null}

      <Label>Projects</Label>
      <Group>
        {view.projects.slice(0, SHOWN_PROJECTS).map((project, index, list) => (
          <Pressable key={project.id} accessibilityRole="button" onPress={() => nav.push({ name: 'project', id: project.id })}
            style={({ pressed }) => [styles.project, index < list.length - 1 && { borderBottomColor: t.line, borderBottomWidth: 1 }, pressed && { backgroundColor: t.control }]}>
            <View style={styles.projectText}>
              <Sign size={17}>{project.name}</Sign>
              <Txt size={13} color={project.blocked ? t.bad : t.ink2}>{projectLine(project)}</Txt>
            </View>
            <Icon name="chevron" size={16} color={t.ink3} />
          </Pressable>
        ))}
      </Group>

      {view.projects.length > SHOWN_PROJECTS ? (
        <Pressable accessibilityRole="button" onPress={() => nav.push({ name: 'projects' })} style={({ pressed }) => [styles.more, pressed && kit.dim]}>
          <Txt size={14} weight={600} color={t.accentText}>All {view.projects.length} projects</Txt>
          <Icon name="chevron" size={16} color={t.accentText} />
        </Pressable>
      ) : null}

      <Label>Lately</Label>
      {feed.length === 0 ? <Txt size={14} color={t.ink2}>Nothing has happened today yet.</Txt> : null}
      {feed.length ? (
        <Group>
          {feed.map((item, index) => <FeedRow key={`${item.at}-${index}`} item={item} last={index === feed.length - 1} onOpen={openJob} />)}
        </Group>
      ) : null}
      {view.feed.length > SHOWN_FEED && !allFeed ? (
        <Pressable accessibilityRole="button" onPress={() => setAllFeed(true)} style={({ pressed }) => [styles.more, pressed && kit.dim]}>
          <Txt size={14} weight={600} color={t.accentText}>Show all {view.feed.length}</Txt>
          <Icon name="chevron" size={16} color={t.accentText} />
        </Pressable>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  headButtons: { flexDirection: 'row', gap: 8 },
  waiting: { alignItems: 'center', flex: 1, gap: 14, justifyContent: 'center', padding: 24 },
  centerText: { textAlign: 'center' },
  head: { alignItems: 'flex-start', flexDirection: 'row', gap: 12 },
  headText: { flex: 1, gap: 4, minWidth: 0 },
  asOf: { alignItems: 'center', columnGap: 12, flexDirection: 'row', flexWrap: 'wrap', rowGap: 2 },
  bleed: { flexGrow: 0, marginHorizontal: -16 },
  views: { gap: 8, paddingHorizontal: 16, paddingTop: 14 },
  needsHead: { alignItems: 'center', flexDirection: 'row', gap: 8, marginBottom: 8, marginLeft: 2, marginTop: 22, minHeight: 24 },
  stack: { gap: 8 },
  shrink: { flexShrink: 1 },
  trouble: { alignItems: 'center', flexDirection: 'row', gap: 10, minHeight: 44, paddingHorizontal: 14, paddingVertical: 11 },
  card: { borderLeftWidth: 3, gap: 3, paddingHorizontal: 14, paddingVertical: 12 },
  lineHead: { alignItems: 'center', flexDirection: 'row', gap: 8, marginBottom: 3 },
  steps: { flexDirection: 'row', gap: 4, marginTop: 9 },
  stepBox: { alignItems: 'center', flex: 1, gap: 3 },
  step: { alignSelf: 'stretch', borderRadius: 2, height: 4 },
  noBot: { borderRadius: 6, borderStyle: 'dashed', borderWidth: 1, height: 26, width: 26 },
  groupName: { alignItems: 'center', flexDirection: 'row', gap: 7, marginBottom: 8, marginLeft: 2, marginTop: 14 },
  project: { alignItems: 'center', flexDirection: 'row', gap: 10, minHeight: 56, paddingHorizontal: 14, paddingVertical: 11 },
  projectText: { flex: 1, gap: 2, minWidth: 0 },
  feed: { alignItems: 'flex-start', flexDirection: 'row', gap: 8, minHeight: 44, paddingHorizontal: 14, paddingVertical: 11 },
  feedDot: { marginTop: 6 },
  feedTime: { marginTop: 1, width: 40 },
  more: { alignItems: 'center', flexDirection: 'row', gap: 4, justifyContent: 'center', minHeight: 44 },
  link: { alignItems: 'center', alignSelf: 'flex-start', flexDirection: 'row', gap: 6, minHeight: 44, paddingHorizontal: 2 },
  fold: { alignItems: 'center', flexDirection: 'row', gap: 10, minHeight: 48, paddingHorizontal: 14, paddingVertical: 8 },
  foldGap: { marginTop: 8 },
  piles: { gap: 8, paddingBottom: 2, paddingHorizontal: 16 },
  pile: { gap: 2, minHeight: 60, minWidth: 92, justifyContent: 'center', paddingHorizontal: 12, paddingVertical: 8 },
});
