import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { answerAlways, Connection, Question, RuleAsk, RuleScope, RuleTry, tryCardRule } from '../api';
import { AlwaysPick, alwaysPicks, NO_PICKS, ruleAsk, tryLines } from '../cardRules';
import { useLook } from '../theme/prefs';
import { Button, Segmented, Txt } from './kit';

/**
 * "Always for this kind" under a waiting card: the owner picks the answer and whose cards it is for, sees which
 * cards of the last 30 days the rule would have answered, and only then saves it. Saving answers this card too.
 * A card about money, a store release, deleting work that is not merged, final art or a sign-in shows nothing
 * here, and the server refuses a rule for one whatever a screen sends.
 */
export function AlwaysFor({ question, connection, jobId, busy, onSaved }: { question: Question; connection: Connection; jobId: string; busy?: boolean; onSaved: () => void }) {
  const { t } = useLook();
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<RuleScope>({ bot: 'this', project: 'this' });
  const [ask, setAsk] = useState<RuleAsk | null>(null);
  const [found, setFound] = useState<RuleTry | null>(null);
  const [working, setWorking] = useState('');
  const [said, setSaid] = useState('');
  if (!question.rule) return null;
  if (!open) return <Button label="Always for this kind" kind="quiet" onPress={() => setOpen(true)} hint="Save your answer as a rule for every later card of this kind. You see what it would have answered first." />;
  const picks = alwaysPicks(question);
  const reset = () => { setAsk(null); setFound(null); setSaid(''); };
  const tryIt = async (pick: AlwaysPick) => {
    const next = ruleAsk(jobId, question.id, pick, scope);
    setWorking(pick.label);
    setSaid('');
    try {
      setFound(await tryCardRule(connection, next));
      setAsk(next);
    } catch (err) {
      setSaid((err as Error).message);
    }
    setWorking('');
  };
  const save = async () => {
    if (!ask) return;
    setWorking('save');
    try {
      await answerAlways(connection, ask);
      onSaved();
    } catch (err) {
      setSaid((err as Error).message);
    }
    setWorking('');
  };
  return (
    <View style={[styles.box, { backgroundColor: t.card, borderColor: t.edge, borderWidth: t.hair }]}>
      <Txt size={12} weight={700} color={t.ink2}>Always for this kind</Txt>
      <Txt size={14} color={t.ink2}>{`Kind: ${question.rule.words}. The answer you pick is saved as a rule and given to every later card of this kind.`}</Txt>
      {found && ask ? (
        <>
          <Txt size={15} weight={600}>{found.rule.line}</Txt>
          <Txt size={14}>{found.line}</Txt>
          {tryLines(found).map((line) => <Txt key={line} size={13} color={t.ink2}>{line}</Txt>)}
          <Button label="Save rule and answer" onPress={save} busy={working === 'save'} disabled={busy} />
          <Button label="Change it" kind="quiet" onPress={reset} disabled={working === 'save'} />
        </>
      ) : (
        <>
          <Segmented value={scope.bot} options={[{ id: 'this', name: 'This bot' }, { id: 'any', name: 'Any bot' }]} onChange={(bot) => setScope({ ...scope, bot })} />
          <Segmented value={scope.project} options={[{ id: 'this', name: 'This project' }, { id: 'any', name: 'Any project' }]} onChange={(project) => setScope({ ...scope, project })} />
          {picks.length ? picks.map((pick) => (
            <Button key={pick.label} label={`Always: ${pick.label}`} kind="quiet" busy={working === pick.label} disabled={Boolean(working) || busy} onPress={() => tryIt(pick)} />
          )) : <Txt size={14} color={t.ink2}>{NO_PICKS}</Txt>}
          <Button label="Close" kind="quiet" onPress={() => { reset(); setOpen(false); }} />
        </>
      )}
      {said ? <Txt size={14} color={t.bad} accessibilityLiveRegion="polite">{said}</Txt> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderRadius: 18, gap: 8, padding: 14 },
});
