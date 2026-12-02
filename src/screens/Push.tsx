import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Linking, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Connection, getNtfy, Ntfy, NtfyChange, saveNtfy, testNtfy } from '../api';
import { Nav } from '../crew';
import { has } from '../door';
import { useLook } from '../theme/prefs';
import { tell } from '../ui/ask';
import { Button, Field, GlassButton, Group, Label, Row, Title, Toggle, Txt } from '../ui/kit';
import { Note } from '../ui/form';

const NTFY_APP = 'https://play.google.com/store/apps/details?id=io.heckel.ntfy';

/**
 * Pushes through ntfy, set from the phone. The PC's Settings has the same settings. A card's push has
 * Approve and Reject on it. They open this app, which asks for the fingerprint and answers through the
 * door with this phone's own key. Nothing secret goes through ntfy.
 */
export function PushScreen({ connection, nav }: { connection: Connection; nav: Nav }) {
  const { t } = useLook();
  const insets = useSafeAreaInsets();
  const [state, setState] = useState<Ntfy | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [server, setServer] = useState('');
  const [token, setToken] = useState('');
  const supported = has(connection, 'ntfy');

  const load = useCallback(async () => {
    try {
      const got = await getNtfy(connection);
      setState(got);
      setServer(got.server);
      setError('');
    } catch (err) {
      setError((err as Error).message);
    }
  }, [connection]);
  useEffect(() => {
    if (supported) load();
  }, [load, supported]);

  const save = async (change: NtfyChange, what: string) => {
    setBusy(what);
    try {
      const got = await saveNtfy(connection, change);
      setState(got);
      setServer(got.server);
      setToken('');
    } catch (err) {
      tell('Not saved', (err as Error).message);
    } finally {
      setBusy('');
    }
  };

  const test = async () => {
    setBusy('test');
    try {
      await testNtfy(connection);
      tell('Sent', 'A test push is on its way. If nothing comes, check the ntfy app is subscribed to this topic.');
    } catch (err) {
      tell('Not sent', (err as Error).message);
    } finally {
      setBusy('');
    }
  };

  const subscribe = () => {
    if (!state?.subscribe) return;
    Linking.openURL(state.subscribe.app).catch(() => tell('The ntfy app is not installed', 'Install ntfy from Google Play or F-Droid first, then come back here.'));
  };

  return (
    <ScrollView contentContainerStyle={[styles.page, { paddingTop: insets.top + 8, paddingBottom: insets.bottom + 24 }]}>
      <GlassButton icon="back" label="Back" onPress={nav.back} />
      <Title>Pushes through ntfy</Title>
      <Txt color={t.ink2}>The free ntfy app gets a push for each card that waits, each job that finishes and each fault. You can approve or reject a card straight from its push.</Txt>
      {!supported ? <Note tone="warn">The Botyard on your PC is too old for pushes. Update it first.</Note> : null}
      {error ? <Txt color={t.bad}>{error}</Txt> : null}
      {supported && !state && !error ? <ActivityIndicator color={t.accent} /> : null}
      {state ? (
        <>
          <Group>
            <Row title="Send pushes" detail={state.on ? `To ${state.server.replace(/^https?:\/\//, '')}` : 'Off'} last right={<Toggle label="Send pushes" value={state.on} onChange={(on) => save({ on }, 'on')} />} />
          </Group>

          {state.on && state.subscribe ? (
            <>
              <Label>On this phone</Label>
              <Group>
                <Row title="1. Install ntfy" detail="Free, from Google Play or F-Droid" right={<Button label="Get it" kind="quiet" onPress={() => Linking.openURL(NTFY_APP).catch(() => undefined)} />} />
                <Row title="2. Subscribe" detail="Opens the ntfy app on this topic" right={<Button label="Subscribe" kind="quiet" onPress={subscribe} />} />
                <Row title="3. Try it" detail="Sends one push now" last right={<Button label="Test" kind="quiet" busy={busy === 'test'} onPress={test} />} />
              </Group>
              <Txt size={13} color={t.ink3} selectable>Topic: {state.topic}</Txt>
            </>
          ) : null}

          <Label>What to send</Label>
          <Group>
            <Row title="Cards that wait on you" right={<Toggle label="Cards" value={state.send.cards} onChange={(cards) => save({ send: { cards } }, 'cards')} />} />
            <Row title="Finished jobs" right={<Toggle label="Finished jobs" value={state.send.done} onChange={(done) => save({ send: { done } }, 'done')} />} />
            <Row title="Faults" detail="A failed run or a stuck job" right={<Toggle label="Faults" value={state.send.faults} onChange={(faults) => save({ send: { faults } }, 'faults')} />} />
            <Row title="Say what it is about" detail={state.public ? 'Off keeps card and job titles away from ntfy.sh, where anyone who knows the topic can read it' : 'The title of the card or job in the push'} last right={<Toggle label="Say what it is about" value={state.details} onChange={(details) => save({ details }, 'details')} />} />
          </Group>

          <Label>Server</Label>
          <Group>
            <Row title="ntfy server" detail="ntfy.sh is free. A server of your own keeps pushes in your hands" last>
              <Field value={server} onChangeText={setServer} autoCapitalize="none" autoCorrect={false} keyboardType="url" accessibilityLabel="ntfy server" placeholder="https://ntfy.sh" style={{ backgroundColor: t.control }} />
              <Field value={token} onChangeText={setToken} autoCapitalize="none" autoCorrect={false} secureTextEntry accessibilityLabel="Access token" placeholder={state.hasToken ? 'Access token saved. Type to replace' : 'Access token, for a locked server (optional)'} style={{ backgroundColor: t.control }} />
              <View style={styles.acts}>
                <Button label="Save server" kind="quiet" busy={busy === 'server'} disabled={server.trim() === state.server && !token.trim()} onPress={() => save({ server: server.trim(), ...(token.trim() ? { token: token.trim() } : {}) }, 'server')} />
                {state.hasToken ? <Button label="Remove token" kind="quiet" onPress={() => save({ token: '' }, 'token')} /> : null}
                <Button label="New topic" kind="quiet" busy={busy === 'topic'} onPress={() => save({ topic: 'new' }, 'topic')} />
              </View>
            </Row>
          </Group>
          <Txt size={13} color={t.ink3}>A new topic stops pushes to the old one: subscribe to the new one in ntfy.</Txt>
        </>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { gap: 10, paddingHorizontal: 16 },
  acts: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
