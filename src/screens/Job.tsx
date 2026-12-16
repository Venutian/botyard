import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Linking, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  acceptQuestion, addComment, addJob, Answer, answerQuestion, Connection, saveCardKey, snoozeQuestion, SnoozeChoice, DocRevision, getDocRevisions, getJob, restoreDoc, getJobMore, getSummary, jobAction, JobDetail, JobMore, JobStart, JobSummary, LinkedJob, Priority, Project, Question, QuestionItem, rejectQuestion, setJobPriority,
} from '../api';
import { Crew, handsOf, leadOf, Nav } from '../crew';
import { BotBadge } from '../mascot/BotBadge';
import { Portrait, portraitOf } from '../mascot/look';
import { Theme, useLook } from '../theme/prefs';
import { ask, tell } from '../ui/ask';
import { Icon } from '../ui/Icon';
import { Markdown } from '../ui/Markdown';
import { ProofRow } from '../ui/Proof';
import { clock } from '../ui/time';
import { DESCRIBE } from '../ui/describe';
import { Button, cardOf, Chips, Dot, Field, Group, Label, Segmented, plainField, Sign, Txt, useTap, Words } from '../ui/kit';
import { Small, useAct } from '../ui/form';
import { AlwaysFor } from '../ui/Always';
import { CardFacts, Later } from '../ui/CardFacts';
import { ago, Banner, Line, PageHead, plural, seconds, Tag, tokens } from '../ui/page';
import { firstName, OUTCOME_WORDS, shownRun } from '../runFeed';
import { RunFeed, useRunFeed } from '../ui/RunFeed';
import { RunLine } from './Crew';

const REFRESH_MS = 20_000;

const PRIORITIES = [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }, { id: 'critical', name: 'Critical' }];
const PRIORITY_CHOICES = PRIORITIES as { id: Priority; name: string }[];
const NONE = 'none';

export function NewJobScreen({ connection, crew, nav }: { connection: Connection; crew: Crew; nav: Nav }) {
  const { p, t } = useLook();
  const insets = useSafeAreaInsets();
  const [title, setTitle] = useState('');
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [game, setGame] = useState(NONE);
  const [owner, setOwner] = useState(NONE);
  const [priority, setPriority] = useState('medium');

  useEffect(() => {
    getSummary(connection).then((summary) => setProjects(summary.projects ?? [])).catch(() => undefined);
  }, [connection]);

  const submit = async () => {
    setBusy(true);
    try {
      const job = await addJob(connection, {
        title,
        description: details,
        priority,
        ...(game !== NONE ? { projectId: game } : {}),
        ...(owner !== NONE ? { botId: owner } : {}),
      });
      nav.replace({ name: 'job', id: job.id });
    } catch (err) {
      tell('The job was not added', (err as Error).message);
      setBusy(false);
    }
  };

  const lead = leadOf(crew.bots);
  const bots = handsOf(crew.bots).map((bot) => ({ id: bot.id, name: portraitOf(bot, p.bots[bot.id]).name }));
  return (
    <KeyboardAvoidingView behavior="padding" style={styles.fill}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.page, { paddingTop: insets.top + 8, paddingBottom: insets.bottom + 24 }]}>
        <PageHead title="New job" onBack={nav.back} note={lead ? 'The lead reads this, writes the brief and starts the right sessions. Name a bot to skip the lead.' : 'This studio has no lead to hand work out, so name the bot that should do it.'} />
        <Field label="What needs doing?" value={title} onChangeText={setTitle} maxLength={200} placeholder="Fix the map loading crash" />
        <Field label="Details" value={details} onChangeText={setDetails} multiline tall maxLength={8000} placeholder="Anything the bots should know" />
        {projects.length ? (
          <View style={styles.choice}>
            <Txt size={13} weight={600} color={t.ink2}>Project</Txt>
            <Chips value={game} options={[{ id: NONE, name: 'None' }, ...projects]} onChange={setGame} />
          </View>
        ) : null}
        <View style={styles.choice}>
          <Txt size={13} weight={600} color={t.ink2}>Who starts it</Txt>
          <Chips value={owner} options={lead ? [{ id: NONE, name: 'The lead decides' }, ...bots] : [{ id: NONE, name: 'Nobody yet' }, ...bots]} onChange={setOwner}
            hints={{ [NONE]: lead ? 'The lead reads the job and picks who does it' : 'The job waits until you give it to a bot' }} />
        </View>
        <View style={styles.choice}>
          <Txt size={13} weight={600} color={t.ink2}>Priority</Txt>
          <Segmented value={priority} options={PRIORITIES} onChange={setPriority} />
        </View>
        <Button label={owner === NONE && lead ? 'Send to the lead' : 'Send'} onPress={submit} busy={busy} disabled={!title.trim()} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const STATUS_WORDS: Record<string, string> = { backlog: 'Backlog', todo: 'Queued', in_progress: 'Running', in_review: 'In review', blocked: 'Blocked', done: 'Done', cancelled: 'Cancelled' };
/** The colour a job's state is named by: green working or done, blue being checked, red blocked, grey waiting its turn. */
export const statusColor = (status: string, t: Theme) => (status === 'in_progress' || status === 'done' ? t.good : status === 'in_review' ? t.info : status === 'blocked' ? t.bad : t.ink3);

/** A card that waits for the owner's own answer: a card with the owner's yellow on its edge. */
const yoursCard = (t: Theme) => [cardOf(t), styles.question, { borderColor: t.yoursLine, borderLeftColor: t.go, borderLeftWidth: 3 }];

/** Set a card aside, or bring it back: shown on every waiting card that has a way to do it. */
type Snooze = { onSnooze?: (choice: SnoozeChoice) => void };

export function ChoiceCard({ question, onAnswer, busy, onSnooze }: { question: Extract<Question, { kind: 'choice' }>; onAnswer: (answers: Answer[]) => void; busy: boolean } & Snooze) {
  const { t, font } = useLook();
  const tap = useTap();
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  // The owner's own answer, typed in Other; it replaces a one-choice pick.
  const [other, setOther] = useState<Record<string, string>>({});
  const toggle = (item: QuestionItem, option: string) => {
    tap();
    setPicked((current) => {
      const now = current[item.id] ?? [];
      const next = item.multiple ? (now.includes(option) ? now.filter((id) => id !== option) : [...now, option]) : [option];
      return { ...current, [item.id]: next };
    });
  };
  const ready = question.items.every((item) => !item.required || picked[item.id]?.length || other[item.id]?.trim());
  const answers = (): Answer[] => question.items.map((item) => {
    const text = other[item.id]?.trim() ?? '';
    return { questionId: item.id, optionIds: text && !item.multiple ? [] : picked[item.id] ?? [], ...(text ? { otherText: text } : {}) };
  });
  return (
    <View style={yoursCard(t)}>
      <View style={styles.kicker}><Tag text="Question for you" color={t.go} /></View>
      <Sign size={18}>{question.title}</Sign>
      <CardFacts facts={question.facts} must={question.must} />
      {question.items.map((item) => (
        <View key={item.id} style={styles.choice}>
          {item.prompt !== question.title ? <Txt size={14} color={t.ink2}>{item.prompt}</Txt> : null}
          {item.options.map((option) => {
            const active = Boolean(picked[item.id]?.includes(option.id));
            return (
              <Pressable
                key={option.id}
                accessibilityRole={item.multiple ? 'checkbox' : 'radio'}
                accessibilityState={{ checked: active }}
                onPress={() => toggle(item, option.id)}
                style={[styles.option, { backgroundColor: active ? t.accentSoft : t.app, borderColor: active ? t.accent : t.line, borderRadius: t.r.button }]}
              >
                <View style={[styles.mark, item.multiple ? styles.square : styles.round, { borderColor: active ? t.accent : t.edge, backgroundColor: active ? t.accent : 'transparent' }]}>
                  {active ? <Icon name="check" size={12} color={t.accentInk} weight={3.4} /> : null}
                </View>
                <View style={styles.flex}>
                  <Txt size={15} weight={600}>{option.label}</Txt>
                  {option.hint ? <Txt size={13} color={t.ink2}>{option.hint}</Txt> : null}
                </View>
              </Pressable>
            );
          })}
          <TextInput
            value={other[item.id] ?? ''}
            onChangeText={(value) => setOther((current) => ({ ...current, [item.id]: value }))}
            multiline
            maxLength={4000}
            accessibilityLabel={item.options.length ? 'Other answer' : 'Your answer'}
            placeholder={item.options.length ? 'Other: none of these? Write your own answer' : 'Write your answer'}
            placeholderTextColor={t.ink3}
            style={[styles.other, plainField, font(400), { backgroundColor: t.card, borderRadius: t.r.field, color: t.ink, borderColor: other[item.id]?.trim() ? t.accent : t.edge }]}
          />
        </View>
      ))}
      <Button label="Send answer" busy={busy} disabled={!ready} onPress={() => onAnswer(answers())} />
      {onSnooze ? <Later until={question.snoozedUntil} busy={busy} onSnooze={onSnooze} /> : null}
    </View>
  );
}

export function ConfirmCard({ question, onAccept, onReject, busy, onReview, onSnooze }: { question: Extract<Question, { kind: 'confirm' }>; onAccept: () => void; onReject: () => void; busy: boolean; onReview?: () => void } & Snooze) {
  const { t } = useLook();
  return (
    <View style={yoursCard(t)}>
      <View style={styles.kicker}><Tag text="Needs your yes or no" color={t.go} /></View>
      <Sign size={18}>{question.title}</Sign>
      {question.prompt ? <Txt size={14} color={t.ink2}>{question.prompt}</Txt> : null}
      <CardFacts facts={question.facts} must={question.must} />
      {question.reviewTrip && onReview ? <Button label="Look at the change first" kind="quiet" onPress={onReview} /> : null}
      <View style={styles.pair}>
        <View style={styles.flex}><Button label={question.accept} onPress={onAccept} busy={busy} /></View>
        <View style={styles.flex}><Button label={question.reject} kind="danger" onPress={onReject} busy={busy} /></View>
      </View>
      <Txt size={13} color={t.ink2}>{DESCRIBE.gate.confirm}</Txt>
      {onSnooze ? <Later until={question.snoozedUntil} busy={busy} onSnooze={onSnooze} /> : null}
    </View>
  );
}

/**
 * A bot asks for a key (an API key). The key is typed hidden, sent once to the PC, which saves it as
 * `keys/<name>.key` readable by the owner alone, and is never put back on the screen. It is not sent through
 * the outside link (api.ts, saveCardKey): the card then says why. `onSave` sends it and gives back the file.
 */
type KeyAsk = { question: Extract<Question, { kind: 'secret' }>; onSave: (key: string) => Promise<{ file: string; replaced: boolean }>; onReject: () => void; busy: boolean; /** The no's words; the tray holds a no. */ noLabel?: string } & Snooze;

export function KeyCard(props: KeyAsk) {
  const { t } = useLook();
  return (
    <View style={yoursCard(t)}>
      <View style={styles.kicker}><Tag text="Needs a key" color={t.go} /></View>
      <KeyForm {...props} />
    </View>
  );
}

/** The inside of a key card, also used by the tray, where a key is saved at once and never held. */
export function KeyForm({ question, onSave, onReject, busy, onSnooze, noLabel = 'No' }: KeyAsk) {
  const { t } = useLook();
  const [key, setKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [said, setSaid] = useState<{ good: boolean; words: string } | null>(null);
  const file = `keys/${question.name || 'key'}.key`;
  const save = async () => {
    // The key leaves the screen before the request starts, and is never put back.
    const secret = key.trim();
    setKey('');
    setSaving(true);
    setSaid(null);
    try {
      const out = await onSave(secret);
      setSaid({ good: true, words: `Key saved${out.file ? ` to ${out.file}` : ''}${out.replaced ? ', in place of the one before' : ''}.` });
    } catch (err) {
      setSaid({ good: false, words: (err as Error).message });
    }
    setSaving(false);
  };
  return (
    <>
      <Sign size={18}>{question.title}</Sign>
      {question.prompt ? <Txt size={14} color={t.ink2}>{question.prompt}</Txt> : null}
      <CardFacts facts={question.facts} must={question.must} />
      {/^https?:\/\//i.test(question.url || '') ? (
        <Pressable accessibilityRole="link" onPress={() => Linking.openURL(question.url).catch(() => tell('That page did not open', question.url))} style={({ pressed }) => [styles.link, pressed && styles.pressed]}>
          <Txt size={14} weight={600} color={t.accentText}>Where to get it</Txt>
        </Pressable>
      ) : null}
      <Field label="The key" value={key} onChangeText={setKey} secureTextEntry maxLength={16000} autoCapitalize="none" autoCorrect={false} spellCheck={false} autoComplete="off" textContentType="none" importantForAutofill="no" placeholder="Paste it here" />
      <Txt size={13} color={t.ink2}>{`Saved to ${file} on the computer, readable by you alone. It never goes into a chat or a job.`}</Txt>
      {said ? <Txt size={14} weight={600} color={said.good ? t.good : t.bad} accessibilityLiveRegion="polite">{said.words}</Txt> : null}
      <View style={styles.pair}>
        <View style={styles.flex}><Button label="Save key" onPress={save} busy={saving} disabled={busy || key.trim().length < 8} /></View>
        <View style={styles.flex}><Button label={noLabel} kind="danger" onPress={onReject} busy={busy} disabled={saving} /></View>
      </View>
      {onSnooze ? <Later until={question.snoozedUntil} busy={busy} onSnooze={onSnooze} /> : null}
    </>
  );
}

function Linked({ jobs, nav }: { jobs: LinkedJob[]; nav: Nav }) {
  const { t } = useLook();
  return (
    <Group>
      {jobs.map((job, index) => (
        <Line key={job.id} title={job.title} note={job.ref} last={index === jobs.length - 1} onPress={() => nav.push({ name: 'job', id: job.id })}
          right={<Tag text={job.state} color={statusColor(job.status, t)} />} />
      ))}
    </Group>
  );
}

/** A document a bot wrote on the job, shut until opened: they run long. Its earlier versions can be restored. */
function Doc({ doc, job, connection, onRestored }: { doc: JobMore['documents'][number]; job: string; connection: Connection; onRestored: () => void }) {
  const { t } = useLook();
  const [open, setOpen] = useState(false);
  const [versions, setVersions] = useState<DocRevision[] | null>(null);
  const [showing, setShowing] = useState(false);
  const [trouble, setTrouble] = useState('');
  const { busy, run } = useAct();

  const read = async () => {
    try {
      setVersions((await getDocRevisions(connection, job, doc.key)).revisions);
      setTrouble('');
    } catch (err) {
      setTrouble((err as Error).message);
    }
  };
  const toggle = () => {
    setShowing(!showing);
    if (!showing) read();
  };
  const restore = (v: DocRevision) => ask(`Restore version ${v.number} of \u201c${doc.title}\u201d?`, 'It is saved as a new version; nothing is lost.', 'Restore', () => {
    run(v.id, async () => {
      await restoreDoc(connection, job, doc.key, v.id);
      onRestored();
      await read();
    }, 'That version was not restored');
  });
  const earlier = versions?.filter((v) => v.number !== doc.revision) ?? [];

  return (
    <View style={[cardOf(t), styles.doc]}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={styles.docHead}>
        <View style={styles.flex}>
          <Txt size={15} weight={600}>{doc.title}</Txt>
          <Txt size={12} color={t.ink3}>{`Version ${doc.revision}, by ${doc.by}`}</Txt>
        </View>
        <Icon name={open ? 'up' : 'down'} size={18} color={t.ink3} />
      </Pressable>
      {open ? <Markdown text={doc.body} ink={t.ink} size={14} /> : null}
      {open && doc.trimmed ? <Txt size={12} color={t.ink3}>The rest is on the PC.</Txt> : null}
      {open ? (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: showing }} onPress={toggle} style={({ pressed }) => [styles.versionsHead, { borderTopColor: t.line }, pressed && styles.pressed]}>
          <Txt size={14} weight={600} color={t.accentText}>{showing ? 'Hide earlier versions' : 'Earlier versions'}</Txt>
        </Pressable>
      ) : null}
      {open && showing ? (
        trouble ? <Txt size={13} color={t.bad}>{trouble}</Txt>
          : !versions ? <ActivityIndicator color={t.accent} />
            : earlier.length ? earlier.map((v) => (
              <View key={v.id} style={styles.version}>
                <View style={styles.flex}>
                  <Txt size={14} weight={600}>{`Version ${v.number}`}</Txt>
                  <Txt size={12} color={t.ink3} numberOfLines={2}>{[v.by, ago(v.at), v.note].filter(Boolean).join(', ')}</Txt>
                </View>
                <Small label="Restore" disabled={Boolean(busy)} onPress={() => restore(v)} />
              </View>
            )) : <Txt size={13} color={t.ink2}>This is its only version. Each change a bot saves is kept here.</Txt>
      ) : null}
    </View>
  );
}

/** What the PC's job page has beyond the phone's first read: where it sits, documents, runs and cost. */
function JobExtras({ more, nav, job, connection, onChange, face }: { more: JobMore; nav: Nav; job: string; connection: Connection; onChange: () => void; face: (name?: string) => Portrait | null }) {
  const { t } = useLook();
  return (
    <>
      {more.parent ? (<><Label>Part of</Label><Linked jobs={[more.parent]} nav={nav} /></>) : null}
      {more.children.length ? (<><Label>{`Sub-jobs, ${more.children.filter((c) => c.status === 'done').length} of ${more.children.length} done`}</Label><Linked jobs={more.children} nav={nav} /></>) : null}
      {more.blocks.length ? (<><Label>Holds up</Label><Linked jobs={more.blocks} nav={nav} /></>) : null}
      {more.documents.length ? (<><Label>Documents</Label>{more.documents.map((doc) => <Doc key={doc.key} doc={doc} job={job} connection={connection} onRestored={onChange} />)}</>) : null}
      {more.files.length || more.products.length ? (
        <>
          <Label>Files</Label>
          <Group>
            {more.products.map((w, index) => <Line key={w.id} title={w.title} detail={w.summary || undefined} last={!more.files.length && index === more.products.length - 1} onPress={() => Linking.openURL(w.url)} />)}
            {more.files.map((f, index) => <Line key={f.id} title={f.name} note={`${f.kind}, ${Math.max(1, Math.round(f.size / 1024))} KB`} last={index === more.files.length - 1} />)}
          </Group>
        </>
      ) : null}
      {more.runs.length ? (
        <>
          <Label>{`Runs, ${more.runs.filter((r) => r.failed).length} failed`}</Label>
          <Group>
            {more.runs.map((run, index) => <RunLine key={run.id} run={run} showBot who={face(run.bot)} last={index === more.runs.length - 1} onOpen={() => nav.push({ name: 'run', id: run.id })} />)}
          </Group>
        </>
      ) : null}
      {more.cost && (more.cost.tokens || more.cost.runs) ? (
        <Txt size={13} color={t.ink3}>{['Used', `${tokens(more.cost.tokens)} tokens`, more.cost.cached ? `${tokens(more.cost.cached)} cached` : '', plural(more.cost.runs, 'run'), seconds(more.cost.seconds), more.cost.cents ? `$${(more.cost.cents / 100).toFixed(2)}` : '', more.cost.list?.text ?? '', more.cost.withSubJobs ? 'with its sub-jobs' : ''].filter(Boolean).join(', ').replace('Used, ', 'Used ')}</Txt>
      ) : null}
    </>
  );
}

/**
 * The top of a job: what was done and where it stands, in one or two plain sentences; what the job waits on, in
 * the owner's yellow when there is something; then how its outcome was judged, and who wrote the words and when.
 */
/**
 * An open job's start order: where a waiting run stands in line and why, what starts before it and why each does,
 * and its priority as one control. The order and the words are the engine's (studio/server/engine/start-line.mjs);
 * nothing is worked out here. A job that runs has no place: then this is its priority alone.
 */
function StartOrder({ start, priority, busy, nav, onPriority }: { start: JobStart | null; priority: Priority; busy: boolean; nav: Nav; onPriority: (next: Priority) => void }) {
  const { t } = useLook();
  const first = [...(start?.busy ?? []).map((j) => ({ ...j, why: `${firstName(start?.bot ?? '') || 'Its bot'} is on it now` })), ...(start?.ahead ?? [])];
  return (
    <View accessibilityLabel={start ? 'Start order' : 'Priority'} style={[cardOf(t), styles.summary]}>
      <Txt size={12} weight={600} color={t.ink2} accessibilityRole="header">{start ? 'Start order' : 'Priority'}</Txt>
      {start ? (
        <>
          <Txt size={16} weight={600}>{start.head}</Txt>
          <Txt size={14} color={t.ink2}>{start.why}</Txt>
        </>
      ) : null}
      {start && first.length ? (
        <>
          <Txt size={13} weight={600} color={t.ink2}>Ahead of it</Txt>
          <Group>
            {first.map((j, index) => (
              <Line key={`${j.jobId}:${index}`} title={j.title} note={j.ref} detail={j.why} last={index === first.length - 1} onPress={() => nav.push({ name: 'job', id: j.jobId })} />
            ))}
          </Group>
          {start.moreAhead ? <Txt size={13} color={t.ink2}>{`and ${start.moreAhead} more`}</Txt> : null}
        </>
      ) : null}
      <View pointerEvents={busy ? 'none' : 'auto'} style={busy ? styles.dimmed : null}>
        <Segmented value={priority} options={PRIORITY_CHOICES} onChange={onPriority} />
      </View>
      <Txt size={13} color={t.ink2}>{start?.rankNote || 'Priority decides which job starts first when runs wait.'}</Txt>
    </View>
  );
}

function SummaryCard({ summary, started, face }: { summary: JobSummary; /** A bot has run on the job. */ started: boolean; face: (name?: string) => Portrait | null }) {
  const { t } = useLook();
  const outcome = summary.outcome ? OUTCOME_WORDS[summary.outcome] : null;
  const who = summary.from ? face(summary.from) : null;
  return (
    <View accessibilityLabel="Summary" style={[cardOf(t), styles.summary, summary.waiting ? { borderColor: t.yoursLine, borderLeftColor: t.go, borderLeftWidth: 3 } : null]}>
      <Txt size={12} weight={600} color={t.ink2} accessibilityRole="header">Summary</Txt>
      {summary.text
        ? <Txt size={16} selectable style={styles.summaryText}>{summary.text}</Txt>
        : <Txt size={14} color={t.ink2}>{started ? 'Nothing has been reported on this job yet.' : 'No bot has started on this job yet.'}</Txt>}
      {summary.waiting ? (
        <View style={[styles.waits, { backgroundColor: t.yours, borderRadius: t.r.button }]}>
          <View style={styles.waitsDot}><Dot color={t.go} /></View>
          <Txt size={14} weight={600} color={t.yoursInk} style={styles.flex}>{summary.waiting}</Txt>
        </View>
      ) : null}
      {summary.text || outcome ? (
        <View style={styles.summaryMeta}>
          {outcome ? <Tag text={outcome.words} color={outcome.tone === 'good' ? t.good : outcome.tone === 'bad' ? t.bad : t.ink2} /> : null}
          {summary.text ? (
            <View style={styles.summaryFrom}>
              {who ? <BotBadge who={who} size={18} tag={false} /> : null}
              <Txt size={12} color={t.ink2}>{[summary.from || 'A bot', summary.at ? ago(summary.at) : ''].filter(Boolean).join(', ')}</Txt>
            </View>
          ) : null}
          {summary.text && !summary.written ? <Txt size={12} color={t.ink3}>From the start of its last report</Txt> : null}
        </View>
      ) : null}
    </View>
  );
}

/** The steps of a run a job shows before "Show the earlier steps": where the run has got to, not its whole history. */
const SHOWN_STEPS = 30;

export function JobScreen({ id, connection, crew, nav }: { id: string; connection: Connection; crew: Crew; nav: Nav }) {
  const { p, t } = useLook();
  const insets = useSafeAreaInsets();
  const tap = useTap();
  const [job, setJob] = useState<JobDetail | null>(null);
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [acting, setActing] = useState(false);
  // A key saved on a key card: the card is gone once the job is read again, so the page says it was saved.
  const [keySaved, setKeySaved] = useState('');
  const [more, setMore] = useState<JobMore | null>(null);

  const load = useCallback(async () => {
    try {
      setJob(await getJob(connection, id));
      setError('');
    } catch (err) {
      setError((err as Error).message);
    }
  }, [connection, id]);
  // The rest of the page changes slowly and costs the engine a dozen reads: once on opening, and after each change.
  const loadMore = useCallback(() => getJobMore(connection, id).then(setMore).catch(() => undefined), [connection, id]);
  useEffect(() => {
    loadMore();
  }, [loadMore]);

  useEffect(() => {
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  const send = async () => {
    setBusy(true);
    try {
      await addComment(connection, id, text);
      setText('');
      await load();
    } catch (err) {
      tell('The comment was not sent', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const act = async (work: () => Promise<unknown>) => {
    setActing(true);
    try {
      await work();
      tap('done');
      await load();
      loadMore();
    } catch (err) {
      tell('That did not work', (err as Error).message);
    } finally {
      setActing(false);
    }
  };

  const confirm = (title: string, message: string, label: string, work: () => Promise<unknown>) => ask(title, message, label, () => act(work), 'Keep going');

  // Whose the job is, and whose each run was, drawn in the bot's own paint, the same colour the PC shows it in.
  const faceOf = (name?: string) => {
    if (!name) return null;
    const bot = crew.bots?.find((b) => b.name === name);
    return portraitOf(bot ?? { name }, bot ? p.bots[bot.id] : undefined);
  };
  const jobBot = job?.bot ? faceOf(job.bot) : null;

  // The run whose steps are read out: the one going on this job, else its newest. A run that starts or ends
  // changes the summary and the list of runs, so the rest of the page is read again then.
  const runNow = `${job?.run?.id ?? ''}:${job?.run?.live ? 'live' : ''}`;
  const sawRun = useRef('');
  useEffect(() => {
    if (!job) return;
    if (sawRun.current && sawRun.current !== runNow) loadMore();
    sawRun.current = runNow;
  }, [job, runNow, loadMore]);
  const shown = more ? shownRun(more.runs) : null;
  const feed = useRunFeed(connection, shown?.run.id ?? '', shown?.live ?? false, () => { load(); loadMore(); });
  // An older door sends no steps: then the screen is as it was, with its line that says a bot is at work.
  const steps = shown && feed.run?.feed ? feed.run.feed : null;
  const stop = () => confirm('Stop this run?', 'The job stays open. Comment on it to start it again.', 'Stop', () => jobAction(connection, id, 'stop'));

  const closed = job?.status === 'done' || job?.status === 'cancelled';
  // A job whose last run found no free model is not working: it waits, Botyard asks again, and Retry now asks at once.
  const waitsModel = !closed && !job?.run?.live && job?.waits?.for === 'model';
  const mayRetry = waitsModel && Boolean(job?.waits?.retryAt || job?.waits?.retry === 'manual');
  const statusWord = job ? (waitsModel ? 'Waiting for a free model' : STATUS_WORDS[job.status] ?? job.status) : '';
  return (
    <KeyboardAvoidingView behavior="padding" style={styles.fill}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.page, { paddingTop: insets.top + 8, paddingBottom: insets.bottom + 24 }]}>
        {!job ? (
          <>
            <PageHead title="Job" onBack={nav.back} />
            {error ? <Txt color={t.bad}>{error}</Txt> : <ActivityIndicator color={t.accent} />}
          </>
        ) : (
          <>
            {/* What it is: its code and title, where it stands in a word, and whose it is. */}
            <PageHead title={job.title} onBack={nav.back}>
              <View style={styles.head}>
                <Tag text={statusWord} color={waitsModel ? t.ink3 : statusColor(job.status, t)} />
                <Txt size={13} color={t.ink2} style={styles.shrink} numberOfLines={1}>{[job.ref, job.project].filter(Boolean).join(', ')}</Txt>
              </View>
              {jobBot ? (
                <View style={styles.head}>
                  <BotBadge who={jobBot} size={22} tag={false} />
                  <Txt size={13} weight={600} color={t.ink2} numberOfLines={1} style={styles.flex}>{jobBot.name}</Txt>
                </View>
              ) : null}
            </PageHead>
            {/* What was done and where it stands, in the bot's own sentence or two; then what waits for the owner. */}
            {more?.summary ? <SummaryCard summary={more.summary} started={more.runs.length > 0} face={faceOf} /> : null}
            {/* Its place in the line of waiting runs and its priority, one tap to change. An older door sends neither. */}
            {more?.priority && !closed ? (
              <StartOrder start={more.start} priority={more.priority} busy={acting} nav={nav}
                onPriority={(next) => { if (next !== more.priority) act(() => setJobPriority(connection, id, next)); }} />
            ) : null}
            <Words words={[statusWord]} />

            {more?.blockedBy.length ? (
              <>
                <Txt size={13} weight={600} color={t.bad}>Waiting on</Txt>
                <Linked jobs={more.blockedBy} nav={nav} />
              </>
            ) : null}

            {job.run?.live && !steps ? (
              <View style={[cardOf(t), styles.banner]}>
                <Dot color={t.goodPaint} />
                <View style={styles.flex}>
                  <Txt size={15} weight={600}>{job.run.bot || 'A bot'} is working on this</Txt>
                </View>
                <Button label="Stop" kind="danger" hint={DESCRIBE.act['Stop the run']} busy={acting} onPress={stop} />
              </View>
            ) : null}
            {mayRetry && job?.waits ? (
              <Banner tone="plain">
                <Txt size={14}>{job.waits.retry === 'manual' ? 'No free model answered after several tries, so Botyard stopped asking. Press Retry now to ask again.' : `Botyard asks again by itself from ${job.waits.retryAt?.slice(11, 16)} UTC. Press Retry now to ask at once.`}</Txt>
                <Button label="Retry now" kind="quiet" icon="reset" busy={acting} onPress={() => act(() => jobAction(connection, id, 'retry'))} />
              </Banner>
            ) : null}
            {job.run?.why && !waitsModel ? (
              <Banner tone="bad">
                <Txt size={13} weight={700} color={t.bad}>The last run failed</Txt>
                <Txt size={14} selectable>{job.run.why}</Txt>
              </Banner>
            ) : null}
            {job.run?.detail?.length ? (
              <Banner tone="warn">
                <Txt size={13} weight={700}>Why no free model answered</Txt>
                {job.run.detail.map((line, i) => <Txt key={i} size={13} selectable>{line}</Txt>)}
              </Banner>
            ) : null}
            {job.run && !job.run.live && job.run.status === 'cancelled' && !closed ? <Txt size={14} color={t.ink2}>Stopped. Comment below to start it again.</Txt> : null}

            {keySaved ? <Banner tone="good"><Txt size={14} weight={600}>{keySaved}</Txt></Banner> : null}
            {job.questions.map((question) => (
              <Fragment key={question.id}>
                {question.kind === 'choice' ? (
                  <ChoiceCard question={question} busy={acting} onAnswer={(answers) => act(() => answerQuestion(connection, id, question.id, answers))} onSnooze={(choice) => act(() => snoozeQuestion(connection, id, question.id, choice))} />
                ) : question.kind === 'secret' ? (
                  <KeyCard question={question} busy={acting} onReject={() => act(() => rejectQuestion(connection, id, question.id))} onSnooze={(choice) => act(() => snoozeQuestion(connection, id, question.id, choice))}
                    onSave={async (key) => { const out = await saveCardKey(connection, id, question.id, key); setKeySaved(`Key saved to ${out.file}${out.replaced ? ', in place of the one before' : ''}.`); act(async () => undefined); return out; }} />
                ) : (
                  <ConfirmCard question={question} busy={acting} onAccept={() => act(() => acceptQuestion(connection, id, question.id))} onReject={() => act(() => rejectQuestion(connection, id, question.id))} onReview={question.reviewTrip ? () => nav.push({ name: 'tripReview', id: question.reviewTrip as string }) : undefined} onSnooze={(choice) => act(() => snoozeQuestion(connection, id, question.id, choice))} />
                )}
                {/* "Always for this kind": the answer saved as a standing rule, after a look at what it would have answered. */}
                <AlwaysFor question={question} connection={connection} jobId={id} busy={acting} onSaved={() => act(async () => undefined)} />
              </Fragment>
            ))}

            {/* The run itself, step by step, like a session with the bot: what it is doing now, or did in its last run. */}
            {shown && steps ? (
              <>
                <View style={styles.feedHead}>
                  <Sign size={17} accessibilityRole="header" style={styles.flex}>{feed.live ? `What ${firstName(shown.run.bot)} is doing now` : `What ${firstName(shown.run.bot)} did in its last run`}</Sign>
                  {job.run?.live ? <Small label="Stop" danger disabled={acting} onPress={stop} /> : null}
                </View>
                <RunFeed feed={steps} live={feed.live} trimmed={Boolean(feed.run?.feedTrimmed)} keep={SHOWN_STEPS} />
                <Pressable accessibilityRole="button" onPress={() => nav.push({ name: 'run', id: shown.run.id })} style={({ pressed }) => [styles.wholeRun, pressed && styles.pressed]}>
                  <Txt size={13} weight={600} color={t.accentText}>Open the whole run</Txt>
                  <Icon name="chevron" size={14} color={t.accentText} />
                </Pressable>
              </>
            ) : null}

            {job.previews.map((preview) => (preview.ok ? (
              <View key={preview.name} style={[cardOf(t), styles.play]}>
                <View style={styles.flex}>
                  <Txt size={15} weight={600}>{preview.name} is ready</Txt>
                  <Txt size={13} color={preview.errors ? t.warn : t.ink2}>
                    {preview.errors ? `Loaded with ${preview.errors} script error${preview.errors === 1 ? '' : 's'}` : `Built ${clock(preview.builtAt)} from ${preview.commit}`}
                  </Txt>
                </View>
                <Button label="Play" kind="quiet" onPress={() => Linking.openURL(preview.url)} />
              </View>
            ) : (
              <Banner key={preview.name} tone="bad">
                <Txt size={13} weight={700} color={t.bad}>The {preview.name} build failed</Txt>
                {preview.note ? <Txt size={13} selectable numberOfLines={8} color={t.ink2}>{preview.note}</Txt> : null}
              </Banner>
            )))}

            {job.proof.length ? (
              <>
                <Label>Proof</Label>
                <ProofRow connection={connection} proof={job.proof} />
              </>
            ) : null}

            {job.changes?.files ? (
              <Pressable accessibilityRole="button" onPress={() => nav.push({ name: 'changes', id })} style={({ pressed }) => [cardOf(t), styles.play, pressed && { backgroundColor: t.control }]}>
                <View style={styles.flex}>
                  <Txt size={15} weight={600}>Code changes</Txt>
                  <Txt size={13} color={t.ink2}>{job.changes.files} file{job.changes.files === 1 ? '' : 's'}, <Txt size={13} color={t.good}>+{job.changes.added}</Txt> <Txt size={13} color={t.bad}>-{job.changes.removed}</Txt></Txt>
                </View>
                <Icon name="chevron" size={18} color={t.ink3} />
              </Pressable>
            ) : null}

            {job.description ? (
              <>
                <Label>The brief</Label>
                <View style={[cardOf(t), styles.brief]}><Markdown text={job.description} ink={t.ink} size={15} /></View>
              </>
            ) : null}
            {more ? <JobExtras more={more} nav={nav} job={id} connection={connection} onChange={loadMore} face={faceOf} /> : null}
            <Label>Updates</Label>
            {job.comments.length === 0 ? <Txt size={14} color={t.ink2}>No updates yet.</Txt> : null}
            {job.comments.map((comment) => {
              const bot = crew.bots?.find((b) => b.name === comment.from);
              const who = portraitOf(bot ?? { name: comment.from }, bot ? p.bots[bot.id] : undefined);
              return (
                <View key={comment.id} style={styles.update}>
                  <BotBadge who={who} size={28} tag={false} />
                  <View style={styles.updateText}>
                    <Txt size={13} weight={600}>{who.name}</Txt>
                    <View style={[cardOf(t), styles.updateBody]}>
                      <Markdown text={comment.text} ink={t.ink} size={15} />
                    </View>
                  </View>
                </View>
              );
            })}
            <Field label="Reply to the bots" value={text} onChangeText={setText} multiline tall maxLength={8000} placeholder="Answer a question or change the plan" />
            <Button label="Send" onPress={send} busy={busy} disabled={!text.trim()} />
            <View style={styles.rule} />
            <Button label="Review: mark what to change" kind="quiet" icon="pin" hint={DESCRIBE.act['Mark exact places']} onPress={() => nav.push({ name: 'review', job: id })} />
            <Button label="Reviews kept" kind="quiet" icon="clock" hint={DESCRIBE.act['Reviews kept']} onPress={() => nav.push({ name: 'reviews', job: id, title: job.ref })} />
            {closed ? (
              <Button label="Reopen this job" kind="quiet" icon="reset" hint={DESCRIBE.act.Reopen} busy={acting} onPress={() => act(() => jobAction(connection, id, 'reopen'))} />
            ) : (
              <Button label="Cancel this job" kind="danger" hint={DESCRIBE.act['Cancel the job']} busy={acting} onPress={() => confirm('Cancel this job?', 'You can reopen it later.', 'Cancel job', () => jobAction(connection, id, 'cancel'))} />
            )}
          </>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  other: { borderWidth: 1, fontSize: 15, minHeight: 44, paddingHorizontal: 12, paddingVertical: 10, textAlignVertical: 'top' },
  fill: { flex: 1 },
  page: { gap: 10, paddingHorizontal: 16 },
  update: { alignItems: 'flex-start', flexDirection: 'row', gap: 10 },
  updateText: { flex: 1, gap: 4, minWidth: 0 },
  head: { alignItems: 'center', flexDirection: 'row', gap: 8, marginTop: 3 },
  shrink: { flexShrink: 1 },
  updateBody: { borderTopLeftRadius: 4, paddingHorizontal: 12, paddingVertical: 10 },
  brief: { paddingHorizontal: 14, paddingVertical: 12 },
  flex: { flex: 1 },
  play: { alignItems: 'center', flexDirection: 'row', gap: 12, minHeight: 60, paddingHorizontal: 14, paddingVertical: 10 },
  pressed: { opacity: 0.7 },
  choice: { gap: 8 },
  pair: { flexDirection: 'row', gap: 10 },
  banner: { alignItems: 'center', flexDirection: 'row', gap: 10, paddingHorizontal: 14, paddingVertical: 10 },
  question: { gap: 10, padding: 14 },
  link: { alignSelf: 'flex-start', justifyContent: 'center', minHeight: 44 },
  kicker: { alignItems: 'flex-start' },
  doc: { gap: 8, paddingHorizontal: 14, paddingVertical: 8 },
  docHead: { alignItems: 'center', flexDirection: 'row', gap: 10, minHeight: 44 },
  versionsHead: { borderTopWidth: 1, justifyContent: 'center', minHeight: 44, paddingTop: 6 },
  version: { alignItems: 'center', flexDirection: 'row', gap: 10, minHeight: 44 },
  option: { alignItems: 'flex-start', borderWidth: 1, flexDirection: 'row', gap: 10, minHeight: 44, paddingHorizontal: 12, paddingVertical: 10 },
  mark: { alignItems: 'center', borderWidth: 1.5, height: 20, justifyContent: 'center', marginTop: 1, width: 20 },
  round: { borderRadius: 10 },
  square: { borderRadius: 5 },
  rule: { height: 6 },
  summary: { gap: 8, paddingHorizontal: 14, paddingVertical: 12 },
  dimmed: { opacity: 0.6 },
  summaryText: { lineHeight: 24 },
  waits: { alignItems: 'flex-start', flexDirection: 'row', gap: 8, paddingHorizontal: 10, paddingVertical: 8 },
  waitsDot: { marginTop: 6 },
  summaryMeta: { alignItems: 'center', columnGap: 10, flexDirection: 'row', flexWrap: 'wrap', rowGap: 4 },
  summaryFrom: { alignItems: 'center', flexDirection: 'row', gap: 6 },
  feedHead: { alignItems: 'center', flexDirection: 'row', gap: 10, marginTop: 14 },
  wholeRun: { alignItems: 'center', alignSelf: 'flex-start', flexDirection: 'row', gap: 4, minHeight: 36 },
});
