import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { ActivityItem, Connection, getActivity, getRun, getRuns, RunRow } from '../api';
import { Nav } from '../crew';
import { BotBadge } from '../mascot/BotBadge';
import { portraitOf } from '../mascot/look';
import { readable } from '../theme/color';
import { useLook } from '../theme/prefs';
import { tell } from '../ui/ask';
import { DESCRIBE } from '../ui/describe';
import { Chips, Group, Label, Row, Segmented, Txt, Words } from '../ui/kit';
import { ago, Banner, Line, More, None, Page, seconds, Tag, tokens, useLoad } from '../ui/page';
import { RunFeed } from '../ui/RunFeed';
import { clock } from '../ui/time';
import { RunLine } from './Crew';

type View_ = 'runs' | 'activity';
const ENDINGS = [{ id: '', name: 'All' }, { id: 'failed', name: 'Failed' }, { id: 'running', name: 'Running' }, { id: 'succeeded', name: 'Done' }];

/** Every run across the crew, and who did what to which job: one list or the other. */
export function RunsScreen({ connection, nav, bot }: { connection: Connection; nav: Nav; bot?: string }) {
  const { t } = useLook();
  const [view, setView] = useState<View_>('runs');
  const [status, setStatus] = useState('');
  const [extra, setExtra] = useState<{ runs: RunRow[]; items: ActivityItem[]; page: number }>({ runs: [], items: [], page: 0 });
  const [busy, setBusy] = useState(false);
  const runs = useLoad(() => {
    setExtra({ runs: [], items: [], page: 0 });
    return view === 'runs' ? getRuns(connection, { bot, status }) : Promise.resolve(null);
  }, [connection, bot, status, view]);
  const activity = useLoad(() => {
    setExtra({ runs: [], items: [], page: 0 });
    return view === 'activity' ? getActivity(connection, { bot }) : Promise.resolve(null);
  }, [connection, bot, view]);
  const name = bot ? runs.data?.bots.find((b) => b.id === bot)?.name : '';

  const more = async () => {
    setBusy(true);
    try {
      const page = extra.page + 1;
      if (view === 'runs') {
        const next = await getRuns(connection, { bot, status, page });
        setExtra({ ...extra, runs: [...extra.runs, ...next.runs], page });
      } else {
        const next = await getActivity(connection, { bot, page });
        setExtra({ ...extra, items: [...extra.items, ...next.items], page });
      }
    } catch (err) {
      tell('That did not load', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const shownRuns = [...(runs.data?.runs ?? []), ...extra.runs];
  const shownItems = [...(activity.data?.items ?? []), ...extra.items];
  // Each bot's portrait by its name, from the same list the door sends: a run row wears the bot's own paint.
  const faces = new Map([...(runs.data?.bots ?? []), ...(activity.data?.bots ?? [])].map((b) => [b.name, portraitOf(b)]));
  const current = view === 'runs' ? runs : activity;
  const pages = view === 'runs' ? runs.data?.pages ?? 1 : activity.data?.pages ?? 1;
  return (
    <Page title={name ? `${name}'s runs` : 'Runs'} onBack={nav.back} onRefresh={current.load} error={current.error} loading={!current.data}>
      <Segmented<View_> value={view} options={[{ id: 'runs', name: 'Runs' }, { id: 'activity', name: 'Activity' }]} onChange={setView} />
      <Txt size={13} color={t.ink2}>{DESCRIBE.runs[view]}</Txt>
      <Group>
        <Row title="Where the week went" detail="Cost, tokens and time per bot and per step" onPress={() => nav.push({ name: 'trace' })} last />
      </Group>
      {view === 'runs' ? <Chips value={status} options={ENDINGS} onChange={setStatus} hints={{ '': DESCRIBE.runs.All, failed: DESCRIBE.runs['Failed or stopped'], running: DESCRIBE.runs.Running, succeeded: DESCRIBE.runs.Done }} /> : null}
      {view === 'runs' && shownRuns.length ? <Words words={shownRuns.map((r) => r.state)} /> : null}
      {view === 'runs' && runs.data ? (
        <>
          <Label>{`${runs.data.total} run${runs.data.total === 1 ? '' : 's'}${status ? ` ${ENDINGS.find((e) => e.id === status)?.name.toLowerCase()}` : ''}, newest first`}</Label>
          {shownRuns.length ? (
            <Group>
              {shownRuns.map((run, index) => <RunLine key={run.id} run={run} showBot={!bot} who={faces.get(run.bot) ?? null} last={index === shownRuns.length - 1} onOpen={() => nav.push({ name: 'run', id: run.id })} />)}
            </Group>
          ) : <None>None.</None>}
        </>
      ) : null}
      {view === 'activity' && activity.data ? (
        <>
          <Label>Who did what, newest first</Label>
          {shownItems.length ? (
            <Group>
              {shownItems.map((item, index) => {
                const who = faces.get(item.who) ?? null;
                return (
                  <Line
                    key={`${item.at}-${index}`}
                    title={`${item.who} ${item.what}${item.times > 1 ? ` (${item.times} times)` : ''}${item.to ? `, to ${item.to}` : ''}`}
                    detail={item.job ? `${item.job.ref} ${item.job.title}` : undefined}
                    note={`${clock(new Date(item.at).toISOString())}, ${ago(item.at)}`}
                    tone={item.kind === 'failed' ? t.bad : undefined}
                    edge={who ? readable(who.colour, [t.card, t.app], 3, t.ink) : undefined}
                    face={who ? <BotBadge who={who} size={26} tag={false} /> : undefined}
                    last={index === shownItems.length - 1}
                    onPress={item.run ? () => nav.push({ name: 'run', id: item.run! }) : item.job ? () => nav.push({ name: 'job', id: item.job!.id }) : undefined}
                  />
                );
              })}
            </Group>
          ) : <None>Nothing this week.</None>}
        </>
      ) : null}
      {current.data && extra.page + 1 < pages ? <More onPress={more} busy={busy} /> : null}
    </Page>
  );
}

const LOG_TONE = { said: 'ink', tool: 'ink3', error: 'bad', note: 'ink2' } as const;

/** How often a run that is still going is read again. */
const LIVE_MS = 3_000;

/**
 * One run: how it ended and why, what it cost, its job, and every step it took, read again every few seconds
 * while it is going. An older door sends no steps: then the end of its log is shown, in plain lines.
 */
export function RunScreen({ id, connection, nav }: { id: string; connection: Connection; nav: Nav }) {
  const { t } = useLook();
  const [live, setLive] = useState(false);
  const { data: run, error, load } = useLoad(() => getRun(connection, id), [connection, id], live ? LIVE_MS : 0);
  useEffect(() => setLive(Boolean(run?.feed) && Boolean(run?.live)), [run]);
  return (
    <Page title={run ? `${run.bot}: ${run.state}` : 'Run'} onBack={nav.back} onRefresh={load} error={error} loading={!run}>
      {run ? (
        <>
          {run.failed ? <Banner tone="bad"><Txt size={14} color={t.bad}>{run.why}</Txt></Banner> : null}
          <Group>
            {run.job ? <Row title={`${run.job.ref} ${run.job.title}`} detail="Open the job" onPress={() => nav.push({ name: 'job', id: run.job!.id })} /> : null}
            <Row title={[run.started, run.at ? ago(run.at) : '', seconds(run.seconds)].filter(Boolean).join(', ')} detail={[run.model, run.tokens ? `${tokens(run.tokens)} tokens` : '', run.cached ? `${tokens(run.cached)} cached` : '', run.list?.text ?? ''].filter(Boolean).join(', ')} />
            <Row title="Trace" detail="Each model call and tool call, with time and cost" onPress={() => nav.push({ name: 'trace', run: id })} last />
          </Group>
          {run.feed ? <Label>{live ? 'What it is doing now' : 'What it did'}</Label> : <Label>{run.trimmed ? 'The end of its log' : 'Its log'}</Label>}
          {run.feed ? <RunFeed feed={run.feed} live={live} trimmed={run.feedTrimmed} /> : run.log.length ? (
            <Group>
              <View style={styles.log}>
                {run.log.map((line, index) => (
                  <View key={index} style={styles.logLine}>
                    {line.kind === 'tool' || line.kind === 'error' ? <Tag text={line.kind === 'tool' ? 'Ran' : 'Error'} color={line.kind === 'error' ? t.bad : t.ink3} /> : null}
                    <Txt size={13} color={t[LOG_TONE[line.kind] ?? 'ink2']} selectable style={styles.logText}>{line.text}</Txt>
                  </View>
                ))}
              </View>
            </Group>
          ) : <None>No log was kept.</None>}
        </>
      ) : null}
    </Page>
  );
}

const styles = StyleSheet.create({
  log: { gap: 8, padding: 14 },
  logLine: { alignItems: 'flex-start', flexDirection: 'row', gap: 6 },
  logText: { flex: 1 },
});
