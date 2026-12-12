import { useCallback, useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { Connection, getFlow, getManager, FlowWindow } from '../api';
import { isDecision, Nav } from '../crew';
import { BotBadge } from '../mascot/BotBadge';
import { portraitOf } from '../mascot/look';
import { crewLine, SETTINGS_GROUPS, yardRows } from '../places';
import { useLook } from '../theme/prefs';
import { ask } from '../ui/ask';
import { CrewTree } from '../ui/CrewTree';
import { Button, Group, Label, Row, Toggle } from '../ui/kit';
import { Line, None, Page, useLoad } from '../ui/page';
import { countsLine } from './Projects';
import { EngramScreen } from './Engram';

/**
 * The phone's screens for the four places the PC's dock has by these ids: the yard, the crew map, Engram and
 * Settings (route names in src/places.ts). Each reads the studio's own lists; none holds data of its own.
 */

/** home:yard: every project, and the crew where its work is. A tap opens the project; a bot opens that bot. */
export function YardScreen({ connection, nav }: { connection: Connection; nav: Nav }) {
  const { t } = useLook();
  const { data, error, load } = useLoad(() => getManager(connection), [connection], 20_000);
  const rows = data ? yardRows(data) : [];
  return (
    <Page title="Yard" note="Every project, and the crew where its work is." onBack={nav.back} onRefresh={load} error={error || data?.error} loading={!data && !error}>
      {data && !rows.length ? <None>No project yet. Add one from Projects, in the Studio tab.</None> : null}
      {rows.map((row) => (
        <View key={row.project.id}>
          <Group>
            <Line
              title={row.project.name}
              detail={countsLine(row.project)}
              note={crewLine(row)}
              tone={row.project.blocked ? t.bad : undefined}
              onPress={() => nav.push({ name: 'project', id: row.project.id })}
              last={!row.bots.length}
            />
            {row.bots.slice(0, 6).map((bot, index, shown) => (
              <Line
                key={bot.id}
                title={bot.name}
                detail={bot.job ? `${bot.status === 'running' ? 'On' : 'Holds'} ${bot.job.title}` : bot.why || bot.status}
                face={<BotBadge who={portraitOf({ name: bot.name, role: bot.role, status: bot.status, look: bot.look })} size={22} tag={false} />}
                onPress={() => nav.push({ name: 'bot', botId: bot.id })}
                last={index === shown.length - 1}
              />
            ))}
          </Group>
        </View>
      ))}
    </Page>
  );
}

/** home:map: the crew map, who does what and who tells whom, with its window of time. */
export function CrewMapScreen({ connection, nav }: { connection: Connection; nav: Nav }) {
  const [window, setWindow] = useState<FlowWindow>('now');
  const read = useCallback(async () => ({ flow: await getFlow(connection, window), manager: await getManager(connection) }), [connection, window]);
  const { data, error, load } = useLoad(read, [connection, window], 20_000);
  const waiting = data?.manager.needsYou.filter((n) => isDecision(n) && !n.archived).length ?? 0;
  return (
    <Page title="Crew map" note="Who does what and who tells whom." onBack={nav.back} onRefresh={load} error={error || data?.manager.error} loading={!data && !error}>
      {data ? (
        <CrewTree
          flow={data.flow}
          fallback={data.manager}
          waiting={waiting}
          window={window}
          onWindow={setWindow}
          onOpenBot={(botId) => nav.push({ name: 'bot', botId })}
          onOwner={() => nav.back()}
        />
      ) : null}
    </Page>
  );
}

/** home:brain: Engram, the owner's notes, by the dock's id. */
export function BrainScreen({ connection, nav }: { connection: Connection; nav: Nav }) {
  return <EngramScreen connection={connection} nav={nav} />;
}

/**
 * settings: every place that changes how the studio or this phone behaves, as rows with their words, plus the two
 * switches used most and the way to pair with another PC. Colours, fonts and bubbles stay in the Style tab, one tap away.
 */
export function SettingsScreen({ nav, onStyle, onForget }: { nav: Nav; onStyle: () => void; onForget: () => void }) {
  const { p, update } = useLook();
  const native = Platform.OS !== 'web';
  return (
    <Page title="Settings" note="Where the studio and this phone are set up." onBack={nav.back}>
      <Label>Looks</Label>
      <Group>
        <Line title="Style" detail="Day or night, accent, wallpaper, bubbles, text and saved prompts" onPress={onStyle} last />
      </Group>
      {SETTINGS_GROUPS.map((group) => (
        <View key={group.title}>
          <Label>{group.title}</Label>
          <Group>
            {group.links.filter((l) => native || !l.phoneOnly).map((link, index, shown) => (
              <Line key={link.title} title={link.title} detail={link.detail} onPress={() => nav.push(link.route)} last={index === shown.length - 1} />
            ))}
          </Group>
        </View>
      ))}
      <Label>This app</Label>
      <Group>
        {native ? <Row title="Tell me when bots need me" detail="Checks about every 15 minutes" right={<Toggle label="Tell me when bots need me" value={p.notify} onChange={(notify) => update({ notify })} />} /> : null}
        <Row title="Explain buttons" detail="Writes what each button and filter does under it" right={<Toggle label="Explain buttons" value={p.explain} onChange={(explain) => update({ explain })} />} last />
      </Group>
      <View style={styles.forget}>
        <Button label="Change connection" kind="quiet" hint="Forgets this PC; you will need its pairing code again" onPress={() => ask('Change connection?', 'You will need the pairing code from your PC again.', 'Change', onForget)} />
      </View>
    </Page>
  );
}

const styles = StyleSheet.create({
  forget: { marginTop: 8 },
});
