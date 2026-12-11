/** One routine: what it does and who runs it, when it runs (the same plain choices as adding one), its webhooks, its last runs, and removing it. */
import { useEffect, useState } from 'react';
import { Share, StyleSheet, View } from 'react-native';
import { addWebhook, Connection, editRoutine, getRoutine, getSummary, Plan, Project, removeWebhook, routineAction, setRoutineSchedule, setWebhook, Webhook, WebhookMade } from '../api';
import { Crew, Nav } from '../crew';
import { portraitOf } from '../mascot/look';
import { useLook } from '../theme/prefs';
import { ask } from '../ui/ask';
import { MONO, planProblem, timezone, useAct, useLeaveGuard, WhenPicker } from '../ui/form';
import { DESCRIBE } from '../ui/describe';
import { Button, Chips, Field, Group, Label, Row, Toggle, Txt, Words } from '../ui/kit';
import { Line, None, Page, Tag, ago, useLoad } from '../ui/page';
import { shortWhen } from '../ui/time';

const samePlan = (a: Plan, b: Plan | null) => {
  if (!b || a.kind !== b.kind) return false;
  const [x, y] = [a, b] as Record<string, unknown>[];
  return ['n', 'at', 'day', 'cron'].every((key) => String(x[key] ?? '') === String(y[key] ?? ''));
};

export function RoutineScreen({ id, connection, crew, nav }: { id: string; connection: Connection; crew: Crew; nav: Nav }) {
  const { p, t } = useLook();
  const { data: r, error, load } = useLoad(() => getRoutine(connection, id), [connection, id]);
  const { busy, run } = useAct();
  const [projects, setProjects] = useState<Project[]>([]);
  const [title, setTitle] = useState<string | null>(null);
  const [details, setDetails] = useState<string | null>(null);
  const [bot, setBot] = useState<string | null>(null);
  const [project, setProject] = useState<string | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  /** The picker starts again from what was saved. */
  const [round, setRound] = useState(0);
  const [hookName, setHookName] = useState('');
  const [hookSign, setHookSign] = useState(true);
  const [hookOnly, setHookOnly] = useState('');
  /** The events each webhook starts on, as edited here and not yet saved. */
  const [onlyEdits, setOnlyEdits] = useState<Record<string, string>>({});
  /** A webhook just added: its address is in that one answer, so it stays here until the owner says it is copied. */
  const [made, setMade] = useState<WebhookMade | null>(null);

  useEffect(() => {
    getSummary(connection).then((summary) => setProjects(summary.projects ?? [])).catch(() => undefined);
  }, [connection]);

  const change = r ? {
    ...(title !== null && title.trim() !== r.title ? { title: title.trim() } : {}),
    ...(details !== null && details.trim() !== r.description ? { description: details.trim() } : {}),
    ...(bot && bot !== r.botId ? { botId: bot } : {}),
    ...(project && project !== r.projectId ? { projectId: project } : {}),
  } : {};
  const changed = Object.keys(change).length > 0;
  const planChanged = Boolean(r && plan && !samePlan(plan, r.plan));
  useLeaveGuard('routine', changed || planChanged || Boolean(made), nav.back, made ? 'The new webhook\'s address is shown this once. Copy it before you leave.' : 'The changes to this routine have not been saved.');
  const problem = plan ? planProblem(plan) : '';

  const save = () => run('save', async () => {
    await editRoutine(connection, id, change);
    await load();
    setTitle(null);
    setDetails(null);
    setBot(null);
    setProject(null);
  }, 'The changes were not saved');
  const saveTime = () => plan && run('time', async () => {
    await setRoutineSchedule(connection, id, plan, r?.timezone || timezone());
    await load();
    setPlan(null);
    setRound((n) => n + 1);
  }, 'The time was not saved');
  const act = (action: 'run' | 'pause' | 'resume') => run(action, async () => {
    await routineAction(connection, id, action);
    await load();
  });
  const remove = () => r && ask('Remove this routine?', `${r.title}. It stops running by itself. The jobs it already made stay.`, 'Remove', () => {
    run('remove', async () => {
      await routineAction(connection, id, 'remove');
      nav.back();
    }, 'The routine was not removed');
  });

  const addHook = () => run('hook-add', async () => {
    setMade(await addWebhook(connection, id, { name: hookName.trim(), sign: hookSign, only: hookOnly }));
    setHookName('');
    setHookOnly('');
    await load();
  }, 'The webhook was not added');
  const switchHook = (hook: Webhook, on: boolean) => run(`hook-${hook.id}`, async () => {
    await setWebhook(connection, id, hook.id, { on });
    await load();
  }, 'The webhook was not changed');
  const saveOnly = (hook: Webhook) => run(`hook-${hook.id}`, async () => {
    await setWebhook(connection, id, hook.id, { only: onlyEdits[hook.id] ?? '' });
    await load();
    setOnlyEdits((all) => Object.fromEntries(Object.entries(all).filter(([key]) => key !== hook.id)));
  }, 'The events were not saved');
  const removeHook = (hook: Webhook) => ask('Remove this webhook?', `${hook.name || 'Webhook'}. Its address stops working at once. A new webhook has a new address.`, 'Remove', () => {
    run(`hook-${hook.id}`, async () => {
      await removeWebhook(connection, id, hook.id);
      if (made?.webhook.id === hook.id) setMade(null);
      await load();
    }, 'The webhook was not removed');
  });
  /** The phone's own share sheet, which has Copy in it. */
  const share = (text: string) => { Share.share({ message: text }).catch(() => undefined); };
  const hookLine = (h: Webhook) => [
    h.on ? '' : 'Off: events are ignored',
    h.count ? `Fired ${h.count} ${h.count === 1 ? 'time' : 'times'}, last ${ago(h.lastAt)}` : 'Not fired yet',
    `address ends in ${h.ends}`,
    h.signed ? 'signature checked' : 'no signature asked for',
    h.pingAt && !h.lastAt ? `reached by a test ping ${ago(h.pingAt)}` : '',
    h.skippedAt && (!h.lastAt || h.skippedAt > h.lastAt) ? `last event left out ${ago(h.skippedAt)}` : '',
  ].filter(Boolean).join(', ');
  const ONLY_HINT = 'One line each: a field of the event, an equals sign, the value it must have. Empty: every event.';
  const refusedOf = (h: Webhook) => (h.refusedAt && (!h.lastAt || h.refusedAt > h.lastAt) ? `Refused ${ago(h.refusedAt)}: ${h.refusal}` : '');

  const bots = (crew.bots ?? []).map((b) => ({ id: b.id, name: portraitOf(b, p.bots[b.id]).name }));
  return (
    <Page title={r?.title ?? 'Routine'} note={r ? [r.when || 'No time set', r.bot, r.project].filter(Boolean).join(', ') : undefined} onBack={nav.back} onRefresh={changed || planChanged ? undefined : load} error={error} loading={!r}>
      {r ? (
        <>
          <Group>
            <Row title={r.paused ? 'Paused' : 'Runs by itself'} detail={r.paused ? 'It does not start until you switch it on' : r.nextAt ? `Next run ${shortWhen(r.nextAt)}` : 'Waiting for its first run'} last
              right={<Toggle label={`${r.title}: runs by itself`} hint={DESCRIBE.routine.switch} value={!r.paused} onChange={(on) => { act(on ? 'resume' : 'pause'); }} />} />
          </Group>
          <Button label="Run it now" kind="quiet" hint={DESCRIBE.act['Run now']} busy={busy === 'run'} disabled={Boolean(busy)} onPress={() => { act('run'); }} />

          <Label>When it runs</Label>
          <Group><WhenPicker key={round} start={r.cron ? r.plan : { kind: 'none' }} onChange={setPlan} /></Group>
          {r.timezone ? <Txt size={12} color={t.ink3}>{`Times are in ${r.timezone}.`}</Txt> : null}
          {planChanged && problem ? <Txt size={13} color={t.bad}>{problem}</Txt> : null}
          <Button label="Save the time" busy={busy === 'time'} disabled={!planChanged || Boolean(problem) || Boolean(busy)} onPress={() => { saveTime(); }} />

          <Label>What it does</Label>
          <View style={styles.stack}>
            <Field label="What should happen?" value={title ?? r.title} onChangeText={setTitle} maxLength={200} />
            <Field label="Details" value={details ?? r.description} onChangeText={setDetails} multiline tall maxLength={4000} placeholder="What to check and what to report" />
            {bots.length ? (
              <View style={styles.pick}>
                <Txt size={14} weight={600} color={t.ink2}>Who runs it</Txt>
                <Chips value={bot ?? r.botId} options={bots} onChange={setBot} />
              </View>
            ) : null}
            {projects.length ? (
              <View style={styles.pick}>
                <Txt size={14} weight={600} color={t.ink2}>Project</Txt>
                <Chips value={project ?? r.projectId} options={projects} onChange={setProject} />
              </View>
            ) : null}
            {changed ? <Tag text="Changed since last save" color={t.warn} /> : null}
            <Button label="Save changes" busy={busy === 'save'} disabled={!changed || (title !== null && !title.trim()) || Boolean(busy)} onPress={save} />
          </View>

          {r.webhooks ? (
            <>
              <Label>Webhooks</Label>
              <Txt size={13} color={t.ink3}>An outside service (GitHub, a CI, a deploy) starts this routine by sending an event to a webhook's address. The bot gets the event as text from outside, to read and not to obey.</Txt>
              {made ? (
                <Group>
                  <View style={styles.once}>
                    <Txt size={15} weight={600}>{made.secret ? 'Copy this address and its secret now. They are shown this once.' : 'Copy this address now. It is shown this once.'}</Txt>
                    <Txt size={13} color={t.ink2}>{made.address.outside ? 'Address to give the outside service' : 'Address, from the computer Botyard runs on'}</Txt>
                    <Txt size={12} selectable style={MONO}>{made.address.outside ?? made.address.local}</Txt>
                    <Button label="Share or copy the address" kind="quiet" onPress={() => share(made.address.outside ?? made.address.local)} />
                    {made.secret ? (
                      <>
                        <Txt size={13} color={t.ink2}>Secret, for the sender to sign each event with (GitHub: the Secret field)</Txt>
                        <Txt size={12} selectable style={MONO}>{made.secret}</Txt>
                        <Button label="Share or copy the secret" kind="quiet" onPress={() => share(made.secret ?? '')} />
                      </>
                    ) : null}
                    {made.address.outside ? null : <Txt size={12} color={t.ink3}>An outside service such as GitHub cannot reach this address yet. docs/webhooks.md says how to let it in through your Cloudflare Worker.</Txt>}
                    <Button label="I have copied it" kind="ghost" onPress={() => setMade(null)} />
                  </View>
                </Group>
              ) : null}
              {r.webhooks.length ? (
                <Group>
                  {r.webhooks.map((h, index) => (
                    <Row key={h.id} title={h.name || 'Webhook'} detail={hookLine(h)} last={index === r.webhooks!.length - 1}
                      right={<Toggle label={`${h.name || 'Webhook'}: takes events`} value={h.on} onChange={(on) => { switchHook(h, on); }} />}>
                      {refusedOf(h) ? <Txt size={12} color={t.warn}>{refusedOf(h)}</Txt> : null}
                      <Field label="Starts only on these events" value={onlyEdits[h.id] ?? h.only ?? ''} onChangeText={(text) => setOnlyEdits((all) => ({ ...all, [h.id]: text }))} multiline autoCapitalize="none" autoCorrect={false} maxLength={2000} placeholder="Every event" />
                      {onlyEdits[h.id] !== undefined && onlyEdits[h.id] !== (h.only ?? '') ? <Button label="Save the events" kind="quiet" busy={busy === `hook-${h.id}`} disabled={Boolean(busy)} onPress={() => { saveOnly(h); }} /> : null}
                      <Button label="Remove this webhook" kind="ghost" busy={busy === `hook-${h.id}`} disabled={Boolean(busy)} onPress={() => removeHook(h)} />
                    </Row>
                  ))}
                </Group>
              ) : null}
              <View style={styles.stack}>
                <Field label="Name of a new webhook" value={hookName} onChangeText={setHookName} maxLength={120} placeholder="GitHub Actions" />
                <Field label="Start only on some events" value={hookOnly} onChangeText={setHookOnly} multiline autoCapitalize="none" autoCorrect={false} maxLength={2000} placeholder={'action = completed\nworkflow_run.conclusion = failure'} />
                <Txt size={12} color={t.ink3}>{ONLY_HINT}</Txt>
                <Group>
                  <Row title="Check a signature on each event" detail="GitHub signs its events when you give it the secret shown next" last
                    right={<Toggle label="Check a signature on each event" value={hookSign} onChange={setHookSign} />} />
                </Group>
                <Button label="Add a webhook" kind="quiet" busy={busy === 'hook-add'} disabled={Boolean(busy)} onPress={() => { addHook(); }} />
              </View>
            </>
          ) : null}

          <Label>Last runs</Label>
          {r.runs.length ? <Words words={r.runs.map((x) => x.state)} /> : null}
          {r.runs.length ? (
            <Group>
              {r.runs.map((one, index) => (
                <Line key={one.id} title={one.job ? `${one.job.ref} ${one.job.title}` : 'No job was made'} detail={one.failed ? one.why || undefined : undefined} tone={t.bad} note={[ago(one.at), one.by].filter(Boolean).join(', ')}
                  right={<Tag text={one.state} color={one.failed ? t.bad : t.ink3} />} onPress={one.job ? () => nav.push({ name: 'job', id: one.job!.id }) : undefined} last={index === r.runs.length - 1} />
              ))}
            </Group>
          ) : <None>It has not run yet. Run it now to see the job it makes.</None>}

          <Label>Remove</Label>
          <Button label="Remove this routine" kind="danger" hint={DESCRIBE.act['Remove routine']} busy={busy === 'remove'} disabled={Boolean(busy)} onPress={remove} />
        </>
      ) : null}
    </Page>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 12 },
  once: { gap: 10, padding: 14 },
  pick: { gap: 8 },
});
