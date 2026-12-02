/**
 * The look at the whole change before it lands (docs/diff-review.md), on the phone: the service sends the review as
 * view blocks (the checks, the brief, the diff) and this screen draws them with the own-page parts, with a tap on a
 * line for a comment. Approve and land, send back with the comments as the builder's next brief, or reject.
 */
import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { answerTripReview, Connection, getTripReview, ReviewComment } from '../api';
import { Nav } from '../crew';
import { readView } from '../ownView';
import { useLook } from '../theme/prefs';
import { ask } from '../ui/ask';
import { DiffView, LineRef, lineKey } from '../ui/Diff';
import { useAct } from '../ui/form';
import { Button, Field, Group, Label, Txt } from '../ui/kit';
import { Line, Page, useLoad } from '../ui/page';
import { BlockView } from './OwnPage';

const where = (c: { path: string; line: number; side: string }) => `${c.path}:${c.line}${c.side === 'old' ? ' (before)' : ''}`;

export function TripReviewScreen({ id, connection, nav }: { id: string; connection: Connection; nav: Nav }) {
  const { t } = useLook();
  const { data, error, load } = useLoad(() => getTripReview(connection, id), [connection, id]);
  const { busy, run } = useAct();
  const [comments, setComments] = useState<ReviewComment[]>([]);
  const [picked, setPicked] = useState<LineRef | null>(null);
  const [words, setWords] = useState('');
  const [note, setNote] = useState('');
  const view = useMemo(() => readView(data?.view), [data]);
  const marked = useMemo(() => new Set(comments.map((c) => lineKey(c))), [comments]);
  const review = data?.review;
  const can = review?.can;

  const pick = (ref: LineRef) => {
    setPicked(ref);
    setWords(comments.find((c) => lineKey(c) === lineKey(ref))?.text ?? '');
  };
  const keep = () => {
    if (!picked) return;
    const rest = comments.filter((c) => lineKey(c) !== lineKey(picked));
    setComments(words.trim() ? [...rest, { ...picked, text: words.trim() }] : rest);
    setPicked(null);
    setWords('');
  };
  const answer = (action: 'approve' | 'back' | 'stop') => run(action, async () => {
    await answerTripReview(connection, id, { action, note, comments: action === 'back' ? comments : [] });
    setComments([]); setNote('');
    nav.back();
  }, 'That did not reach the trip');

  const composer = picked ? (
    <View style={[styles.box, { borderColor: t.accent, backgroundColor: t.card }]}>
      <Txt size={14} weight={600}>{`Comment on ${where(picked)}`}</Txt>
      <Field value={words} onChangeText={setWords} multiline maxLength={2000} placeholder="What to change on this line" autoFocus />
      <View style={styles.row}>
        <Button label={words.trim() ? 'Keep the comment' : 'Take it away'} onPress={keep} />
        <Button label="Cancel" kind="quiet" onPress={() => { setPicked(null); setWords(''); }} />
      </View>
    </View>
  ) : null;

  return (
    <Page title={view.title || 'The change'} note={view.note || undefined} onBack={nav.back} onRefresh={load} error={error} loading={!data}>
      {data ? (
        <>
          {view.blocks.map((b, i) => (b.kind === 'diff'
            ? <View key={i} style={styles.gap}>
                <DiffView title={b.title} files={b.files} cut={b.cut} comments={marked} picked={picked ? lineKey(picked) : ''} onLine={can?.back ? pick : undefined} />
                {composer}
              </View>
            : <BlockView key={i} block={b} choose={() => {}} onOpen={() => {}} connection={connection} page="" reload={load} />))}

          {can?.approve ? (
            <View style={[styles.box, { borderColor: t.warn, backgroundColor: t.card }]}>
              <Txt size={16} weight={700}>Your answer</Txt>
              {comments.length ? (
                <>
                  <Label>{`Your comments (${comments.length})`}</Label>
                  <Group>
                    {comments.map((c, i) => <Line key={lineKey(c)} title={where(c)} detail={c.text} onPress={() => pick(c)} last={i === comments.length - 1} />)}
                  </Group>
                </>
              ) : null}
              <Field label="Note for the builder" value={note} onChangeText={setNote} multiline maxLength={4000} placeholder="What to change, in your words (optional with comments)" />
              <Button label="Approve and land" busy={busy === 'approve'} disabled={Boolean(busy)}
                onPress={() => ask('Approve and land?', `It is merged into ${review?.main || 'main'} now. Nothing is pushed.`, 'Land it', () => { answer('approve'); })} />
              <Button label={comments.length ? `Send back with ${comments.length} comment${comments.length === 1 ? '' : 's'}` : 'Send back with the note'} kind="quiet" busy={busy === 'back'}
                disabled={Boolean(busy) || (!note.trim() && !comments.length)} onPress={() => { answer('back'); }} />
              <Button label="Reject" kind="danger" busy={busy === 'stop'} disabled={Boolean(busy)}
                onPress={() => ask('Reject this work?', 'The request stops and nothing is merged. Its jobs and branch are kept.', 'Reject', () => { answer('stop'); })} />
            </View>
          ) : <Txt size={13} color={t.ink3}>Nothing waits for an answer on this change now.</Txt>}
        </>
      ) : null}
    </Page>
  );
}

const styles = StyleSheet.create({
  gap: { gap: 8 },
  box: { borderWidth: 2, borderRadius: 12, padding: 12, gap: 10 },
  row: { flexDirection: 'row', gap: 10, flexWrap: 'wrap' },
});
