import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { Connection, DonePeriod, getJobs, getWork, JobListRow, JobPile, Looked, Pile, WorkList, WorkRow, WorkTab } from '../api';
import { Crew, Nav } from '../crew';
import { has, Refusal } from '../door';
import { BotBadge } from '../mascot/BotBadge';
import { Portrait, portraitOf } from '../mascot/look';
import { readable } from '../theme/color';
import { Theme, useLook } from '../theme/prefs';
import { tell } from '../ui/ask';
import { Icon } from '../ui/Icon';
import { DESCRIBE } from '../ui/describe';
import { Button, Chips, Group, plainField, Segmented, Sign, styles as kit, Txt, useTap, Words } from '../ui/kit';
import { ago, Line, More, None, Page, Tag } from '../ui/page';
import { ChipTone, DONE_PERIODS, emptyWords, moreWords, shortAgo, tabOfPile, WORK_PAGE, WORK_TABS, workChip, workNote } from '../workList';

const ALL = '';
/** How long the search waits after the last key before it asks. */
const SEARCH_WAIT_MS = 300;
/** How often the list is read again while the screen is in front. */
const REFRESH_MS = 10_000;

/** The colour a chip's tone is named by (ui/page.tsx `Tag`). */
const toneColor = (tone: ChipTone, t: Theme) => (tone === 'good' ? t.good : tone === 'info' ? t.info : tone === 'warn' ? t.warn : tone === 'bad' ? t.bad : tone === 'yours' ? t.go : t.ink3);

/** The search over a list: a field with its glass, and a cross that empties it. */
function Search({ words, onChange, placeholder }: { words: string; onChange: (next: string) => void; placeholder: string }) {
  const { t, font } = useLook();
  return (
    <View style={[styles.search, { backgroundColor: t.card, borderColor: t.edge, borderRadius: t.r.field }]}>
      <Icon name="search" size={17} color={t.ink3} />
      <TextInput value={words} onChangeText={onChange} placeholder={placeholder} accessibilityLabel={placeholder} placeholderTextColor={t.ink3} autoCorrect={false} autoCapitalize="none" returnKeyType="search" maxLength={120} style={[styles.input, font(400), plainField, { color: t.ink }]} />
      {words ? <Pressable accessibilityRole="button" accessibilityLabel="Clear the search" accessibilityHint={DESCRIBE.icon.clearSearch} hitSlop={8} onPress={() => onChange('')} style={styles.clear}><Icon name="close" size={16} color={t.ink2} /></Pressable> : null}
    </View>
  );
}

// ── the Work list: one list, filtered in place ─────────────────────────────────────────

/** The tabs on one row that scrolls sideways, each with the number of rows it shows; the chosen one is kept in view. */
function Tabs({ tab, counts, onChange }: { tab: WorkTab; counts: WorkList['counts'] | null; onChange: (next: WorkTab) => void }) {
  const { t } = useLook();
  const tap = useTap();
  const row = useRef<ScrollView>(null);
  return (
    <ScrollView ref={row} horizontal showsHorizontalScrollIndicator={false} style={styles.bleed} contentContainerStyle={styles.tabs} keyboardShouldPersistTaps="handled" accessibilityRole="tablist" accessibilityLabel="Which work to show">
      {WORK_TABS.map(([id, name]) => {
        const on = id === tab;
        const n = counts ? counts[id] : null;
        // Blocked stands out as soon as it holds anything: that is work waiting on someone.
        const bad = id === 'blocked' && Boolean(n);
        return (
          <Pressable key={id} accessibilityRole="tab" accessibilityLabel={n === null ? name : `${name}, ${n}`} accessibilityState={{ selected: on }} hitSlop={{ top: 4, bottom: 4 }}
            onPress={() => { tap(); onChange(id); }}
            onLayout={on ? (e) => row.current?.scrollTo({ x: Math.max(0, e.nativeEvent.layout.x - 32), animated: false }) : undefined}
            style={({ pressed }) => [styles.tab, { backgroundColor: on ? t.ink : t.card, borderColor: on ? t.ink : bad ? t.bad : t.lineStrong }, pressed && !on && { backgroundColor: t.control }]}>
            <Txt size={13} weight={on ? 700 : 600} color={on ? t.app : bad ? t.bad : t.ink2}>{name}</Txt>
            {n === null ? null : <Txt size={13} weight={600} color={on ? t.app : bad ? t.bad : t.ink3}>{n}</Txt>}
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

/** A filter as a button that says what is chosen; a press opens its choices under the row. */
function Pick({ label, value, open, onPress }: { label: string; value: string; open: boolean; onPress: () => void }) {
  const { t } = useLook();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${label}: ${value}`} accessibilityState={{ expanded: open }} onPress={onPress}
      style={({ pressed }) => [styles.pick, { backgroundColor: pressed || open ? t.control : t.card, borderColor: t.edge, borderRadius: t.r.field }]}>
      <Txt size={14} numberOfLines={1} style={kit.flex}>{value}</Txt>
      <Icon name={open ? 'up' : 'down'} size={14} color={t.ink3} />
    </Pressable>
  );
}

const PRIORITY_WORDS = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low' };

/**
 * One piece of work as a row, the same row in every tab: its code and where it stands, its title, who is on it and
 * what they are doing, then its project and when it last moved. The bot's colour is a rule down the side.
 */
function WorkLine({ row, who, last, project, onOpen }: { row: WorkRow; who: Portrait | null; last: boolean; /** Say the project's name: left out when the list is narrowed to one. */ project: boolean; onOpen: () => void }) {
  const { t } = useLook();
  const [word, tone] = workChip(row);
  const note = workNote(row);
  const when = shortAgo(row.at);
  const where = [project ? row.project : '', when].filter(Boolean).join(' · ');
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={[row.ref, row.title, row.priority && row.priority !== 'medium' ? `${PRIORITY_WORDS[row.priority]} priority` : '', word, note, project ? row.project : '', when ? `last touched ${when}` : ''].filter(Boolean).join('. ')} onPress={onOpen}>
      {({ pressed }) => (
        <View style={[styles.row, !last && { borderBottomColor: t.line, borderBottomWidth: 1 }, pressed && { backgroundColor: t.control }]}>
          <View style={[styles.rule, { backgroundColor: who ? readable(who.colour, [t.card], 3, t.ink) : t.lineStrong }]} />
          <View style={styles.rowText}>
            <View style={styles.rowTop}>
              <Sign size={14} color={t.ink2} style={kit.flex} numberOfLines={1}>{row.ref}</Sign>
              {/* Its priority, said only when it is not the usual one. */}
              {row.priority && row.priority !== 'medium' ? <Tag text={PRIORITY_WORDS[row.priority]} color={row.priority === 'critical' ? t.bad : t.ink2} /> : null}
              <Tag text={word} color={toneColor(tone, t)} />
            </View>
            <Txt size={15} weight={600} numberOfLines={2}>{row.title}</Txt>
            {note ? (
              <View style={styles.rowNote}>
                {who ? <View style={styles.rowFace}><BotBadge who={who} size={18} tag={false} /></View> : null}
                <Txt size={13} color={row.late ? t.warn : t.ink2} numberOfLines={2} style={kit.flex}>{note}</Txt>
              </View>
            ) : null}
            {row.snippet ? <Txt size={12} color={t.ink2} numberOfLines={2}>{`Found: ${row.snippet}`}</Txt> : null}
            {where ? <Txt size={12} color={t.ink3} numberOfLines={1}>{where}</Txt> : null}
          </View>
          <Icon name="chevron" size={16} color={t.ink3} />
        </View>
      )}
    </Pressable>
  );
}

/**
 * Every piece of work the crew has had, as ONE list that is filtered in place: a tab for where work stands, each
 * with the number of rows it shows, then a project, a bot and words to narrow it. The tabs' counts and the rows
 * are the same answer from the door, so a count is always the number of rows under it.
 */
function WorkScreen({ connection, nav, crew, first, onOlderDoor }: { connection: Connection; nav: Nav; crew?: Crew; first: { tab: WorkTab; period: DonePeriod; project: string; bot: string }; /** The door has no Work list: the older piles are shown instead. */ onOlderDoor: () => void }) {
  const { p, t } = useLook();
  const [tab, setTab] = useState<WorkTab>(first.tab);
  const [period, setPeriod] = useState<DonePeriod>(first.period);
  const [project, setProject] = useState(first.project);
  const [bot, setBot] = useState(first.bot);
  const [words, setWords] = useState('');
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(WORK_PAGE);
  const [open, setOpen] = useState<'' | 'project' | 'bot'>('');
  const [view, setView] = useState<WorkList | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const older = useRef(onOlderDoor);
  older.current = onOlderDoor;

  useEffect(() => {
    const timer = setTimeout(() => setQ(words.trim()), SEARCH_WAIT_MS);
    return () => clearTimeout(timer);
  }, [words]);

  // The newest ask wins: an answer to a choice made before it is dropped, so a slow one never paints over a fast one.
  const asked = useRef(0);
  const load = useCallback(async () => {
    const mine = (asked.current += 1);
    try {
      const next = await getWork(connection, { tab, period: tab === 'done' ? period : undefined, project, bot, q, limit });
      if (mine !== asked.current) return;
      setView(next);
      setError('');
    } catch (err) {
      if (mine !== asked.current) return;
      // A door from before the Work list has no such page: the screen it had then is shown instead.
      if ((err as Refusal).status === 404) return older.current();
      setError((err as Error).message);
    }
  }, [connection, tab, period, project, bot, q, limit]);

  useEffect(() => {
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
  }, [load]);

  // A new choice starts from the top of its list again.
  const choose = (change: () => void) => { setLimit(WORK_PAGE); change(); };
  const more = async () => {
    setBusy(true);
    setLimit((n) => n + WORK_PAGE);
  };
  useEffect(() => setBusy(false), [view, error]);

  const filtered = Boolean(project || bot || q);
  const clearFilters = () => choose(() => { setProject(ALL); setBot(ALL); setWords(''); setQ(''); setOpen(''); });
  const projects = view?.projects ?? [];
  const bots = view?.bots ?? [];
  // The rows on screen are the door's answer to the choice in hand; until it comes, the last answer is dimmed.
  const stale = Boolean(view) && (view!.tab !== tab || (tab === 'done' && view!.period !== period));
  // Each bot's face by its name: the crew's own (its role and look) where the app knows the bot, else one made from its name.
  const faces = useMemo(() => new Map(bots.map((b) => [b.name, portraitOf(crew?.bots?.find((known) => known.id === b.id || known.name === b.name) ?? b, p.bots[b.id])])), [bots, crew?.bots, p.bots]);
  const rows = view?.rows ?? [];

  return (
    <Page title="Jobs" note="Every piece of work. Up next is in the order it starts." onBack={nav.back} onRefresh={load}>
      <Tabs tab={tab} counts={view?.counts ?? null} onChange={(next) => choose(() => setTab(next))} />
      <View style={styles.picks}>
        <Pick label="Project" value={projects.find((x) => x.id === project)?.name ?? 'Every project'} open={open === 'project'} onPress={() => setOpen(open === 'project' ? '' : 'project')} />
        <Pick label="Bot" value={bots.find((x) => x.id === bot)?.name ?? 'Every bot'} open={open === 'bot'} onPress={() => setOpen(open === 'bot' ? '' : 'bot')} />
      </View>
      {open === 'project' ? <Chips value={project} options={[{ id: ALL, name: 'Every project' }, ...projects]} onChange={(next) => choose(() => { setProject(next); setOpen(''); })} /> : null}
      {open === 'bot' ? <Chips value={bot} options={[{ id: ALL, name: 'Every bot' }, ...bots]} onChange={(next) => choose(() => { setBot(next); setOpen(''); })} /> : null}
      <Search words={words} onChange={(next) => choose(() => setWords(next))} placeholder="Search titles, details and comments" />
      {tab === 'done' ? (
        <Segmented<DonePeriod> value={period} options={DONE_PERIODS.map(([id, name]) => ({ id, name: view ? `${name}  ${view.periods[id]}` : name }))} onChange={(next) => choose(() => setPeriod(next))} />
      ) : null}

      {!view && error ? (
        <>
          <None bad>{`The work could not be read: ${error}`}</None>
          <Button label="Try again" kind="quiet" onPress={load} />
        </>
      ) : null}
      {!view && !error ? <ActivityIndicator color={t.accent} style={styles.spinner} accessibilityLabel="Reading" /> : null}
      {view && error ? <Txt size={13} color={t.bad} accessibilityLiveRegion="polite">{`Not read again just now: ${error}. These rows are from the last read.`}</Txt> : null}

      {view && rows.length ? (
        <View style={stale ? kit.dim : null}>
          <Group>
            {rows.map((row, index) => <WorkLine key={row.id} row={row} who={row.bot ? faces.get(row.bot) ?? null : null} project={!project} last={index === rows.length - 1} onOpen={() => nav.push({ name: 'job', id: row.id })} />)}
          </Group>
        </View>
      ) : null}
      {view && !rows.length ? (
        <>
          <None>{emptyWords(view.tab, view.period, filtered)}</None>
          {filtered ? <Button label="Clear the filters" kind="quiet" onPress={clearFilters} /> : null}
        </>
      ) : null}
      {view?.more ? (
        <>
          <Txt size={12} color={t.ink3} style={styles.showing}>{`Showing ${view.shown} of ${view.total}`}</Txt>
          <More label={moreWords(view.shown, view.total)} onPress={more} busy={busy} />
        </>
      ) : view && view.total > 12 ? <Txt size={12} color={t.ink3} style={styles.showing}>{`${view.total} in all`}</Txt> : null}
      {rows.length ? <Words words={rows.map((row) => workChip(row)[0])} /> : null}
    </Page>
  );
}

// ── the older piles, for a door from before the Work list ──────────────────────────────

/** The piles before the door has said how many each holds. */
const PILES: { id: JobPile; name: string }[] = [
  { id: 'inhand', name: 'In hand' }, { id: 'waiting', name: 'Waiting to start' }, { id: 'backlog', name: 'Backlog' },
  { id: 'blocked', name: 'Blocked' }, { id: 'today', name: 'Done today' }, { id: 'cancelled', name: 'Cancelled' },
];
/** A pile's name with its count, as its chip says it. */
export const pileName = (p: { name: string; count?: number }) => (typeof p.count === 'number' ? `${p.name}  ${p.count}` : p.name);

/** One job: whose it is as a rule of the bot's colour down the side and its face beside the title, and its state in the tag. */
export function JobLine({ job, who, last, onOpen }: { job: JobListRow; who?: Portrait | null; last?: boolean; onOpen: () => void }) {
  const { t } = useLook();
  const tone = job.status === 'blocked' ? t.bad : job.status === 'in_review' ? t.info : job.status === 'in_progress' ? t.good : t.ink3;
  // The bot's colour, kept far enough from the row for the edge to read; a job nobody is on stays plain.
  const edge = who ? readable(who.colour, [t.card, t.app], 3, t.ink) : undefined;
  return (
    <Line
      title={job.title}
      detail={job.snippet}
      note={[job.ref, job.project, job.bot, ago(job.at)].filter(Boolean).join(', ')}
      right={<Tag text={job.state} color={tone} />}
      edge={edge}
      face={who ? <BotBadge who={who} size={26} tag={false} /> : undefined}
      last={last}
      onPress={onOpen}
    />
  );
}

/** Any job, as an older door sorts them: one pile at a time, each with its count, narrowed by project and bot, or found by words. */
function PilesScreen({ connection, nav, project: firstProject, bot: firstBot, pile: firstPile }: { connection: Connection; nav: Nav; project?: string; bot?: string; pile?: JobPile }) {
  const { t } = useLook();
  const [pile, setPile] = useState<JobPile>(firstPile ?? 'inhand');
  const [piles, setPiles] = useState<Pile[]>([]);
  const [project, setProject] = useState(firstProject ?? ALL);
  const [bot, setBot] = useState(firstBot ?? ALL);
  const [words, setWords] = useState('');
  const [q, setQ] = useState('');
  const [filters, setFilters] = useState(Boolean(firstBot));
  const [jobs, setJobs] = useState<JobListRow[] | null>(null);
  const [page, setPage] = useState(0);
  const [more, setMore] = useState(false);
  const [names, setNames] = useState<{ bots: (Looked & { id: string; name: string })[]; projects: { id: string; name: string }[] }>({ bots: [], projects: [] });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setQ(words.trim()), SEARCH_WAIT_MS);
    return () => clearTimeout(timer);
  }, [words]);

  const read = async (at: number) => {
    const answer = await getJobs(connection, { pile, project, bot, q, page: at });
    setNames({ bots: answer.bots, projects: answer.projects });
    if (answer.piles?.length) setPiles(answer.piles);
    setMore(answer.more);
    setPage(at);
    return answer.jobs;
  };
  const load = async () => {
    try {
      setJobs(await read(0));
      setError('');
    } catch (err) {
      setError((err as Error).message);
    }
  };
  useEffect(() => {
    setJobs(null);
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection, pile, project, bot, q]);

  const next = async () => {
    setBusy(true);
    try {
      const rows = await read(page + 1);
      setJobs((now) => [...(now ?? []), ...rows]);
    } catch (err) {
      tell('That did not load', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const narrowed = [names.projects.find((p) => p.id === project)?.name, names.bots.find((b) => b.id === bot)?.name].filter(Boolean).join(', ');
  // Each bot's portrait by its name, from the same list the door sends: a row wears the bot's own paint.
  const faces = useMemo(() => new Map(names.bots.map((b) => [b.name, portraitOf(b)])), [names.bots]);
  return (
    <Page title="Jobs" onBack={nav.back} onRefresh={load} error={error} loading={!jobs}>
      <Search words={words} onChange={setWords} placeholder="Search every job" />
      <Chips<JobPile> value={pile} options={[...(piles.length ? piles : PILES).map((p) => ({ id: p.id, name: pileName(p) })), { id: 'all', name: 'All' }]} onChange={setPile}
        hints={Object.fromEntries([...(piles.length ? piles : PILES), { id: 'all', name: 'All' }].filter((p) => (DESCRIBE.pile as Record<string, string>)[p.name]).map((p) => [p.id, (DESCRIBE.pile as Record<string, string>)[p.name]]))} />
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: filters }} onPress={() => setFilters(!filters)} style={styles.filters}>
        <Txt size={13} weight={600} color={t.accentText}>{filters ? 'Hide filters' : narrowed ? `Filtered: ${narrowed}` : 'Filter by project or bot'}</Txt>
        <Icon name={filters ? 'up' : 'down'} size={14} color={t.accentText} />
      </Pressable>
      {filters ? (
        <>
          <Chips value={project} options={[{ id: ALL, name: 'Every project' }, ...names.projects]} onChange={setProject} />
          <Chips value={bot} options={[{ id: ALL, name: 'Every bot' }, ...names.bots]} onChange={setBot} />
        </>
      ) : null}
      {jobs && !jobs.length ? <None>{q ? 'No job matches that search.' : 'No jobs here.'}</None> : null}
      {jobs?.length ? <Words words={jobs.map((j) => j.state)} /> : null}
      {jobs?.length ? (
        <Group>
          {jobs.map((job, index) => <JobLine key={job.id} job={job} who={faces.get(job.bot) ?? null} last={index === jobs.length - 1} onOpen={() => nav.push({ name: 'job', id: job.id })} />)}
        </Group>
      ) : null}
      {jobs && more ? <More onPress={next} busy={busy} /> : null}
    </Page>
  );
}

/**
 * The jobs screen. A door with the Work list (its hello says `work-list`) shows that: one list, filtered in
 * place. One from before it shows the piles it has, as it always did; so does a door that says nothing of its
 * features yet and answers that it has no Work list.
 */
export function JobsScreen({ connection, nav, crew, project, bot, pile, tab }: { connection: Connection; nav: Nav; crew?: Crew; project?: string; bot?: string; pile?: JobPile; tab?: WorkTab }) {
  const [older, setOlder] = useState(() => connection.features !== undefined && !has(connection, 'work-list'));
  if (older) return <PilesScreen connection={connection} nav={nav} project={project} bot={bot} pile={pile} />;
  const from = tab ? { tab, period: 'week' as DonePeriod } : tabOfPile(pile);
  return <WorkScreen connection={connection} nav={nav} crew={crew} first={{ tab: from.tab, period: from.period ?? 'week', project: project ?? ALL, bot: bot ?? ALL }} onOlderDoor={() => setOlder(true)} />;
}

const styles = StyleSheet.create({
  search: { alignItems: 'center', borderWidth: 1, flexDirection: 'row', gap: 8, minHeight: 44, paddingHorizontal: 12 },
  input: { flex: 1, fontSize: 15, minHeight: 42, paddingVertical: 8 },
  filters: { alignItems: 'center', alignSelf: 'flex-start', flexDirection: 'row', gap: 4, minHeight: 36 },
  clear: { padding: 6 },
  // The row of tabs runs to the screen's edges, past the page's own 16, so it reads as one strip that scrolls.
  bleed: { flexGrow: 0, marginHorizontal: -16 },
  tabs: { gap: 8, paddingHorizontal: 16, paddingVertical: 2 },
  tab: { alignItems: 'center', borderRadius: 999, borderWidth: 1, flexDirection: 'row', gap: 7, minHeight: 36, paddingHorizontal: 13 },
  picks: { flexDirection: 'row', gap: 8 },
  pick: { alignItems: 'center', borderWidth: 1, flex: 1, flexDirection: 'row', gap: 6, minHeight: 44, minWidth: 0, paddingHorizontal: 12 },
  spinner: { marginTop: 24 },
  showing: { textAlign: 'center' },
  row: { alignItems: 'center', flexDirection: 'row', gap: 10, paddingLeft: 17, paddingRight: 14, paddingVertical: 11 },
  rule: { borderRadius: 2, bottom: 11, left: 6, position: 'absolute', top: 11, width: 3 },
  rowText: { flex: 1, gap: 3, minWidth: 0 },
  rowTop: { alignItems: 'center', flexDirection: 'row', gap: 8 },
  rowNote: { alignItems: 'flex-start', flexDirection: 'row', gap: 6 },
  rowFace: { marginTop: 1 },
});
