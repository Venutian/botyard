/**
 * The PC's screen, view only: a new picture about every second while this is open, after the fingerprint.
 * The PC logs each phone that looks. There is no control from here (studio/server/lib/screen.mjs says why).
 */
import { useEffect, useRef, useState } from 'react';
import { AppState, Image, StyleSheet, View } from 'react-native';
import Live from '../../modules/botyard-live';
import { Connection, screenFrame } from '../api';
import { Nav } from '../crew';
import { useLook } from '../theme/prefs';
import { Button, Txt } from '../ui/kit';
import { Page } from '../ui/page';

const EVERY_MS = 1000;

export function ScreenScreen({ connection, nav }: { connection: Connection; nav: Nav }) {
  const { t } = useLook();
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [frame, setFrame] = useState<{ uri: string; w: number; h: number } | null>(null);
  const [error, setError] = useState('');
  const count = useRef(0);

  const ask = () => {
    setAllowed(null);
    (Live ? Live.authenticate('Show the PC\'s screen') : Promise.resolve(false)).then(setAllowed, () => setAllowed(false));
  };
  useEffect(ask, []);

  useEffect(() => {
    if (!allowed) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const next = async () => {
      if (stop || AppState.currentState !== 'active') { timer = setTimeout(next, EVERY_MS); return; }
      const n = (count.current += 1);
      try {
        const shown = await screenFrame(connection, n);
        Image.getSize(shown, (w, h) => !stop && setFrame({ uri: shown, w, h }), () => undefined);
        setError('');
      } catch (err) {
        setError((err as Error).message);
      }
      if (!stop) timer = setTimeout(next, EVERY_MS);
    };
    next();
    return () => { stop = true; if (timer) clearTimeout(timer); };
  }, [allowed, connection]);

  return (
    <Page title="PC screen" note="View only, about one picture a second" onBack={nav.back} error={error}>
      {allowed === false ? (
        <View style={styles.gap}>
          <Txt size={14} color={t.ink2}>The screen opens after your fingerprint. A phone with no screen lock cannot open it.</Txt>
          <Button label="Try again" kind="quiet" onPress={ask} />
        </View>
      ) : null}
      {allowed && frame ? <Image source={{ uri: frame.uri }} fadeDuration={0} resizeMode="contain" accessibilityLabel="The PC's screen" style={[styles.shot, { aspectRatio: frame.w / frame.h, borderColor: t.line }]} /> : null}
      {allowed && !frame && !error ? <Txt size={14} color={t.ink2}>Waking the PC's screen…</Txt> : null}
    </Page>
  );
}

const styles = StyleSheet.create({
  gap: { gap: 12 },
  shot: { width: '100%', borderWidth: 1, borderRadius: 8 },
});
