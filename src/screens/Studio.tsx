import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Connection, DayReport, decide, getManager, getOwnPages, getSummary, Guard, NeedsYou, OwnPage, Plans, setGuard, Summary, WorkTotals } from '../api';
import { isDecision, Nav, Route } from '../crew';
import { useLook } from '../theme/prefs';
import { ask, tell } from '../ui/ask';
import { ConnectionBadge } from '../ui/ConnectionBadge';
import { Icon } from '../ui/Icon';
import { DESCRIBE } from '../ui/describe';
import { Button, cardOf, Chips, Field, GlassButton, Group, Hinted, Label, Row, Shortcut, Sign, styles as kit, Title, Toggle, Txt, useTap } from '../ui/kit';
import { IconName, isIcon } from '../ui/Icon';
import { Line, Tag } from '../ui/page';
import { BotBadge } from '../mascot/BotBadge';
import { Portrait } from '../mascot/look';

const REFRESH_MS = 20_000;
const LIMITS = [1, 2, 5, 10, 20, 50].map((m) => ({ id: String(m * 1_000_000), name: `${m}M` }));
const shares = (list: number[]) => list.map((p) => ({ id: String(p / 100), name: `${p}%` }));
const CREW_STOPS = shares([70, 80, 85, 90, 95]);
const LEAD_STOPS = shares([90, 95, 97, 100]);
const percent = (share: number) => `${Math.round(share * 100)}%`;

const shortCount = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1_000 ? `${Math.round(n / 1_000)}K` : String(n));

/** What the bots used. Tokens, because subscription runs bill nothing and a dollar figure would always read zero. */
/** The subscriptions' own weekly shares, as Claude and Codex report them; the engine's token totals count resumed sessions twice. */
function UsageCard({ plans, guard, connection, onChange }: { plans?: Plans; guard?: Guard; connection: Connection; onChange: () => void }) {
  const { t } = useLook();
  const [limits, setLimits] = useState({ enabled: Boolean(guard?.enabled), limit: guard?.limit || 5_000_000, weekCeiling: guard?.weekCeiling ?? 0.9, leadCeiling: guard?.leadCeiling ?? 0.97 });
  const change = async (next: typeof limits) => {
    setLimits(next);
    try {
      // The PC may correct a number (the lead never stops before the crew): show what it kept.
      const kept = await setGuard(connection, next);
      setLimits({ enabled: kept.enabled, limit: kept.limit || next.limit, weekCeiling: kept.weekCeiling ?? next.weekCeiling, leadCeiling: kept.leadCeiling ?? next.leadCeiling });
      onChange();
    } catch (err) {
      tell('That did not work', (err as Error).message);
    }
  };
  const rows = [
    plans?.claude && { id: 'claude', name: 'Claude', share: plans.claude.week, note: `this week, resets ${when(plans.claude.resets)}` },
    plans?.codex && { id: 'codex', name: 'Codex', share: plans.codex.week, note: `this week, resets ${when(plans.codex.resets)}` },
    plans?.codex?.fiveHours != null && { id: 'codex5', name: 'Codex 5 h', share: plans.codex.fiveHours, note: `resets ${when(plans.codex.fiveHoursResets)}` },
  ].filter(Boolean) as { id: string; name: string; share: number; note: string }[];
  return (
    <Group>
      <View style={[styles.usage, { borderBottomColor: t.line }]}>
        {rows.map((row) => (
          <View key={row.id} style={styles.usageItem}>
            <View style={styles.usageRow}>
              <Txt size={14} weight={600} style={kit.flex}>{row.name}</Txt>
              <Txt size={14} weight={600} color={row.share >= 0.9 ? t.bad : row.share >= 0.8 ? t.warn : t.ink}>{Math.round(row.share * 100)}%</Txt>
            </View>
            <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.meter, { backgroundColor: t.control }]}>
              <View style={[styles.meterFill, { backgroundColor: row.share >= 0.9 ? t.badPaint : row.share >= 0.8 ? t.warnPaint : t.goodPaint, width: `${Math.min(100, row.share * 100)}%` }]} />
            </View>
            <Txt size={12} color={t.ink3}>{row.note}</Txt>
          </View>
        ))}
        {plans?.backup ? <Txt size={13} color={t.ink2}>Codex is out: the Codex bots think in Antigravity until about {when(plans.backup.until)}.</Txt> : null}
        <Txt size={12} color={t.ink3}>
          {rows.length ? `The share each subscription reports. The Claude bots stop at ${percent(limits.weekCeiling)} of the week, so the rest is yours. ` : 'Usage is not readable right now. '}
          {guard ? `Claude bots this week: ${shortCount(guard.used)} tokens.` : ''}
        </Txt>
      </View>
      <Row title="The crew stops at" detail={`${percent(limits.weekCeiling)} of Claude's week, until it resets`}>
        <Chips value={String(limits.weekCeiling)} options={CREW_STOPS} onChange={(share) => change({ ...limits, weekCeiling: Number(share) })} />
      </Row>
      <Row title="The lead stops at" detail={`${percent(limits.leadCeiling)}, so rulings go on after the crew pauses`}>
        <Chips value={String(limits.leadCeiling)} options={LEAD_STOPS} onChange={(share) => change({ ...limits, leadCeiling: Number(share) })} />
      </Row>
      <Row title="Token guard" detail={limits.enabled ? `Pauses the Claude bots at ${shortCount(limits.limit)} in 7 days` : 'Off'} last right={<Toggle label="Token guard" value={limits.enabled} onChange={(enabled) => change({ ...limits, enabled })} />}>
        {limits.enabled ? <Chips value={String(limits.limit)} options={LIMITS} onChange={(limit) => change({ ...limits, limit: Number(limit) })} /> : null}
      </Row>
    </Group>
  );
}

/** A reset time in epoch seconds, as a weekday and time. */
function when(stamp: number | null | undefined) {
  if (!stamp) return 'soon';
  return new Date(stamp * 1000).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
}

function ReportCard({ report, onOpen }: { report: DayReport; onOpen: (id: string) => void }) {
  const { t } = useLook();
  const shown = report.finished.slice(0, 4);
  return (
    <Group>
      <View style={[styles.report, shown.length ? { borderBottomColor: t.line, borderBottomWidth: 1 } : null]}>
        <Txt size={15} weight={600}>{report.finishedCount ? `${report.finishedCount} job${report.finishedCount === 1 ? '' : 's'} finished` : 'Nothing finished yet'}</Txt>
      </View>
      {shown.map((job, index) => <Line key={job.id} title={job.title} last={index === shown.length - 1} onPress={() => onOpen(job.id)} />)}
    </Group>
  );
}

/** A small text button for sorting a card: archive, restore. */
export function SortButton({ label, onPress }: { label: string; onPress: () => void }) {
  const { t } = useLook();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} hitSlop={8} onPress={onPress} style={({ pressed }) => [styles.sortButton, { borderRadius: t.r.button }, pressed && { backgroundColor: t.control }]}>
      <Txt size={13} weight={600} color={t.ink2}>{label}</Txt>
    </Pressable>
  );
}

/**
 * One thing on the owner's desk. A card that waits for the owner's own answer wears the owner's yellow (its edge and
 * its word); news that asks for nothing is a plain card with its state in a chip. A card not yet read has a dot.
 */
export function NeedsYouCard({ item, connection, onDone, onOpen, onMark, who }: { item: NeedsYou; connection: Connection; onDone: () => void; onOpen: (item: NeedsYou) => void; onMark?: (item: NeedsYou, change: { read?: boolean; archived?: boolean }) => void; /** The bot the card is about, when it names one: its face and name over the words. */ who?: Portrait | null }) {
  const { p, t } = useLook();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const act = (decision: 'approve' | 'reject') => {
    ask(decision === 'approve' ? 'Approve this?' : 'Reject this?', item.title, decision === 'approve' ? 'Approve' : 'Reject', async () => {
      setBusy(true);
      try {
        await decide(connection, item.id, decision, note.trim() || undefined);
        onDone();
      } catch (err) {
        tell('That did not work', (err as Error).message);
      } finally {
        setBusy(false);
      }
    });
  };
  const tag = { approval: 'Approval', question: 'Question for you', blocked: 'Blocked', review: item.left ? 'Look at this' : 'Ready to review', failed: 'Failed', other: 'For you' }[item.kind];
  const waits = isDecision(item) && !item.archived;
  const tone = item.kind === 'failed' || item.kind === 'blocked' ? t.bad : item.kind === 'review' ? t.info : isDecision(item) ? t.go : t.ink2;
  const opens = item.kind !== 'approval' && Boolean(item.id || item.repository);
  return (
    <View style={[cardOf(t), styles.card, waits && { borderColor: t.yoursLine, borderLeftColor: t.go, borderLeftWidth: 3 }, item.read && { boxShadow: undefined }]}>
      <Pressable
        accessibilityRole={opens ? 'button' : undefined}
        accessibilityLabel={opens ? [item.read ? '' : 'New', tag, item.title, item.detail].filter(Boolean).join('. ') : undefined}
        disabled={!opens}
        onPress={() => onOpen(item)}
        style={({ pressed }) => [styles.cardBody, pressed && kit.dim]}
      >
        <View style={styles.cardHead}>
          {item.read ? null : <View accessibilityLabel="New" style={[styles.newDot, { backgroundColor: t.accent }]} />}
          {who ? <BotBadge who={who} size={22} tag={false} /> : null}
          <Txt size={12} weight={600} color={t.ink2} numberOfLines={1} style={kit.flex}>{who?.name ?? ''}</Txt>
          <Tag text={tag} color={tone} />
        </View>
        {p.explain && tag && (DESCRIBE.status as Record<string, string>)[tag] ? <Txt size={13} color={t.ink2}>{(DESCRIBE.status as Record<string, string>)[tag]}</Txt> : null}
        <View style={styles.cardTitle}>
          <Sign size={17} color={item.read ? t.ink2 : t.ink} style={kit.flex}>{item.title}</Sign>
          {opens ? <Icon name="chevron" size={16} color={t.ink3} /> : null}
        </View>
        {item.detail ? <Txt size={14} color={t.ink2}>{item.detail}</Txt> : null}
      </Pressable>
      {item.kind === 'approval' ? <Field value={note} onChangeText={setNote} placeholder="Add a note (optional)" accessibilityLabel="A note with your answer, optional" maxLength={2000} /> : null}
      {item.kind === 'approval' ? (
        <View style={styles.actions}>
          <View style={kit.flex}><Button label="Approve" hint={DESCRIBE.act.Approve} onPress={() => act('approve')} busy={busy} /></View>
          <View style={kit.flex}><Button label="Reject" kind="danger" hint={DESCRIBE.act.Reject} onPress={() => act('reject')} busy={busy} /></View>
        </View>
      ) : null}
      {onMark && item.key ? (
        <View style={styles.sort}>
          {item.archived ? (
            <Hinted hint={DESCRIBE.act.Restore}><SortButton label="Restore" onPress={() => onMark(item, { archived: false })} /></Hinted>
          ) : (
            <Hinted hint={DESCRIBE.act.Archive}><SortButton label="Archive" onPress={() => onMark(item, { archived: true })} /></Hinted>
          )}
        </View>
      ) : null}
    </View>
  );
}

/**
 * Every section of the studio the PC page has. The four used most are rows that say how things stand;
 * the rest are short ways in, two to a row. `detail` is what a screen reader says.
 */
type Section = { title: string; short: string; detail: string; icon: IconName; route: Route };
const MAIN: Section[] = [
  { title: 'Jobs', short: 'Running, up next, blocked, done', detail: 'Every piece of work as one list: running now, up next, blocked, backlog, done or cancelled, by project or bot, or searched', icon: 'jobs', route: { name: 'jobs' } },
  { title: 'Projects', short: 'Ranking and goals', detail: 'Your ranking, the shelf, each project in full; add one', icon: 'folder', route: { name: 'projects' } },
  { title: 'Bots', short: 'Who works on what', detail: 'Who is working, resting or stuck and why; add a bot or change one', icon: 'bot', route: { name: 'bots' } },
  { title: 'Runs', short: 'Every run, and why one failed', detail: 'Every run and why one failed; who did what', icon: 'activity', route: { name: 'runs' } },
];
const MORE: Section[] = [
  { title: 'Yard', short: '', detail: 'Every project, and the crew where its work is', icon: 'home', route: { name: 'home:yard' } },
  { title: 'Crew map', short: '', detail: 'Who does what and who tells whom', icon: 'people', route: { name: 'home:map' } },
  { title: 'Engram', short: '', detail: 'Your notes, decisions and preferences', icon: 'sparkle', route: { name: 'home:brain' } },
  { title: 'Settings', short: '', detail: 'Where the studio and this phone are set up: sign-ins, models, devices, pushes', icon: 'sliders', route: { name: 'settings' } },
  { title: 'Status', short: '', detail: 'What the crew is doing, where every project stands, and whether everything works', icon: 'check', route: { name: 'status' } },
  { title: 'Models', short: '', detail: 'Who runs on what, free models, and the week by bot', icon: 'chip', route: { name: 'models' } },
  { title: 'Tracks', short: '', detail: 'How each request moves step by step, what waits for you, and what it cost', icon: 'route', route: { name: 'tracks' } },
  { title: 'Tools', short: '', detail: 'The yard\'s tools, each run with a form: pictures, video, sound, checks', icon: 'tools', route: { name: 'tools' } },
  { title: 'Launch', short: '', detail: 'Every product on every store and channel: where it stands, and what it waits on', icon: 'rocket', route: { name: 'launch' } },
  { title: 'Routines', short: '', detail: 'Work that starts by itself, and the scripts that keep the crew moving', icon: 'repeat', route: { name: 'routines' } },
  { title: 'Improve', short: '', detail: 'What the audits found worth improving, its status, and the job that carries it', icon: 'sparkle', route: { name: 'improvements' } },
  { title: 'Library', short: '', detail: 'Pictures, documents and files the crew made', icon: 'book', route: { name: 'library' } },
  { title: 'Connectors', short: '', detail: 'Services the crew may use, who may use each, and the sign-ins', icon: 'plug', route: { name: 'connectors' } },
  { title: 'Company', short: '', detail: 'Members and open invites', icon: 'people', route: { name: 'company' } },
  { title: 'PC screen', short: '', detail: 'See the PC\'s screen, view only, after your fingerprint', icon: 'image', route: { name: 'screen' } },
  { title: 'Setup', short: '', detail: 'What the studio needs to run: free models, your AI sign-ins, keys', icon: 'sliders', route: { name: 'setup' } },
];

/**
 * How a main section stands now, from the studio's summary; nothing when there is nothing to say. Jobs says the
 * numbers its own list shows on its tabs (`work`, in pieces of work) when the door counts them, so the row and
 * the list never disagree.
 */
function tileStatus(title: string, s: Summary, work: WorkTotals | null) {
  if (title === 'Jobs' && work) return `${work.running} running, ${work.next} up next${work.blocked ? `, ${work.blocked} blocked` : ''}`;
  if (title === 'Jobs') return `${s.running.length} running, ${s.queued.length} queued${s.stalled ? `, ${s.stalled} stuck` : ''}`;
  if (title === 'Bots') {
    const working = s.bots.filter((b) => b.status === 'running').length;
    return `${working} of ${s.bots.length} working`;
  }
  if (title === 'Projects') return `${s.projects.length} ${s.projects.length === 1 ? 'project' : 'projects'}`;
  if (title === 'Runs' && s.report) return `${s.report.finishedCount} finished in 24 h`;
  return undefined;
}

/** A main section as a row: its icon, its name, and how it stands now. */
function SectionRow({ section, status, last, onPress }: { section: Section; status?: string; last: boolean; onPress: () => void }) {
  const { p, t } = useLook();
  const tap = useTap();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={section.title}
      accessibilityHint={[status, section.detail].filter(Boolean).join('. ')}
      onPress={() => { tap(); onPress(); }}
      style={({ pressed }) => [styles.section, !last && { borderBottomColor: t.line, borderBottomWidth: 1 }, pressed && { backgroundColor: t.control }]}
    >
      <Icon name={section.icon} size={20} color={t.ink2} weight={1.8} />
      <View style={styles.sectionText}>
        <Txt size={15} weight={600} numberOfLines={1}>{section.title}</Txt>
        <Txt size={13} color={t.ink2} numberOfLines={2}>{status || section.short}</Txt>
        {p.explain ? <Txt size={12} color={t.ink3}>{section.detail}</Txt> : null}
      </View>
      <Icon name="chevron" size={16} color={t.ink3} />
    </Pressable>
  );
}

/** A page of the owner's own that has a phone view, as a row after the studio's own: its icon, or a page. */
const ownSection = (page: OwnPage): Section => ({ title: page.title, short: page.does, detail: page.does, icon: isIcon(page.icon) ? page.icon : 'book', route: { name: 'own', page: page.name, title: page.title } });

export function StudioScreen({ connection, nav }: { connection: Connection; nav: Nav }) {
  const { t } = useLook();
  const insets = useSafeAreaInsets();
  const [summary, setSummary] = useState<Summary | null>(null);
  const [work, setWork] = useState<WorkTotals | null>(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  // The owner's own pages with a phone view (server/lib/own-pages.mjs): none from an older door.
  const [ownPages, setOwnPages] = useState<OwnPage[]>([]);
  useEffect(() => {
    let live = true;
    getOwnPages(connection).then((r) => { if (live) setOwnPages((r?.pages ?? []).filter((p) => p.phone && !p.status)); }).catch(() => undefined);
    return () => { live = false; };
  }, [connection]);

  const load = useCallback(async () => {
    try {
      const next = await getSummary(connection);
      setSummary(next);
      // The counts of work, as the list of jobs counts them; an older door has none and the summary's own stand.
      getManager(connection).then((manager) => setWork(manager.work ?? null)).catch(() => undefined);
      // The door keeps the last answer it had when the engine is down, and says so.
      setError(next.error || '');
    } catch (err) {
      setError((err as Error).message);
    }
  }, [connection]);

  useEffect(() => {
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  const refresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };
  const open = (id: string) => nav.push({ name: 'job', id });
  const main = [...MAIN, ...ownPages.map(ownSection)];

  return (
    <ScrollView
      contentContainerStyle={{ paddingTop: insets.top + 12, paddingBottom: insets.bottom + 84 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={t.accent} colors={[t.accent]} progressBackgroundColor={t.card} />}
    >
      <View style={styles.pad}>
        <View style={styles.head}>
          <View style={styles.headText}>
            <Title>{summary?.company || 'Studio'}</Title>
            <ConnectionBadge connection={connection} />
          </View>
          <GlassButton icon="plus" label="New job" kind="primary" hint={DESCRIBE.icon.newJob} onPress={() => nav.push({ name: 'new' })} />
        </View>
        {error ? <Txt size={14} color={t.bad} accessibilityLiveRegion="polite">{summary ? 'Showing the last update. ' : ''}{error}</Txt> : null}
        {!summary && !error ? <ActivityIndicator color={t.accent} style={styles.firstLabel} accessibilityLabel="Loading" /> : null}

        <View style={styles.firstLabel}>
          <Group>
            {main.map((section, index) => (
              <SectionRow key={section.title} section={section} last={index === main.length - 1} onPress={() => nav.push(section.route)}
                status={summary ? tileStatus(section.title, summary, work) : undefined} />
            ))}
          </Group>
        </View>
        <Label>More</Label>
        <View style={styles.grid}>
          {MORE.map((section) => <View key={section.title} style={styles.cell}><Shortcut icon={section.icon} label={section.title} hint={section.detail} onPress={() => nav.push(section.route)} /></View>)}
        </View>

        {summary?.report ? (
          <>
            <Label>Last 24 hours</Label>
            <ReportCard report={summary.report} onOpen={open} />
          </>
        ) : null}
        {summary?.usage?.length ? (
          <>
            <Label>Bot usage</Label>
            <UsageCard plans={summary.plans} guard={summary.guard} connection={connection} onChange={load} />
          </>
        ) : null}
        {summary?.sessions.length ? <Label>Other live sessions</Label> : null}
        {summary?.sessions.length ? (
          <Group>
            {summary.sessions.map((session, index) => (
              <Row key={`${session.title}-${index}`} title={session.title} detail={[session.project, session.harness].filter(Boolean).join(', ')} last={index === summary.sessions.length - 1} />
            ))}
          </Group>
        ) : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  pad: { paddingHorizontal: 16 },
  head: { alignItems: 'flex-start', flexDirection: 'row', gap: 12 },
  headText: { flex: 1, gap: 2, minWidth: 0 },
  firstLabel: { marginTop: 18 },
  usage: { borderBottomWidth: 1, gap: 14, padding: 14 },
  usageItem: { gap: 5 },
  usageRow: { alignItems: 'baseline', flexDirection: 'row', gap: 10 },
  meter: { borderRadius: 3, height: 6, overflow: 'hidden' },
  meterFill: { borderRadius: 3, height: '100%' },
  report: { paddingHorizontal: 14, paddingVertical: 12 },
  card: { gap: 10, padding: 14 },
  cardBody: { gap: 6 },
  cardHead: { alignItems: 'center', flexDirection: 'row', gap: 8, minHeight: 22 },
  cardTitle: { alignItems: 'flex-start', flexDirection: 'row', gap: 8 },
  newDot: { borderRadius: 4, height: 7, width: 7 },
  actions: { flexDirection: 'row', gap: 10 },
  sort: { flexDirection: 'row', gap: 8, justifyContent: 'flex-end', marginBottom: -6, marginRight: -6, marginTop: -6 },
  sortButton: { justifyContent: 'center', minHeight: 36, minWidth: 44, paddingHorizontal: 10 },
  section: { alignItems: 'center', flexDirection: 'row', gap: 12, minHeight: 56, paddingHorizontal: 14, paddingVertical: 10 },
  sectionText: { flex: 1, gap: 1, minWidth: 0 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  cell: { flexBasis: '47%', flexGrow: 1 },
});
