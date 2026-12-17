import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { asideWords, factsShown, SNOOZE_CHOICES } from '../cardActs';
import type { SnoozeChoice } from '../cardActs';
import { useLook } from '../theme/prefs';
import { Button, Txt } from './kit';

/**
 * What a card says will happen, above its answer: the steps as a numbered list, then its cost, its risk and how
 * to undo it, each that is said. A card only the owner may answer that does not say how to undo it says so in
 * amber. Nothing at all when the card says none of it (cardActs.ts, factsShown).
 */
export function CardFacts({ facts, must }: { facts?: unknown; must?: boolean }) {
  const { t } = useLook();
  const shown = factsShown(facts, must);
  if (!shown) return null;
  return (
    <View style={[styles.box, { backgroundColor: t.control, borderColor: t.line, borderRadius: t.r.button }]}>
      {shown.what.length ? (
        <View style={styles.part}>
          <Txt size={13} weight={700}>What happens</Txt>
          {shown.what.map((step, n) => (
            <View key={n} style={styles.step}>
              <Txt size={14} weight={600} color={t.ink2} style={styles.number}>{`${n + 1}.`}</Txt>
              <Txt size={14} style={styles.flex}>{step}</Txt>
            </View>
          ))}
        </View>
      ) : null}
      {shown.rows.map((row) => (
        <Txt key={row.label} size={14} color={row.warn ? t.warn : t.ink}>
          <Txt size={14} weight={700} color={row.warn ? t.warn : t.ink}>{`${row.label}: `}</Txt>
          {row.text}
        </Txt>
      ))}
    </View>
  );
}

/**
 * "Later" on a waiting card: set it aside for an hour, until tomorrow at 9:00 or until Monday at 9:00. A card
 * set aside says until when, offers to bring it back, and can still be answered meanwhile.
 */
export function Later({ until, busy, onSnooze }: { until?: string; busy?: boolean; onSnooze: (choice: SnoozeChoice) => void }) {
  const { t } = useLook();
  const [open, setOpen] = useState(false);
  if (until) {
    return (
      <View style={styles.part}>
        <Txt size={13} weight={600} color={t.ink2}>{asideWords(until) || 'Set aside for now'}</Txt>
        <Button label="Bring it back" kind="quiet" busy={busy} onPress={() => onSnooze('back')} />
      </View>
    );
  }
  if (!open) return <Button label="Later" kind="ghost" icon="clock" onPress={() => setOpen(true)} />;
  return (
    <View style={styles.part}>
      <Txt size={13} weight={600} color={t.ink2}>Set it aside until</Txt>
      <View style={styles.choices}>
        {SNOOZE_CHOICES.map((choice) => (
          <Button key={choice.id} label={choice.label} kind="quiet" disabled={busy} onPress={() => { setOpen(false); onSnooze(choice.id); }} />
        ))}
      </View>
      <Button label="Not now" kind="ghost" onPress={() => setOpen(false)} />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: 1, gap: 6, paddingHorizontal: 12, paddingVertical: 10 },
  part: { gap: 6 },
  step: { flexDirection: 'row', gap: 6 },
  number: { minWidth: 18 },
  flex: { flex: 1 },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
