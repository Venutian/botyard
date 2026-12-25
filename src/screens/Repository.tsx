/** A repository a run may have made: what git would start there, and the owner's yes. Nothing else in the app gives it. */
import { StyleSheet, View } from 'react-native';
import { acceptRepository, Connection, getRepository, RepositoryRow } from '../api';
import { Nav } from '../crew';
import { useLook } from '../theme/prefs';
import { ask } from '../ui/ask';
import { MONO, Note, useAct } from '../ui/form';
import { Button, Group, Label, Txt } from '../ui/kit';
import { Page, useLoad } from '../ui/page';

/** One setting: what it says, in full, then its name and when git uses it. */
function Setting({ row, last }: { row: RepositoryRow; last: boolean }) {
  const { t } = useLook();
  return (
    <View style={[styles.setting, !last && { borderBottomColor: t.line, borderBottomWidth: 1 }]}>
      <Txt size={13} style={MONO} selectable>{row.value || row.file}</Txt>
      <Txt size={13} color={t.ink2}>{[row.name, row.when].filter(Boolean).join(', ')}</Txt>
      {row.value ? <Txt size={12} color={t.ink3}>{`Set in ${row.file}`}</Txt> : null}
    </View>
  );
}

function Fact({ name, value, last }: { name: string; value: string; last?: boolean }) {
  const { t } = useLook();
  return (
    <View style={[styles.setting, !last && { borderBottomColor: t.line, borderBottomWidth: 1 }]}>
      <Txt size={12} color={t.ink2}>{name}</Txt>
      <Txt size={13} style={MONO} selectable>{value}</Txt>
    </View>
  );
}

export function RepositoryScreen({ id, folder, connection, nav }: { id: string; folder: string; connection: Connection; nav: Nav }) {
  const { t } = useLook();
  const { data: r, error, load } = useLoad(() => getRepository(connection, id, folder), [connection, id, folder]);
  const { busy, run } = useAct();
  const programs = [...(r?.programs ?? []), ...(r?.hooks ?? []).map((h) => ({ name: `Hook ${h.name}`, file: h.file }))];
  const others = r?.others ?? [];
  const unread = r?.unread ?? [];

  const accept = () => ask('Accept this repository?', 'Botyard runs git there from now on, as you, and git may start what this page names.', 'Accept it', () => {
    // Refused or not, the page is read again: what was shown may no longer be what is there.
    run('accept', () => acceptRepository(connection, id, folder, r?.seen ?? '').finally(load), 'It was not accepted');
  });

  return (
    <Page title="Repository" note={r?.state === 'waiting' ? 'It waits for your yes.' : undefined} onBack={nav.back} onRefresh={load} error={error} loading={!r}>
      {r && r.state !== 'waiting' ? (
        <Note tone={r.state === 'known' || r.state === 'none' ? 'good' : 'bad'}>
          {r.state === 'known' ? `Botyard runs git here: ${r.git} is yours.` : r.state === 'none' ? 'There is no repository in this folder. Jobs go on in the folder itself.' : r.words}
        </Note>
      ) : null}
      {r?.state === 'waiting' ? (
        <>
          <View style={styles.stack}>
            <Group>
              <Fact name="Repository" value={r.git ?? ''} />
              <Fact name="Project folder" value={r.folder} />
              <Fact name="Fetches from" value={r.origin || 'Nowhere: it has no origin'} last />
            </Group>
            <Txt size={14} color={t.ink2}>{r.words}</Txt>
            {r.above ? <Note tone="warn">{"It is in a folder above the project's. Git in the project would use all of it."}</Note> : null}
          </View>

          <Label>What git would start here</Label>
          <View style={styles.stack}>
            {programs.length
              ? <Group>{programs.map((row, i) => <Setting key={`${row.name}-${i}`} row={row} last={i === programs.length - 1} />)}</Group>
              : <Txt size={14} color={t.ink2}>Its settings name no program Botyard knows of, and it has no hooks.</Txt>}
            {r.more ? <Note tone="bad">More is set here than this page can show. It cannot be accepted like this: tidy up its settings on the computer, then look again.</Note> : null}
            {unread.length ? <Note tone="bad">{`Not every settings file could be read: ${unread.join(', ')}. It cannot be accepted like this.`}</Note> : null}
          </View>

          {others.length ? (
            <>
              <Label>Its other settings</Label>
              <Group>{others.map((row, i) => <Setting key={`${row.name}-${i}`} row={row} last={i === others.length - 1} />)}</Group>
            </>
          ) : null}

          <Label>Your yes</Label>
          <View style={styles.stack}>
            <Txt size={14} color={t.ink2}>Accept it only if you know who made it. From then on Botyard makes job folders, lands, fetches and pushes here, as you, and git may start what is named above. If it is not yours, move the repository away on the computer: the project goes on without git.</Txt>
            {r.works ? <Note tone="warn">{`Not now: ${r.works} is in this folder and could still change the repository. Look again when that is over.`}</Note> : null}
            <Button label="Accept this repository" busy={busy === 'accept'} disabled={Boolean(busy) || Boolean(r.works) || Boolean(r.more) || unread.length > 0} onPress={accept} />
            <Button label="Look again" kind="quiet" disabled={Boolean(busy)} onPress={() => { load(); }} />
          </View>
        </>
      ) : null}
    </Page>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 12 },
  setting: { gap: 3, paddingVertical: 11, paddingHorizontal: 14 },
});
