/**
 * A code change drawn on the phone (the `diff` view block, src/ownView.ts): one row per file with what it added and
 * took out; a tap opens its hunks, each line with its number and its words in syntax colour. Long lines scroll
 * sideways inside the file, so the page itself never does. When `onLine` is given, a tap on a line picks it for a
 * comment, and lines that have one are marked.
 */
import { memo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { CodeKind, DiffFile, DiffLine } from '../ownView';
import { alpha } from '../theme/color';
import { useLook } from '../theme/prefs';
import { Icon } from './Icon';
import { Group, Label, Txt } from './kit';

/** Where a comment sits: the file, the line's number on the side it is on, and that side. */
export type LineRef = { path: string; line: number; side: 'new' | 'old' };
export const lineKey = (r: LineRef) => `${r.path}:${r.side}:${r.line}`;
export const refOf = (path: string, l: DiffLine): LineRef | null => (l.n !== null ? { path, line: l.n, side: 'new' } : l.o !== null ? { path, line: l.o, side: 'old' } : null);

/** Files open from the start: a small change is read straight down; a big one opens file by file. */
const OPEN_AT_FIRST = 3;

function useInk() {
  const { t } = useLook();
  return (kind: CodeKind) => (kind === 'k' ? t.accentText : kind === 's' ? t.good : kind === 'c' ? t.ink3 : kind === 'n' ? t.warn : t.ink);
}

const Code = memo(function Code({ line, marked, picked, onPress }: { line: DiffLine; marked: boolean; picked: boolean; onPress?: () => void }) {
  const { t } = useLook();
  const ink = useInk();
  const paint = line.m === '+' ? alpha(t.good.slice(0, 7), 0.14) : line.m === '-' ? alpha(t.bad.slice(0, 7), 0.14) : 'transparent';
  const body = (
    <View style={[styles.line, { backgroundColor: picked ? alpha(t.accent.slice(0, 7), 0.28) : paint }]}>
      <Text style={[styles.num, { color: t.ink3 }]}>{line.o ?? ''}</Text>
      <Text style={[styles.num, { color: t.ink3 }]}>{line.n ?? ''}</Text>
      <Text style={[styles.mark, { color: line.m === '+' ? t.good : line.m === '-' ? t.bad : t.ink3 }]}>{marked ? '●' : line.m}</Text>
      <Text style={[styles.code, { color: t.ink }]}>
        {line.t.length ? line.t.map(([kind, text], i) => <Text key={i} style={{ color: ink(kind), fontStyle: kind === 'c' ? 'italic' : 'normal' }}>{text}</Text>) : ' '}
      </Text>
    </View>
  );
  if (!onPress) return body;
  return (
    <Pressable onPress={onPress} accessibilityRole="button"
      accessibilityLabel={`${line.m === '+' ? 'Added' : line.m === '-' ? 'Taken out' : 'Kept'} line ${line.n ?? line.o}: ${line.t.map((p) => p[1]).join('')}${marked ? '. Has your comment' : ''}`}
      accessibilityHint="Comment on this line">
      {body}
    </Pressable>
  );
});

function FileView({ file, open: startOpen, last, comments, picked, onLine }: { file: DiffFile; open: boolean; last: boolean; comments: Set<string>; picked: string; onLine?: (ref: LineRef) => void }) {
  const { t } = useLook();
  const [open, setOpen] = useState(startOpen);
  const name = file.path.split('/').pop() || file.path;
  const folder = file.path.slice(0, file.path.length - name.length);
  const says = file.status === 'added' ? 'New file' : file.status === 'removed' ? 'Removed' : '';
  return (
    <View style={!last && { borderBottomColor: t.line, borderBottomWidth: StyleSheet.hairlineWidth }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open, disabled: file.binary }} disabled={file.binary}
        accessibilityLabel={file.binary ? `${file.path}, a binary file` : `${file.path}, ${file.added} lines added, ${file.removed} taken out`}
        onPress={() => setOpen(!open)} style={styles.file}>
        <View style={styles.flex}>
          <Txt size={15} weight={600} numberOfLines={1}>{name}</Txt>
          <Txt size={12} color={t.ink3} numberOfLines={1}>{[folder, says].filter(Boolean).join(' · ')}</Txt>
        </View>
        {file.binary ? <Txt size={13} color={t.ink3}>Binary file</Txt> : (
          <Txt size={13}><Txt size={13} color={t.good}>+{file.added}</Txt> <Txt size={13} color={t.bad}>-{file.removed}</Txt></Txt>
        )}
        {file.binary ? null : <View style={{ transform: [{ rotate: open ? '90deg' : '0deg' }] }}><Icon name="chevron" size={16} color={t.ink3} /></View>}
      </Pressable>
      {open ? (
        <ScrollView horizontal showsHorizontalScrollIndicator>
          <View style={styles.hunks}>
            {file.hunks.map((h, hi) => (
              <View key={hi}>
                <Text style={[styles.header, { color: t.accentText, backgroundColor: t.control }]}>{h.header}</Text>
                {h.lines.map((l, li) => {
                  const ref = refOf(file.path, l);
                  const key = ref ? lineKey(ref) : '';
                  return <Code key={li} line={l} marked={comments.has(key)} picked={key !== '' && key === picked} onPress={onLine && ref ? () => onLine(ref) : undefined} />;
                })}
              </View>
            ))}
            {file.cut ? <Txt size={12} color={t.warn}>The rest of this file is too long for the phone.</Txt> : null}
          </View>
        </ScrollView>
      ) : null}
    </View>
  );
}

/** The whole change: its files in one group. */
export function DiffView({ title, files, cut, comments = new Set(), picked = '', onLine }: { title?: string; files: DiffFile[]; cut?: boolean; comments?: Set<string>; picked?: string; onLine?: (ref: LineRef) => void }) {
  const { t } = useLook();
  return (
    <View style={styles.gap}>
      {title ? <Label>{title}</Label> : null}
      {onLine ? <Txt size={13} color={t.ink2}>Tap a line to comment on it.</Txt> : null}
      <Group>
        {files.map((f, i) => <FileView key={f.path} file={f} open={files.length <= OPEN_AT_FIRST} last={i === files.length - 1} comments={comments} picked={picked} onLine={onLine} />)}
      </Group>
      {cut ? <Txt size={13} color={t.warn}>Some of this change is too long for the phone. The PC shows all of it.</Txt> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  gap: { gap: 8 },
  file: { alignItems: 'center', flexDirection: 'row', gap: 10, minHeight: 56, paddingHorizontal: 14, paddingVertical: 9 },
  hunks: { paddingBottom: 10, minWidth: '100%' },
  header: { fontFamily: 'monospace', fontSize: 11, lineHeight: 20, paddingHorizontal: 8 },
  line: { flexDirection: 'row', minHeight: 22, alignItems: 'flex-start' },
  num: { fontFamily: 'monospace', fontSize: 11, lineHeight: 20, textAlign: 'right', width: 34, paddingRight: 4 },
  mark: { fontFamily: 'monospace', fontSize: 12, lineHeight: 20, textAlign: 'center', width: 16 },
  code: { fontFamily: 'monospace', fontSize: 12, lineHeight: 20, paddingRight: 12 },
});
