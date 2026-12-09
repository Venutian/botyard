/**
 * The first screen: pair this phone with a PC. A pairing link pasted whole is the way that works
 * from anywhere; the address and token typed by hand work on home Wi-Fi.
 */
import { useState } from 'react';
import { KeyboardAvoidingView, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Connection, connectByHand, connectFromLink } from '../api';
import { BotBadge } from '../mascot/BotBadge';
import { portraitOf } from '../mascot/look';
import { holdsLink } from '../pairLink';
import { useLook } from '../theme/prefs';
import { Button, Field, Title, Txt } from '../ui/kit';

const HOST = portraitOf({ name: 'Lead', role: 'lead' });

/** `problem` is what went wrong with a link opened from outside the app (the camera), said here. */
export function ConnectScreen({ onConnect, problem = '' }: { onConnect: (connection: Connection) => void; problem?: string }) {
  const { t } = useLook();
  const insets = useSafeAreaInsets();
  const [link, setLink] = useState('');
  const [host, setHost] = useState('');
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'' | 'link' | 'hand'>('');

  const connect = async (how: 'link' | 'hand', make: () => Promise<Connection>) => {
    setBusy(how);
    setError('');
    try {
      onConnect(await make());
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  };
  // A link pasted into the address field is still a link.
  const byHand = () => (holdsLink(host) ? connect('hand', () => connectFromLink(host)) : connect('hand', () => connectByHand(host, token)));
  const said = error || problem;

  return (
    <KeyboardAvoidingView behavior="padding" style={styles.fill}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.page, { paddingTop: insets.top + 48, paddingBottom: insets.bottom + 32 }]}>
        <View style={styles.hero}>
          <BotBadge who={HOST} size={96} state="waiting" />
        </View>
        <Title>Botyard</Title>
        <Txt size={14} color={t.ink2}>Scan the pairing code on your PC with the camera. Or copy the pairing link there and paste it here: that works from anywhere.</Txt>
        <Field label="Pairing link" value={link} onChangeText={setLink} autoCapitalize="none" autoCorrect={false} placeholder="botyard://connect?..." />
        <Button label="Pair with this link" onPress={() => connect('link', () => connectFromLink(link))} busy={busy === 'link'} disabled={!link.trim() || busy === 'hand'} />
        {said ? <Txt color={t.bad} accessibilityLiveRegion="polite">{said}</Txt> : null}
        <Txt size={14} color={t.ink2}>On the same Wi-Fi as the PC, you can type its address and a token instead.</Txt>
        <Field label="PC address" value={host} onChangeText={setHost} autoCapitalize="none" autoCorrect={false} placeholder="192.168.0.2:5288" />
        <Field label="Token" value={token} onChangeText={setToken} autoCapitalize="none" autoCorrect={false} secureTextEntry placeholder="Pairing token" />
        <Button label="Connect" kind="quiet" onPress={byHand} busy={busy === 'hand'} disabled={!host.trim() || (!token.trim() && !holdsLink(host)) || busy === 'link'} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  page: { gap: 14, paddingHorizontal: 22 },
  hero: { alignItems: 'center', marginBottom: 12 },
});
