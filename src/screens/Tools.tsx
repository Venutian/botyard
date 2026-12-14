/**
 * Tools: the yard's tools as cards by kind, and one tool's page with its form, Run, Stop, what it prints and
 * what it made. The same data the PC's Tools page draws (studio server/lib/tools.mjs); every rule is the PC's.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, ImageSourcePropType, Platform, Pressable, StyleSheet, View } from 'react-native';
import { Connection, fetchToolFile, getToolFiles, getToolRun, getTools, runTool, stopTool, ToolCard, ToolFiles, ToolInput, ToolResult, ToolRun, toolPicture } from '../api';
import { Nav } from '../crew';
import { useLook } from '../theme/prefs';
import { cardNote, OUTPUT_KEPT, pickedWords, runLine, sendValues, sizeWords, startValues, stateWord, tailOf, toolsByKind, ToolValues } from '../tools';
import { tell } from '../ui/ask';
import { MONO, Note, Small, useAct } from '../ui/form';
import { Button, cardOf, Chips, Field, Group, Label, Row, styles as kit, Toggle, Txt } from '../ui/kit';
import { ago, Banner, Line, None, Page, Tag, useLoad } from '../ui/page';

const LIST_MS = 15_000;
const FOLLOW_MS = 1_000;

function useTone() {
  const { t } = useLook();
  return (state: string) => (state === 'running' ? t.info : state === 'done' ? t.good : state === 'stopped' ? t.warn : t.bad);
}

/** The words beside a card's name: what kind of tool it is, in the fewest words that matter before running it. */
/** A run as its page reads it, as the one line a list says about it: how many files, not which. */
const lineOf = (run: ToolRun['run']) => ({ ...run, results: run.results.length });

const marks = (tool: ToolCard) => [tool.reads ? 'Only reads' : '', tool.heavy ? (tool.queued ? 'Heavy: waits its turn' : 'Heavy') : '', tool.own ? '' : 'Comes with Botyard'].filter(Boolean).join(' · ');

export function ToolsScreen({ connection, nav }: { connection: Connection; nav: Nav }) {
  const { t } = useLook();
  const tone = useTone();
  const { data, error, load } = useLoad(() => getTools(connection), [connection], LIST_MS);
  const [search, setSearch] = useState('');
  const groups = data ? toolsByKind(data, search) : [];
  // A door from before this page answers 404: say what to do instead of a number.
  const older = !data && /answered 404/.test(error);
  return (
    <Page title="Tools" note="The yard's tools. Open one, fill its form, run it." onBack={nav.back} onRefresh={load} error={older ? '' : error} loading={!data && !error}>
      {older ? <None>The Botyard on this PC is older than the Tools page. Update it there, then pull down to read again.</None> : null}
      {data ? (
        <>
          {data.tools.length ? <Field placeholder="Find a tool" value={search} onChangeText={setSearch} autoCapitalize="none" autoCorrect={false} accessibilityLabel="Find a tool" /> : null}
          {data.problems.length ? (
            <Banner tone="warn">
              <Txt size={14} weight={600}>{data.problems.length === 1 ? 'One tool file could not be read' : `${data.problems.length} tool files could not be read`}</Txt>
              {data.problems.map((p) => <Txt key={p.id} size={13} color={t.ink2}>{`${p.id}: ${p.why}`}</Txt>)}
            </Banner>
          ) : null}
          {!data.tools.length ? <None>This yard has no tools. A tool is a folder with a tool.json in the yard's tools folder on the PC.</None> : null}
          {data.tools.length && !groups.length ? <None>No tool matches. Try a shorter word.</None> : null}
          {groups.map((group) => (
            <View key={group.id}>
              <Label>{group.name}</Label>
              <Group>
                {group.tools.map((tool, index) => (
                  <Line key={tool.id} title={tool.name} detail={tool.does} note={[marks(tool), cardNote(tool)].filter(Boolean).join('. ')} noteLines={3}
                    right={tool.running.length ? <Tag text="Running" color={t.info} /> : !tool.runnable ? <Tag text="Not run from here" color={t.ink3} /> : undefined}
                    onPress={() => nav.push({ name: 'tool', id: tool.id })} last={index === group.tools.length - 1} />
                ))}
              </Group>
            </View>
          ))}
          {data.runs.length ? (
            <>
              <Label>Last runs</Label>
              <Group>
                {data.runs.slice(0, 10).map((run, index, shown) => (
                  <Line key={run.id} title={run.name} detail={run.says || undefined} note={`${runLine(run)}, ${ago(run.at)}, by ${run.by}`}
                    right={<Tag text={stateWord(run.state)} color={tone(run.state)} />}
                    onPress={() => nav.push({ name: 'tool', id: run.tool, run: run.id })} last={index === shown.length - 1} />
                ))}
              </Group>
            </>
          ) : null}
        </>
      ) : null}
    </Page>
  );
}

/** One file input: what is picked, and a list of the yard's folders to pick from, read from the PC one folder at a time. */
function FilePick({ connection, input, value, onChange }: { connection: Connection; input: ToolInput; value: string; onChange: (path: string) => void }) {
  const { t } = useLook();
  const [open, setOpen] = useState(false);
  const [listing, setListing] = useState<ToolFiles | null>(null);
  const [error, setError] = useState('');
  const what = input.folder ? 'folder' : 'file';
  const go = useCallback(async (dir: string) => {
    try {
      setListing(await getToolFiles(connection, { dir, accept: input.accept, folder: input.folder }));
      setError('');
    } catch (err) {
      setError((err as Error).message);
    }
  }, [connection, input.accept, input.folder]);
  const picked = value ? pickedWords(value) : null;
  const take = (path: string) => {
    onChange(path);
    setOpen(false);
  };
  return (
    <View style={styles.input}>
      <Txt size={13} weight={600} color={t.ink2}>{input.label}{input.required ? ' (needed)' : ''}</Txt>
      <View style={[cardOf(t), styles.picked]}>
        <View style={kit.flex}>
          {picked ? <Txt size={15} weight={600} numberOfLines={2}>{picked.name}</Txt> : <Txt size={14} color={t.ink3}>{`No ${what} picked`}</Txt>}
          {picked?.where ? <Txt size={12} color={t.ink3} numberOfLines={1}>{`in ${picked.where}`}</Txt> : null}
        </View>
        <Small label={open ? 'Close' : value ? 'Change' : `Pick a ${what}`} onPress={() => { if (!open) go(''); setOpen(!open); }} />
        {value && !input.required && !open ? <Small label="Clear" onPress={() => onChange('')} /> : null}
      </View>
      {input.hint ? <Txt size={12} color={t.ink3}>{input.hint}</Txt> : null}
      {open ? (
        <View style={styles.picker}>
          {error ? <None bad>{error}</None> : null}
          {!listing && !error ? <ActivityIndicator color={t.accent} /> : null}
          {listing ? (
            <>
              <Txt size={12} color={t.ink3}>{listing.at ? `In ${listing.name ?? listing.at}` : 'The yard\'s folders'}{input.accept?.length && !input.folder ? `. Shows ${input.accept.join(', ')} files` : ''}</Txt>
              <Group>
                {listing.up !== null ? <Line title="Up" detail={listing.up ? 'The folder this one is in' : 'The yard\'s folders'} onPress={() => go(listing.up || '')} last={!listing.entries.length && !(input.folder && listing.at)} /> : null}
                {input.folder && listing.at ? <Line title={`Take this folder: ${listing.name ?? ''}`} tone={t.accentText} right={<Small label="Take" onPress={() => take(listing.at)} />} last={!listing.entries.length} /> : null}
                {listing.entries.map((entry, index) => (
                  <Line key={entry.path} title={entry.name} detail={entry.folder ? 'Folder' : entry.size !== undefined ? sizeWords(entry.size) : undefined}
                    onPress={entry.folder ? () => go(entry.path) : undefined}
                    right={!entry.folder ? <Small label="Pick" onPress={() => take(entry.path)} /> : undefined}
                    last={index === listing.entries.length - 1} />
                ))}
              </Group>
              {!listing.entries.length ? <Txt size={13} color={t.ink3}>{input.folder ? 'No folder inside this one.' : 'Nothing to pick in this folder.'}</Txt> : null}
              {listing.cut ? <Txt size={12} color={t.ink3}>The folder holds more than is listed. Open a folder inside it.</Txt> : null}
            </>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function InputField({ connection, input, value, onChange }: { connection: Connection; input: ToolInput; value: string | boolean; onChange: (next: string | boolean) => void }) {
  const { t } = useLook();
  const label = `${input.label}${input.required ? ' (needed)' : ''}`;
  if (input.type === 'toggle') {
    return <Group><Row title={input.label} detail={input.hint || undefined} right={<Toggle label={input.label} value={value === true} onChange={onChange} />} last /></Group>;
  }
  if (input.type === 'file') return <FilePick connection={connection} input={input} value={String(value || '')} onChange={onChange} />;
  if (input.type === 'choice') {
    const options = [...(input.required || input.default !== undefined ? [] : [{ id: '', name: 'Not set' }]), ...(input.options ?? []).map((o) => ({ id: o.value, name: o.label }))];
    return (
      <View style={styles.input}>
        <Txt size={13} weight={600} color={t.ink2}>{label}</Txt>
        <Chips value={String(value || '')} options={options} onChange={onChange} />
        {input.hint ? <Txt size={12} color={t.ink3}>{input.hint}</Txt> : null}
      </View>
    );
  }
  const number = input.type === 'number';
  const range = number ? [input.min !== undefined ? `from ${input.min}` : '', input.max !== undefined ? `to ${input.max}` : ''].filter(Boolean).join(' ') : '';
  return (
    <View style={styles.input}>
      <Field label={label} value={String(value || '')} onChangeText={onChange} tall={Boolean(input.lines)} multiline={Boolean(input.lines)}
        maxLength={number ? 24 : input.max} keyboardType={number ? (input.whole && (input.min ?? 0) >= 0 ? 'number-pad' : 'numbers-and-punctuation') : 'default'}
        autoCapitalize={number ? 'none' : 'sentences'} autoCorrect={!number} />
      {input.hint || range ? <Txt size={12} color={t.ink3}>{[input.hint, range].filter(Boolean).join(number && input.hint ? ', ' : '')}</Txt> : null}
    </View>
  );
}

/** A picture a run made, loaded through the door; tapping it opens or shares the file itself. */
function ResultPicture({ connection, run, result, onOpen }: { connection: Connection; run: string; result: ToolResult; onOpen: () => void }) {
  const { t } = useLook();
  const [source, setSource] = useState<ImageSourcePropType | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    toolPicture(connection, run, result.n).then((found) => {
      if (!current) return;
      if (found) setSource(found);
      else setFailed(true);
    }).catch(() => current && setFailed(true));
    return () => { current = false; };
  }, [connection, run, result.n]);
  return (
    <Pressable accessibilityRole="imagebutton" accessibilityLabel={failed ? `${result.name}, did not load` : `Open ${result.name}`} onPress={onOpen}
      style={[styles.picture, { backgroundColor: t.control, borderColor: t.line }]}>
      {source && !failed ? <Image source={source} style={styles.fill} resizeMode="contain" onError={() => setFailed(true)} /> : failed ? <Txt size={12} color={t.ink2}>Did not load</Txt> : <ActivityIndicator color={t.ink3} />}
    </Pressable>
  );
}

/** What a run made: pictures shown, every file with its size and a way to open it on this phone. */
function Results({ connection, view }: { connection: Connection; view: ToolRun }) {
  const { t } = useLook();
  const act = useAct();
  const { run } = view;
  if (run.state === 'running') return null;
  if (!run.results.length) return run.answer ? null : <Txt size={13} color={t.ink3}>It made no files.</Txt>;
  const open = (result: ToolResult) => act.run(`open-${result.n}`, async () => {
    const uri = await fetchToolFile(connection, run.id, result.n, result.name);
    if (Platform.OS === 'web') {
      window.open(uri, '_blank', 'noopener');
      return;
    }
    const Sharing = require('expo-sharing') as typeof import('expo-sharing');
    if (!(await Sharing.isAvailableAsync())) throw new Error('This phone has nothing to open it with');
    await Sharing.shareAsync(uri, { dialogTitle: result.name });
  }, 'That file did not open');
  const pictures = run.results.filter((r) => r.show === 'picture').slice(0, 12);
  return (
    <View style={styles.results}>
      <Label>{run.results.length === 1 ? 'What it made' : `What it made: ${run.results.length} files`}</Label>
      {pictures.map((result) => <ResultPicture key={result.n} connection={connection} run={run.id} result={result} onOpen={() => open(result)} />)}
      <Group>
        {run.results.map((result, index) => (
          <Line key={result.n} title={result.name} detail={`${sizeWords(result.size)}${result.show === 'video' ? ', video' : result.show === 'sound' ? ', sound' : ''}`}
            right={<Small label={act.busy === `open-${result.n}` ? 'Fetching' : 'Open'} disabled={Boolean(act.busy)} onPress={() => open(result)} />}
            last={index === run.results.length - 1} />
        ))}
      </Group>
      {run.folderShown ? <Txt size={12} color={t.ink3}>{`On the PC in ${run.folderShown}`}</Txt> : null}
    </View>
  );
}

export function ToolScreen({ id, run: opened, connection, nav }: { id: string; run?: string; connection: Connection; nav: Nav }) {
  const { t } = useLook();
  const tone = useTone();
  const act = useAct();
  const { data, error, load } = useLoad(() => getTools(connection), [connection]);
  const tool = data?.tools.find((one) => one.id === id) ?? null;
  const [values, setValues] = useState<ToolValues | null>(null);
  const [problem, setProblem] = useState('');
  const [following, setFollowing] = useState(opened ?? '');
  const [view, setView] = useState<ToolRun | null>(null);
  const [text, setText] = useState('');
  const [lost, setLost] = useState('');

  // The form starts once, from the tool's defaults (or, opened on a run, from what that run was given).
  useEffect(() => {
    if (tool && !values && !opened) setValues(startValues(tool.inputs));
  }, [tool, values, opened]);
  // A tool that was already running when the page opened is followed, so its Stop is here.
  useEffect(() => {
    if (tool && !following && tool.running.length) setFollowing(tool.running[0]);
  }, [tool, following]);

  // Follow one run: what it printed since the last read, until it ends.
  const next = useRef(0);
  useEffect(() => {
    if (!following) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    next.current = 0;
    setText('');
    setView(null);
    setLost('');
    const read = async () => {
      try {
        const got = await getToolRun(connection, following, next.current);
        if (!current) return;
        next.current = got.next;
        setText((had) => tailOf(had, got.text));
        setView(got);
        setLost('');
        if (got.run.state === 'running' || got.more) timer = setTimeout(read, got.more ? 50 : FOLLOW_MS);
        else load();
      } catch (err) {
        if (!current) return;
        setLost((err as Error).message);
        // A run that is gone stays gone; anything else (the network) is tried again.
        if (!/not kept/.test((err as Error).message)) timer = setTimeout(read, 3 * FOLLOW_MS);
      }
    };
    read();
    return () => {
      current = false;
      if (timer) clearTimeout(timer);
    };
  }, [connection, following, load]);
  // Opened on an earlier run: the form shows what that run was given.
  useEffect(() => {
    if (tool && !values && opened && view) setValues(startValues(tool.inputs, view.run.inputs));
  }, [tool, values, opened, view]);

  const running = view?.run.state === 'running';
  const start = () => {
    if (!tool || !values) return;
    const ready = sendValues(tool.inputs, values);
    setProblem(ready.problem);
    if (ready.problem) return;
    act.run('run', async () => {
      const started = await runTool(connection, tool.id, ready.inputs);
      setFollowing(started.run);
    }, 'It did not start');
  };
  const stop = () => act.run('stop', () => stopTool(connection, following), 'It did not stop');
  const earlier = (data?.runs ?? []).filter((one) => one.tool === id && one.id !== following).slice(0, 5);

  return (
    <Page title={tool?.name ?? 'Tool'} note={tool?.does} onBack={nav.back} onRefresh={load} error={error} loading={!data && !error}>
      {data && !tool ? <None bad>This yard has no tool by that name any more.</None> : null}
      {tool ? (
        <>
          <Txt size={13} color={t.ink3}>{[marks(tool), `Stops by itself after ${tool.limit}`].filter(Boolean).join(' · ')}</Txt>
          {tool.note ? <Txt size={13} color={t.ink2}>{tool.note}</Txt> : null}
          {!tool.runnable ? <Note tone={tool.blocked === 'outside' ? 'warn' : 'bad'}>{tool.why}</Note> : null}
          {values ? tool.inputs.map((input) => (
            <InputField key={input.name} connection={connection} input={input} value={values[input.name]} onChange={(value) => { setProblem(''); setValues({ ...values, [input.name]: value }); }} />
          )) : null}
          {problem ? <Note tone="bad">{problem}</Note> : null}
          <View style={styles.acts}>
            <View style={kit.flex}><Button label={running ? 'Running' : following && view ? 'Run again' : 'Run'} onPress={start} busy={act.busy === 'run'} disabled={!tool.runnable || !values || (running && !tool.many)} /></View>
            {running ? <Button label="Stop" kind="danger" onPress={stop} busy={act.busy === 'stop'} /> : null}
          </View>
          {following ? (
            <View style={styles.results}>
              <View style={styles.state}>
                <Label style={kit.flex}>{tool.answer ? 'What it says' : 'What it prints'}</Label>
                {view ? <Tag text={stateWord(view.run.state)} color={tone(view.run.state)} /> : <ActivityIndicator color={t.accent} />}
              </View>
              {view ? <Txt size={12} color={t.ink3}>{`${runLine(lineOf(view.run))}, started ${ago(view.run.at)} by ${view.run.by}${view.run.heavy ? ', through the heavy-job queue' : ''}`}</Txt> : null}
              {view?.run.says ? <Note tone={view.run.state === 'done' ? 'good' : view.run.state === 'stopped' ? 'warn' : 'bad'}>{view.run.says}</Note> : null}
              {lost ? <None bad>{lost}</None> : null}
              <View style={[styles.output, { backgroundColor: t.control, borderColor: t.line, borderRadius: t.r.card }]}>
                <Txt size={12} style={MONO} selectable>{text || (running ? 'Nothing printed yet.' : view ? 'It printed nothing.' : '')}</Txt>
              </View>
              {text.length >= OUTPUT_KEPT ? <Txt size={12} color={t.ink3}>This is the end of it. All of it is in the run's folder on the PC.</Txt> : null}
              {view ? <Results connection={connection} view={view} /> : null}
            </View>
          ) : null}
          {earlier.length ? (
            <>
              <Label>Earlier runs</Label>
              <Group>
                {earlier.map((one, index) => (
                  <Line key={one.id} title={`${stateWord(one.state)}, ${ago(one.at)}`} detail={one.says || undefined} note={`${runLine(one)}, by ${one.by}`}
                    right={<Tag text={stateWord(one.state)} color={tone(one.state)} />} onPress={() => setFollowing(one.id)} last={index === earlier.length - 1} />
                ))}
              </Group>
            </>
          ) : null}
        </>
      ) : null}
    </Page>
  );
}

const styles = StyleSheet.create({
  acts: { alignItems: 'center', flexDirection: 'row', gap: 10 },
  fill: { height: '100%', width: '100%' },
  input: { gap: 6 },
  output: { borderWidth: 1, padding: 12 },
  picked: { alignItems: 'center', flexDirection: 'row', gap: 10, minHeight: 56, paddingHorizontal: 12, paddingVertical: 8 },
  picker: { gap: 8 },
  picture: { alignItems: 'center', aspectRatio: 16 / 10, borderWidth: 1, justifyContent: 'center', overflow: 'hidden', width: '100%' },
  results: { gap: 8 },
  state: { alignItems: 'center', flexDirection: 'row', gap: 8 },
});
