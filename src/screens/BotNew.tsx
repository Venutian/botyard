/**
 * Add a bot: one tap on a ready-made bot of the gallery (it opens its chat and has spoken first), or start
 * from nothing or a bot of the default crew, fill the same form the editor shows, then write its instructions.
 */
import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { addBot, BotFields, Connection, GalleryTemplate, getNewBot, getSetup, NewBotChoices } from '../api';
import { Nav } from '../crew';
import { BotBadge } from '../mascot/BotBadge';
import { portraitOf } from '../mascot/look';
import { findTemplates } from '../templates';
import { useLook } from '../theme/prefs';
import { tell } from '../ui/ask';
import { leaving, useAct, useLeaveGuard } from '../ui/form';
import { Button, cardOf, Field, Group, Label, Txt } from '../ui/kit';
import { Line, None, Page, Tag, useLoad } from '../ui/page';
import { BotForm, Draft, draftOf, draftProblem, fieldsOf, Ready } from './BotEdit';

/** One ready-made bot: its robot, what it does, the first message it will send, what it works better with, and the one button. */
function TemplateCard({ template, busy, disabled, onAdd }: { template: GalleryTemplate; busy: boolean; disabled: boolean; onAdd: () => void }) {
  const { t } = useLook();
  const who = portraitOf({ name: template.name, role: template.role, look: template.look });
  return (
    <View style={[cardOf(t), styles.card, { borderLeftColor: who.colour }]} accessibilityLabel={template.name}>
      <View style={styles.top}>
        <BotBadge who={who} size={40} tag={false} />
        <View style={styles.name}>
          <Txt size={17} weight={600}>{template.name}</Txt>
          <Txt size={12} color={t.ink3}>{`${template.title}, on ${template.aiName.toLowerCase()}`}</Txt>
        </View>
      </View>
      <Txt size={14} color={t.ink}>{template.does}</Txt>
      <View style={styles.hello}>
        <Txt size={12} color={t.ink3}>Its first message</Txt>
        <View style={[styles.bubble, { backgroundColor: t.panel, borderColor: t.line }]}>
          <Txt size={13} color={t.ink2}>{template.hello}</Txt>
        </View>
      </View>
      <View style={styles.with}>
        <Txt size={12} color={t.ink3}>Works better with</Txt>
        {template.worksWith.map((w) => <Txt key={w} size={12} color={t.ink2}>{`•  ${w}`}</Txt>)}
      </View>
      <Button label={`Add ${template.name}`} kind="quiet" busy={busy} disabled={disabled} onPress={onAdd} />
    </View>
  );
}

/** A blank bot's starting fields, or a template's. */
function startFields(d: NewBotChoices, from: string): BotFields {
  const base: BotFields = { name: '', title: '', does: '', role: 'general', reportsTo: d.lead || '', ai: 'free', model: 'auto', effort: '', minutes: 60, turns: null, atOnce: 1, mayNot: ['push'] };
  const f = d.templates.find((x) => x.id === from)?.fields;
  if (!f) return base;
  return { ...base, ...f, reportsTo: f.role === 'ceo' ? '' : d.lead || '', effort: f.effort || '', turns: f.turns ?? null, atOnce: f.atOnce || 1 };
}

export function BotNewScreen({ from, connection, nav }: { from?: string; connection: Connection; nav: Nav }) {
  const { t } = useLook();
  const { data, error, load } = useLoad(() => getNewBot(connection), [connection]);
  const setup = useLoad(() => getSetup(connection).catch(() => null), [connection]);
  const [picked, setPicked] = useState<string | null>(from ?? null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [search, setSearch] = useState('');
  const { busy, run } = useAct();
  const gallery = data?.gallery ?? [];
  const found = findTemplates(gallery, search);

  const start = useMemo(() => (data && picked !== null ? startFields(data, picked) : null), [data, picked]);
  const shown = draft ?? (start ? draftOf(start) : null);
  useLeaveGuard('botNew', Boolean(draft), nav.back, 'This bot has not been added yet.');
  const ready = useMemo<Ready | null>(() => (setup.data?.available ? Object.fromEntries(setup.data.rows.map((r) => [r.id, r.state])) : null), [setup.data]);
  const template = data?.templates.find((x) => x.id === picked);
  const problem = shown ? draftProblem(shown) : '';
  const sets = data ? [...new Set(data.templates.map((x) => x.setName))] : [];

  const add = () => {
    if (!data || !shown) return;
    run('add', async () => {
      const made = await addBot(connection, { ...fieldsOf(shown, data.choices), ...(picked ? { from: picked } : {}) });
      leaving.clear();
      if (made.paused) {
        const needs = data.choices.ais.find((a) => a.id === made.needs)?.name;
        tell(`${made.name} was added, switched off`, needs ? `It is switched on by itself once ${needs} is signed in. Setup shows how.` : 'Switch it on from its page when you want it to take work.');
      }
      nav.replace({ name: 'botRules', botId: made.id, botName: made.name });
    }, 'The bot was not added');
  };

  // One tap on a ready-made bot: it is added as its template has it, and its chat opens with its first message in it.
  const addTemplate = (template: GalleryTemplate) => {
    run(template.id, async () => {
      const made = await addBot(connection, { from: template.id });
      nav.replace({ name: 'chat', botId: made.id });
    }, 'The bot was not added');
  };

  // The list to pick from, unless the screen was opened on a template or on blank.
  if (picked === null) {
    return (
      <Page title="Add a bot" note="Start from a template, from nothing, or from a bot of the default crew." onBack={nav.back} onRefresh={load} error={error} loading={!data}>
        {data ? (
          <>
            {gallery.length ? (
              <>
                <Label>{`Start from a template, ${gallery.length}`}</Label>
                <Txt size={13} color={t.ink2} style={styles.lead}>Bots others have written and checked. One tap adds it to your crew, and it opens its chat to ask the one thing it needs to start.</Txt>
                <Field placeholder="Find a template by what it does" value={search} onChangeText={setSearch} autoCapitalize="none" autoCorrect={false} accessibilityLabel="Find a template" />
                {search.trim() && found.length ? <Txt size={12} color={t.ink3} style={styles.found}>{`${found.length} of ${gallery.length} templates`}</Txt> : null}
                <View style={styles.cards}>
                  {found.map((x) => <TemplateCard key={x.id} template={x} busy={busy === x.id} disabled={Boolean(busy)} onAdd={() => addTemplate(x)} />)}
                </View>
                {found.length ? null : <None>No template does that yet. Start from a blank bot below.</None>}
                <Label>Or start from</Label>
              </>
            ) : null}
            <Group>
              <Line title="A blank bot" detail="You say what it is for and write its instructions." right={<Tag text="Blank" color={t.ink3} />} onPress={() => setPicked('')} last />
            </Group>
            {sets.map((name) => (
              <View key={name}>
                <Label>{name}</Label>
                <Group>
                  {data.templates.filter((x) => x.setName === name).map((x, index, all) => (
                    <Line key={x.id} title={x.name} detail={x.does || x.title} note={x.needs ? `${x.aiName}, off until signed in` : x.aiName} onPress={() => setPicked(x.id)} last={index === all.length - 1} />
                  ))}
                </Group>
              </View>
            ))}
            {sets.length ? null : <None>This copy of Botyard ships no templates yet. Start from a blank bot.</None>}
          </>
        ) : null}
      </Page>
    );
  }

  const back = () => {
    // Opened on the list: step back to it, asking first when something was typed.
    if (from === undefined && !draft) setPicked(null);
    else nav.back();
  };
  return (
    <Page title={template ? `Add ${template.name}` : 'Add a blank bot'} note={template ? 'Change anything before it is added. Its instructions come with it.' : 'You write its instructions in the next step.'} onBack={back} error={error} loading={!data}>
      {data && shown ? (
        <>
          <BotForm draft={shown} set={setDraft} choices={data.choices} ready={ready} adding />
          <View style={{ gap: 10, marginTop: 20 }}>
            {draft && problem ? <Txt size={13} color={t.bad}>{problem}</Txt> : null}
            <Button label="Add the bot" busy={busy === 'add'} disabled={Boolean(problem) || Boolean(busy)} onPress={add} />
            <Txt size={12} color={t.ink3}>It is added and its instructions open, ready to read or write.</Txt>
          </View>
        </>
      ) : null}
    </Page>
  );
}

const styles = StyleSheet.create({
  lead: { marginBottom: 10 },
  found: { marginTop: 8 },
  cards: { gap: 12, marginTop: 12 },
  card: { borderLeftWidth: 3, gap: 12, padding: 16 },
  top: { alignItems: 'center', flexDirection: 'row', gap: 12 },
  name: { flex: 1, gap: 1 },
  hello: { gap: 4 },
  bubble: { borderBottomLeftRadius: 12, borderBottomRightRadius: 12, borderTopLeftRadius: 4, borderTopRightRadius: 12, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 8 },
  with: { gap: 2 },
});
