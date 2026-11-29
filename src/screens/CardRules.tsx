import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CardRules, Connection, getCardRules, removeCardRule } from '../api';
import { Nav } from '../crew';
import { useLook } from '../theme/prefs';
import { ask, tell } from '../ui/ask';
import { Button, GlassButton, Group, Label, Row, Title, Txt } from '../ui/kit';

/**
 * Standing rules: the answers given with "Always for this kind", each with the cards it is for, how often it
 * was used, and Remove. A removed rule stops at once; the cards it answered stay answered.
 */
export function CardRulesScreen({ connection, nav }: { connection: Connection; nav: Nav }) {
  const { t } = useLook();
  const insets = useSafeAreaInsets();
  const [state, setState] = useState<CardRules | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setState(await getCardRules(connection));
      setError('');
    } catch (err) {
      setError((err as Error).message);
    }
  }, [connection]);

  useEffect(() => {
    load();
  }, [load]);

  const remove = async (id: string) => {
    try {
      setState(await removeCardRule(connection, id));
    } catch (err) {
      tell('The rule was not removed', (err as Error).message);
    }
  };
  const never = state ? state.kinds.filter((kind) => !kind.rule).map((kind) => kind.words.toLowerCase()).join(', ') : '';

  return (
    <ScrollView contentContainerStyle={[styles.page, { paddingTop: insets.top + 8, paddingBottom: insets.bottom + 24 }]}>
      <GlassButton icon="back" label="Back" onPress={nav.back} />
      <Title>Standing rules</Title>
      <Txt color={t.ink2}>Answers you gave with "Always for this kind". A card that matches a rule is answered at once and listed under Decided for you on the home screen, where you can take it back.</Txt>
      {error ? <Txt color={t.bad}>{error}</Txt> : null}
      {!state && !error ? <ActivityIndicator color={t.accent} /> : null}
      {state ? (
        <>
          <Label>Rules</Label>
          {state.rules.length ? (
            <Group>
              {state.rules.map((rule, index) => (
                <Row
                  key={rule.id}
                  title={`${rule.kindWords}: ${rule.answerWords}`}
                  detail={`From ${rule.bot || 'any bot'}, in ${rule.project || 'any project'}. ${rule.used}.`}
                  last={index === state.rules.length - 1}
                  right={<Button label="Remove" kind="danger" onPress={() => ask('Remove this rule?', 'It stops now. Cards it already answered stay answered.', 'Remove', () => remove(rule.id))} />}
                />
              ))}
            </Group>
          ) : <Txt color={t.ink2}>No rule yet. Open a card and choose "Always for this kind" to make one.</Txt>}
          {never ? <Txt size={14} color={t.ink2}>{`No rule can be made for: ${never}. You answer each of those yourself.`}</Txt> : null}
        </>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { gap: 10, paddingHorizontal: 16 },
});
