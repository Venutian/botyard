/**
 * Launch (docs/launch.md): every product on every channel, as the PC page shows it. A product opens to its
 * channels (a channel that cannot be read can be told where it stands), its readiness list and its history.
 */
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Connection, getLaunch, launchAction, LaunchAction, LaunchBoard, LaunchCell } from '../api';
import { Nav } from '../crew';
import { Theme, useLook } from '../theme/prefs';
import { tell } from '../ui/ask';
import { Icon } from '../ui/Icon';
import { Button, cardOf, Chips, Field, Group, Label, Row, Sign, styles as kit, Txt, Toggle } from '../ui/kit';
import { ago, Line, None, Page, Tag, useLoad } from '../ui/page';

const HOW: Record<string, string> = { read: 'read', told: 'told', none: 'not known' };
const MARK: Record<string, string> = { pass: 'Done', fail: 'Missing', unknown: 'Not known', yours: 'Yours' };
const toneOf = (c: LaunchCell, t: Theme) => (c.how === 'none' ? t.ink3 : c.tone === 'ok' ? t.good : c.tone === 'bad' ? t.bad : c.tone === 'look' ? t.warn : c.tone === 'go' ? t.info : t.ink2);
const when = (at?: number) => (at ? ago(at) : '');

export function LaunchScreen({ connection, nav, product }: { connection: Connection; nav: Nav; product?: string }) {
  const { t } = useLook();
  const { data, error, load } = useLoad(() => getLaunch(connection), [connection]);
  const [board, setBoard] = useState<LaunchBoard | null>(null);
  const [busy, setBusy] = useState(false);
  const shown = board ?? data;

  const act = async (body: LaunchAction) => {
    setBusy(true);
    try {
      setBoard(await launchAction(connection, body));
    } catch (err) {
      tell('That did not work', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (product) return <ProductScreen board={shown} name={product} nav={nav} busy={busy}
    onTell={(channel, state) => act({ action: 'tell', product, channel, state })}
    onRelease={() => act({ action: 'release', product })}
    onReleaseTo={(releaseTo) => act({ action: 'release-to', product, releaseTo })}
    onChannel={(op, channel, ids) => act({ action: 'channel', op, product, channel, ids })}
    onRefresh={load} error={error} />;

  return (
    <Page title="Launch" note="Every product on every store and channel" onBack={nav.back} onRefresh={load} error={error} loading={!shown}>
      {shown && !shown.planFound ? <None>{`No launch plan yet. Write one${shown.planFile ? ` at ${shown.planFile}` : ' on the PC'}: each product and its ids on each channel.`}</None> : null}
      {shown?.planFound ? (
        <>
          <Txt size={13} color={t.ink2}>{`Each state is read from the channel itself, told by a person, or not known; nothing unread is shown as live. Checked ${when(shown.checkedAt) || 'never'}.`}</Txt>
          <Button label="Check now" kind="quiet" icon="reset" busy={busy} disabled={busy} onPress={() => act({ action: 'check' })} />
          {shown.rows.map((r) => (
            <View key={r.name} style={[cardOf(t), styles.card]}>
              <Pressable accessibilityRole="button" accessibilityLabel={`Open ${r.name}`} onPress={() => nav.push({ name: 'launch', product: r.name })} style={({ pressed }) => [styles.cardHead, pressed && kit.dim]}>
                <Sign size={18} style={kit.flex}>{r.name}</Sign>
                <Icon name="chevron" size={16} color={t.ink3} />
              </Pressable>
              <Txt size={13} color={r.next?.waits === 'you' ? t.warn : t.ink2}>{r.next ? `Next: ${r.next.text}. Waits for ${r.next.waits}.` : 'Nothing waits'}</Txt>
              {shown.channels.filter((c) => r.cells[c.id]).map((c) => {
                const cell = r.cells[c.id] as LaunchCell;
                return (
                  <View key={c.id} style={styles.channel}>
                    <Txt size={13} color={t.ink2} style={styles.channelName}>{c.name}</Txt>
                    <Tag text={cell.state} color={toneOf(cell, t)} />
                  </View>
                );
              })}
            </View>
          ))}
        </>
      ) : null}
    </Page>
  );
}

function ProductScreen({ board, name, nav, busy, onTell, onRelease, onReleaseTo, onChannel, onRefresh, error }: {
  board: LaunchBoard | null | undefined; name: string; nav: Nav; busy: boolean;
  onTell: (channel: string, state: string) => void; onRelease: () => void;
  onReleaseTo: (releaseTo: string[]) => void; onChannel: (op: 'add' | 'remove' | 'ids', channel: string, ids: Record<string, string>) => void;
  onRefresh: () => Promise<void>; error: string;
}) {
  const { t } = useLook();
  const [said, setSaid] = useState<Record<string, string>>({});
  const [to, setTo] = useState<string[] | null>(null);
  const [ids, setIds] = useState<Record<string, Record<string, string>>>({});
  const [adding, setAdding] = useState('');
  const r = board?.rows.find((x) => x.name === name);
  const planned = r?.plan ?? [];
  const chosen = to ?? r?.releaseTo ?? [];
  const rest = (board?.all ?? []).filter((c) => !planned.some((p) => p.id === c.id));
  const add = adding || rest[0]?.id || '';
  const fields = board?.fields ?? {};
  const idFields = (channel: string) => Object.entries(fields[channel] ?? {});
  const saidIds = (channel: string, key: string, was: string) => ids[channel]?.[key] ?? was;
  return (
    <Page title={name} note="Its channels, readiness and history" onBack={nav.back} onRefresh={onRefresh} error={error} loading={!board}>
      {board && !r ? <None>That product is not in the launch plan.</None> : null}
      {r ? (
        <>
          {r.note ? <Txt size={14} color={t.ink2}>{r.note}</Txt> : null}
          <Txt size={14} color={r.next?.waits === 'you' ? t.warn : t.ink2}>{r.next ? `Next: ${r.next.text}. Waits for ${r.next.waits}.` : 'Nothing waits'}</Txt>
          <Label>Release to</Label>
          {planned.length ? (
            <Group>
              {planned.map((c, index) => (
                <Row key={c.id} title={c.name} last={index === planned.length - 1}
                  right={<Toggle value={chosen.includes(c.id)} label={c.name} onChange={(next) => setTo(next ? [...chosen, c.id] : chosen.filter((id) => id !== c.id))} />} />
              ))}
            </Group>
          ) : <Txt size={13} color={t.ink2}>No channels yet: add one below, then say where its release goes.</Txt>}
          <Txt size={13} color={t.ink2}>Nothing is sent or published by choosing: this only says where the next release may go. Any send still asks you on a card.</Txt>
          <Button label="Save where it goes" kind="quiet" busy={busy} disabled={busy} onPress={() => onReleaseTo(chosen)} />
          {r.canRelease ? (
            <>
              <Label>Release</Label>
              {r.release && !['done', 'stopped'].includes(r.release.status) ? (
                <Button label={`Release ${r.release.job}: ${r.release.waits ? `waits for you (${r.release.step})` : r.release.step || 'starting'}`} kind={r.release.waits ? 'primary' : 'quiet'} onPress={() => nav.push({ name: 'trip', id: r.release!.tripId })} />
              ) : (
                <>
                  <Txt size={13} color={t.ink2}>The crew builds it, writes the store listing, makes and scores the store images; the checks run and it goes to the stores' testing lanes. Nothing is sent for review before your yes.</Txt>
                  <Button label="Prepare release" busy={busy} disabled={busy} onPress={onRelease} />
                </>
              )}
            </>
          ) : null}
          <Label>Channels</Label>
          {planned.map((c) => {
            const cell = r.cells[c.id];
            const tone = cell ? toneOf(cell, t) : t.ink3;
            return (
              <View key={c.id} style={[cardOf(t), styles.card]}>
                <View style={styles.channel}>
                  <Sign size={17} style={styles.channelName}>{c.name}</Sign>
                  <Tag text={cell ? cell.state : 'Not in this release'} color={tone} />
                </View>
                {cell ? (
                  <>
                    <Txt size={12} color={t.ink3}>{[HOW[cell.how], when(cell.checkedAt), cell.by ? `by ${cell.by}` : ''].filter(Boolean).join(', ')}</Txt>
                    {cell.detail ? <Txt size={13} color={t.ink2}>{cell.detail}</Txt> : null}
                    {cell.next ? <Txt size={13} color={t.ink2}>{`Next: ${cell.next}`}</Txt> : null}
                    {cell.how !== 'read' ? (
                      <>
                        <Field label="Where it stands now" value={said[c.id] ?? ''} onChangeText={(v) => setSaid((s) => ({ ...s, [c.id]: v }))} maxLength={200} placeholder="Like: In QA since Monday" />
                        <Button label="Save" kind="quiet" busy={busy} disabled={busy || !(said[c.id] ?? '').trim()} onPress={() => { onTell(c.id, (said[c.id] ?? '').trim()); setSaid((s) => ({ ...s, [c.id]: '' })); }} />
                      </>
                    ) : null}
                  </>
                ) : null}
                {c.problem ? <Txt size={13} color={t.bad}>{c.problem}</Txt> : null}
                {idFields(c.id).map(([key, field]) => (
                  <Field key={key} label={field.label} value={saidIds(c.id, key, c.ids[key] ?? '')} maxLength={200} placeholder={field.hint}
                    onChangeText={(v) => setIds((s) => ({ ...s, [c.id]: { ...(s[c.id] ?? {}), [key]: v } }))} />
                ))}
                {idFields(c.id).length ? <Button label="Save ids" kind="quiet" busy={busy} disabled={busy} onPress={() => onChannel('ids', c.id, Object.fromEntries(idFields(c.id).map(([key]) => [key, saidIds(c.id, key, c.ids[key] ?? '')])))} /> : null}
                <Button label={`Take ${c.name} off`} kind="quiet" busy={busy} disabled={busy} onPress={() => onChannel('remove', c.id, {})} />
              </View>
            );
          })}
          {rest.length ? (
            <>
              <Label>Add a channel</Label>
              <Chips value={add} options={rest} onChange={setAdding} />
              {idFields(add).map(([key, field]) => (
                <Field key={key} label={field.label} value={ids[add]?.[key] ?? ''} maxLength={200} placeholder={field.hint}
                  onChangeText={(v) => setIds((s) => ({ ...s, [add]: { ...(s[add] ?? {}), [key]: v } }))} />
              ))}
              <Button label="Add the channel" kind="quiet" busy={busy} disabled={busy || !add} onPress={() => onChannel('add', add, Object.fromEntries(idFields(add).map(([key]) => [key, ids[add]?.[key] ?? ''])))} />
            </>
          ) : null}
          <Label>Ready for its next release</Label>
          <Group>
            {r.readiness.map((i, index) => (
              <Line key={`${i.group}-${i.text}`} title={i.text} detail={i.detail || undefined} note={i.group}
                right={<Tag text={MARK[i.state] ?? i.state} color={i.state === 'pass' ? t.good : i.state === 'fail' ? t.bad : i.state === 'yours' ? t.go : t.ink3} />}
                last={index === r.readiness.length - 1} />
            ))}
          </Group>
          <Label>History</Label>
          {r.history.length ? (
            <Group>
              {r.history.map((h, index) => (
                <Line key={`${h.at}-${h.channel}-${index}`} title={`${board?.channels.find((c) => c.id === h.channel)?.name ?? h.channel}: ${h.to}`}
                  note={[when(h.at), h.from ? `was ${h.from}` : '', h.how === 'told' ? 'told' : ''].filter(Boolean).join(', ')} last={index === r.history.length - 1} />
              ))}
            </Group>
          ) : <None>Nothing has changed since the first check.</None>}
        </>
      ) : null}
    </Page>
  );
}

const styles = StyleSheet.create({
  card: { gap: 8, padding: 14 },
  cardHead: { alignItems: 'center', flexDirection: 'row', gap: 8, minHeight: 28 },
  channel: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  channelName: { minWidth: 96 },
});
