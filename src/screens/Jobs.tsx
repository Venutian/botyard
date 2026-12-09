import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import { Connection, getJobs, JobListRow, JobPile, Looked, Pile } from '../api';
import { Nav } from '../crew';
import { BotBadge } from '../mascot/BotBadge';
import { Portrait, portraitOf } from '../mascot/look';
import { readable } from '../theme/color';
import { useLook } from '../theme/prefs';
import { tell } from '../ui/ask';
import { Icon } from '../ui/Icon';
import { DESCRIBE } from '../ui/describe';
import { Chips, Group, plainField, Txt, Words } from '../ui/kit';
import { ago, Line, More, None, Page, Tag } from '../ui/page';

const ALL = '';
/** The piles before the door has said how many each holds. */
const PILES: { id: JobPile; name: string }[] = [
  { id: 'inhand', name: 'In hand' }, { id: 'waiting', name: 'Waiting to start' }, { id: 'backlog', name: 'Backlog' },
  { id: 'blocked', name: 'Blocked' }, { id: 'today', name: 'Done today' }, { id: 'cancelled', name: 'Cancelled' },
];
/** A pile's name with its count, as its chip says it. */
export const pileName = (p: { name: string; count?: number }) => (typeof p.count === 'number' ? `${p.name}  ${p.count}` : p.name);
const SEARCH_WAIT_MS = 350;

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

/** Any job: one pile at a time, each with its count, narrowed by project and bot, or found by words. */
export function JobsScreen({ connection, nav, project: firstProject, bot: firstBot, pile: firstPile }: { connection: Connection; nav: Nav; project?: string; bot?: string; pile?: JobPile }) {
  const { t, font } = useLook();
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
      <View style={[styles.search, { backgroundColor: t.card, borderColor: t.edge, borderRadius: t.r.field }]}>
        <Icon name="search" size={17} color={t.ink3} />
        <TextInput value={words} onChangeText={setWords} placeholder="Search every job" accessibilityLabel="Search every job" placeholderTextColor={t.ink3} autoCorrect={false} returnKeyType="search" style={[styles.input, font(400), plainField, { color: t.ink }]} />
        {words ? <Pressable accessibilityRole="button" accessibilityLabel="Clear the search" accessibilityHint={DESCRIBE.icon.clearSearch} hitSlop={8} onPress={() => setWords('')} style={styles.clear}><Icon name="close" size={16} color={t.ink2} /></Pressable> : null}
      </View>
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

const styles = StyleSheet.create({
  search: { alignItems: 'center', borderWidth: 1, flexDirection: 'row', gap: 8, minHeight: 44, paddingHorizontal: 12 },
  input: { flex: 1, fontSize: 15, minHeight: 42, paddingVertical: 8 },
  filters: { alignItems: 'center', alignSelf: 'flex-start', flexDirection: 'row', gap: 4, minHeight: 36 },
  clear: { padding: 6 },
});
