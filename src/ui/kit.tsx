import * as Haptics from 'expo-haptics';
import { ReactNode, Ref, useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleProp,
  StyleSheet,
  Text,
  TextInput,
  TextInputProps,
  TextProps,
  View,
  ViewStyle,
} from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { hexToHue, hsl, inkOn, isHex, mix } from '../theme/color';
import { Weight } from '../theme/fonts';
import { Theme, useLook } from '../theme/prefs';
import { DESCRIBE } from './describe';
import { Icon, IconName } from './Icon';

/** Browsers ring a focused field. The app has no such ring on a phone, so the PC build drops it too. */
export const plainField = (Platform.OS === 'web' ? { outlineStyle: 'none' } : {}) as object;

/**
 * A card: one thing with a few facts and its own actions. A raised ground with a hairline edge and a
 * soft shadow. Screens that draw a card of their own spread this, so every card is the same card.
 */
export const cardOf = (t: Theme): ViewStyle => ({ backgroundColor: t.card, borderColor: t.line, borderRadius: t.r.card, borderWidth: 1, boxShadow: t.shadow });

/** The edge of the one main action: the fill, a shade darker. */
const goEdge = (t: Theme) => mix(t.go, '#000000', 0.3);

export function useTap() {
  const { p } = useLook();
  return useCallback((kind: 'select' | 'light' | 'done' = 'select') => {
    if (!p.haptics || Platform.OS === 'web') return;
    if (kind === 'select') Haptics.selectionAsync().catch(() => undefined);
    if (kind === 'light') Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
    if (kind === 'done') Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
  }, [p.haptics]);
}

export function Txt({ size = 15, weight = 400, color, style, ...rest }: TextProps & { size?: number; weight?: Weight; color?: string }) {
  const { t, font } = useLook();
  return <Text {...rest} style={[{ color: color ?? t.ink, fontSize: size, lineHeight: Math.round(size * 1.4) }, font(weight), style]} />;
}

/** A screen's title, in the sign face. */
export function Title({ children }: { children: ReactNode }) {
  return <Sign accessibilityRole="header" size={28} style={styles.title}>{children}</Sign>;
}

/** A name, a job code, a heading or a big number in the sign face (the bold body font until it has loaded). */
export function Sign({ size = 18, color, style, ...rest }: TextProps & { size?: number; color?: string }) {
  const { t, sign } = useLook();
  return <Text {...rest} style={[{ color: color ?? t.ink, fontSize: size, lineHeight: Math.round(size * 1.2) }, sign(), style]} />;
}

/** A section's heading: what the rows under it are. */
export function Label({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.label, style]}><Sign accessibilityRole="header" size={17}>{children}</Sign></View>;
}

/**
 * An icon on its own: its label names it, its hint says what pressing it does. `kind` is how loud it is:
 * the screen's one main action (`primary`), a quiet button with an edge, or bare (`ghost`, a way back).
 */
export function GlassButton({ icon, label, onPress, size = 42, hint, dot, kind = 'quiet' }: { icon: IconName; label: string; onPress: () => void; size?: number; hint?: string; /** A small mark in the corner: something new behind it. */ dot?: boolean; kind?: 'quiet' | 'primary' | 'ghost' }) {
  const { t } = useLook();
  const tap = useTap();
  const ink = kind === 'primary' ? t.goInk : kind === 'ghost' ? t.ink2 : t.ink;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      hitSlop={6}
      onPress={() => {
        tap();
        onPress();
      }}
      style={({ pressed }) => [
        styles.center,
        { width: size, height: size, borderRadius: t.r.button },
        kind === 'primary' && { backgroundColor: t.go, borderColor: goEdge(t), borderWidth: 1, boxShadow: t.shadow },
        kind === 'quiet' && { backgroundColor: t.card, borderColor: t.lineStrong, borderWidth: 1, boxShadow: t.shadow },
        pressed && (kind === 'ghost' ? { backgroundColor: t.control } : styles.pressed),
      ]}
    >
      <Icon name={icon} size={Math.round(size * 0.48)} color={ink} />
      {dot ? <View style={[styles.dot, { backgroundColor: t.go, borderColor: t.app }]} /> : null}
    </Pressable>
  );
}

/**
 * A button. `primary` is the one main action of a screen or a card, in the owner's yellow; `quiet` has an edge on a
 * raised ground; `ghost` has no ground; `danger` removes or stops something. `hint` is a short line that says what
 * pressing it does, written under it so a phone shows it too.
 */
export function Button({ label, onPress, kind = 'primary', busy, disabled, icon, hint }: { label: string; onPress: () => void; kind?: 'primary' | 'quiet' | 'ghost' | 'danger'; busy?: boolean; disabled?: boolean; icon?: IconName; hint?: string }) {
  const { p, t } = useLook();
  const tap = useTap();
  const ink = kind === 'primary' ? t.goInk : kind === 'danger' ? t.bad : kind === 'ghost' ? t.ink2 : t.ink;
  const press = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled: Boolean(busy || disabled), busy: Boolean(busy) }}
      disabled={busy || disabled}
      onPress={() => {
        tap('light');
        onPress();
      }}
      style={({ pressed }) => [
        styles.button,
        { borderRadius: t.r.button },
        kind === 'primary' && { backgroundColor: t.go, borderColor: goEdge(t), boxShadow: t.shadow },
        kind === 'quiet' && { backgroundColor: t.card, borderColor: t.lineStrong, boxShadow: t.shadow },
        kind === 'danger' && { backgroundColor: t.card, borderColor: mix(t.lineStrong, t.bad, 0.45), boxShadow: t.shadow },
        pressed && (kind === 'ghost' ? { backgroundColor: t.control } : styles.pressed),
        (busy || disabled) && styles.off,
      ]}
    >
      {busy ? <ActivityIndicator color={ink} /> : (
        <>
          {icon ? <Icon name={icon} size={17} color={ink} /> : null}
          <Txt size={14} weight={kind === 'primary' ? 700 : 600} color={ink} style={styles.buttonText}>{label}</Txt>
        </>
      )}
    </Pressable>
  );
  return hint && p.explain ? <View style={styles.hinted}>{press}<Txt size={13} color={t.ink2}>{hint}</Txt></View> : press;
}

/** A way to another screen, as a quiet button: its icon and its name. */
export function Shortcut({ icon, label, onPress, hint }: { icon: IconName; label: string; onPress: () => void; hint?: string }) {
  const { t } = useLook();
  const tap = useTap();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      onPress={() => {
        tap();
        onPress();
      }}
      style={({ pressed }) => [styles.shortcut, { backgroundColor: pressed ? t.control : t.card, borderColor: t.line, borderRadius: t.r.button }]}
    >
      <Icon name={icon} size={18} color={t.ink2} weight={1.8} />
      <Txt size={14} weight={600} numberOfLines={1} style={styles.buttonText}>{label}</Txt>
    </Pressable>
  );
}

/** A grouped card of settings rows, with a line between them. */
export function Group({ children }: { children: ReactNode }) {
  const { t } = useLook();
  return <View style={[cardOf(t), styles.group]}>{children}</View>;
}

export function Row({ title, detail, right, onPress, last, children }: { title: string; detail?: string; right?: ReactNode; onPress?: () => void; last?: boolean; children?: ReactNode }) {
  const { t } = useLook();
  const body = (
    <View style={[styles.row, !last && { borderBottomColor: t.line, borderBottomWidth: 1 }]}>
      <View style={styles.rowHead}>
        <View style={styles.flex}>
          <Txt size={15} weight={600}>{title}</Txt>
          {detail ? <Txt size={13} color={t.ink2}>{detail}</Txt> : null}
        </View>
        {right}
      </View>
      {children}
    </View>
  );
  return onPress ? <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => pressed && { backgroundColor: t.control }}>{body}</Pressable> : body;
}

const TRAVEL = 18;

export function Toggle({ value, onChange, label, hint }: { value: boolean; onChange: (next: boolean) => void; label: string; hint?: string }) {
  const { t } = useLook();
  const tap = useTap();
  const travel = useRef(new Animated.Value(value ? 1 : 0)).current;
  useEffect(() => {
    Animated.spring(travel, { toValue: value ? 1 : 0, useNativeDriver: Platform.OS !== 'web', speed: 24, bounciness: 4 }).start();
  }, [value, travel]);
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ checked: value }}
      onPress={() => {
        tap();
        onChange(!value);
      }}
      hitSlop={9}
      style={[styles.track, { backgroundColor: value ? t.goodPaint : t.edge }]}
    >
      <Animated.View style={[styles.knob, { boxShadow: t.shadow, transform: [{ translateX: travel.interpolate({ inputRange: [0, 1], outputRange: [0, TRAVEL] }) }] }]} />
    </Pressable>
  );
}

/** A choice of one, as tabs: what one screen shows. */
export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: { id: T; name: string }[]; onChange: (next: T) => void }) {
  const { t } = useLook();
  const tap = useTap();
  return (
    <View style={[styles.segments, { backgroundColor: t.control, borderColor: t.line, borderRadius: t.r.button }]}>
      {options.map((option) => {
        const active = option.id === value;
        return (
          <Pressable
            key={option.id}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            hitSlop={{ top: 4, bottom: 4 }}
            onPress={() => {
              tap();
              onChange(option.id);
            }}
            style={[styles.segment, { borderRadius: t.r.button - 2 }, active && { backgroundColor: t.card, boxShadow: t.shadow }]}
          >
            <Txt size={13} weight={active ? 700 : 600} color={active ? t.ink : t.ink2} numberOfLines={1}>{option.name}</Txt>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * A row of filter chips. `hints` says in a short line what each chip shows; the chosen chip's line is written under
 * the row, so a phone (which has no hover) never leaves a filter unexplained.
 */
export function Chips<T extends string>({ value, options, onChange, styleFor, hints }: { value: T; options: { id: T; name: string }[]; onChange: (next: T) => void; styleFor?: (id: T) => object; hints?: Partial<Record<T, string>> }) {
  const { p, t } = useLook();
  const tap = useTap();
  const said = p.explain ? hints?.[value] : undefined;
  const row = (
    <View style={styles.chips}>
      {options.map((option) => {
        const active = option.id === value;
        return (
          <Pressable
            key={option.id}
            accessibilityRole="button"
            accessibilityHint={hints?.[option.id]}
            accessibilityState={{ selected: active }}
            hitSlop={{ top: 4, bottom: 4 }}
            onPress={() => {
              tap();
              onChange(option.id);
            }}
            style={({ pressed }) => [styles.chip, { borderRadius: t.r.chip, backgroundColor: active ? t.ink : t.card, borderColor: active ? t.ink : t.lineStrong }, pressed && !active && { backgroundColor: t.control }]}
          >
            <Txt size={13} weight={active ? 700 : 600} color={active ? t.app : t.ink2} style={styleFor?.(option.id)}>{option.name}</Txt>
          </Pressable>
        );
      })}
    </View>
  );
  return said ? <View style={styles.chipsBox}>{row}<Txt size={13} color={t.ink2}>{said}</Txt></View> : row;
}

/** Anything pressable with its description written under it: a phone has no hover, so the words stay on screen. */
export function Hinted({ hint, children }: { hint: string; children: ReactNode }) {
  const { p, t } = useLook();
  if (!p.explain) return <>{children}</>;
  return (
    <View style={styles.hintedFit}>
      {children}
      <Txt size={13} color={t.ink2}>{hint}</Txt>
    </View>
  );
}

/**
 * "What these words mean": a fold that lists the status words on the screen, each with its description from
 * describe.ts. A phone has no hover, so this is where a tag such as Checking or Blocked is explained. Only the
 * words given are listed; a word with no description is skipped, and a fold with nothing to say is not drawn.
 */
export function Words({ words, from = DESCRIBE.status, title = 'What these words mean' }: { words: string[]; from?: Record<string, string>; title?: string }) {
  const { t } = useLook();
  const [open, setOpen] = useState(false);
  const lines = [...new Set(words)].filter((w) => from[w]);
  if (!lines.length) return null;
  return (
    <View style={styles.words}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityHint={open ? 'Hides the list' : 'Shows what each word means'} hitSlop={8} onPress={() => setOpen(!open)} style={({ pressed }) => [styles.wordsHead, pressed && styles.dim]}>
        <Txt size={13} color={t.ink2}>{title}</Txt>
        <Icon name={open ? 'up' : 'down'} size={14} color={t.ink3} />
      </Pressable>
      {open ? lines.map((w) => <Txt key={w} size={13} color={t.ink2}>{from[w]}</Txt>) : null}
    </View>
  );
}

const THUMB = 24;

export function Slider({ value, min, max, onChange, label, track }: { value: number; min: number; max: number; onChange: (next: number) => void; label: string; track?: ReactNode }) {
  const { t } = useLook();
  const [width, setWidth] = useState(0);
  const live = useRef({ width: 0, start: 0, onChange, min, max });
  live.current = { ...live.current, width, onChange, min, max };

  const move = (x: number) => {
    const { width: w, min: lo, max: hi, onChange: change } = live.current;
    if (!w) return;
    const share = Math.min(1, Math.max(0, (x - THUMB / 2) / (w - THUMB)));
    change(lo + share * (hi - lo));
  };

  const pan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    // The settings list must not take the drag away and scroll instead.
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: (event) => {
      live.current.start = event.nativeEvent.locationX;
      move(live.current.start);
    },
    onPanResponderMove: (_, gesture) => move(live.current.start + gesture.dx),
  })).current;

  const share = (value - min) / (max - min);
  return (
    <View
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ min, max, now: Math.round(value * 100) / 100 }}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={styles.slider}
      {...pan.panHandlers}
    >
      <View pointerEvents="none" style={[styles.sliderTrack, { backgroundColor: t.control, borderColor: t.line }]}>
        {track ?? <View style={{ backgroundColor: t.accent, height: '100%', width: `${share * 100}%` }} />}
      </View>
      <View pointerEvents="none" style={[styles.thumb, { left: share * Math.max(0, width - THUMB), borderColor: t.edge, boxShadow: t.shadow }]} />
    </View>
  );
}

function HueTrack() {
  const hues = [0, 60, 120, 180, 240, 300, 360];
  return (
    <Svg width="100%" height="100%">
      <Defs>
        <LinearGradient id="hues" x1="0" y1="0" x2="1" y2="0">
          {hues.map((h) => <Stop key={h} offset={h / 360} stopColor={hsl(h, 0.82, 0.56)} />)}
        </LinearGradient>
      </Defs>
      <Rect width="100%" height="100%" fill="url(#hues)" />
    </Svg>
  );
}

/** Colour swatches with any custom colour by hue or hex code. `inherit` is the "use the default" swatch. */
export function ColorPicker({ value, palette, onChange, inherit }: { value: string | null; palette: string[]; onChange: (next: string | null) => void; inherit?: string }) {
  const { t, font } = useLook();
  const tap = useTap();
  const [custom, setCustom] = useState(false);
  const [draft, setDraft] = useState(value ?? '');
  const lower = value?.toLowerCase() ?? null;

  useEffect(() => setDraft(value ?? ''), [value]);

  const swatch = (color: string | null, key: string) => {
    const active = color === null ? lower === null : lower === color.toLowerCase();
    return (
      <Pressable
        key={key}
        accessibilityRole="button"
        accessibilityLabel={color ?? inherit}
        hitSlop={4}
        accessibilityState={{ selected: active }}
        onPress={() => {
          tap();
          setCustom(false);
          onChange(color);
        }}
        // The picked swatch wears a ring of ink, a gap inside it: it reads on any colour, by day and by night.
        style={[styles.swatch, { borderColor: active ? t.ink : 'transparent' }]}
      >
        <View style={[styles.swatchFill, { backgroundColor: color ?? t.control, borderColor: color ? 'transparent' : t.edge, borderWidth: color ? 0 : 1 }]}>
          {color === null ? <Icon name="reset" size={15} color={t.ink} /> : active ? <Icon name="check" size={15} color={inkOn(color)} weight={3} /> : null}
        </View>
      </Pressable>
    );
  };

  return (
    <View style={styles.pickerGap}>
      <View style={styles.swatches}>
        {inherit ? swatch(null, 'inherit') : null}
        {palette.map((color) => swatch(color, color))}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Custom colour"
          accessibilityState={{ expanded: custom }}
          hitSlop={4}
          onPress={() => setCustom(!custom)}
          style={[styles.swatch, { borderColor: custom ? t.ink : 'transparent' }]}
        >
          <View style={[styles.swatchFill, { backgroundColor: t.control, borderColor: t.edge, borderWidth: 1 }]}>
            <Icon name="plus" size={16} color={t.ink} />
          </View>
        </Pressable>
      </View>
      {custom ? (
        <View style={styles.pickerGap}>
          <Slider label="Hue" value={value ? hexToHue(value) : 200} min={0} max={359} onChange={(h) => onChange(hsl(h, 0.82, 0.56))} track={<HueTrack />} />
          <TextInput
            value={draft}
            onChangeText={(text) => {
              setDraft(text);
              const hex = text.startsWith('#') ? text : `#${text}`;
              if (isHex(hex)) onChange(hex.toLowerCase());
            }}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={7}
            accessibilityLabel="Colour as a hex code"
            placeholder="#ff2e97"
            placeholderTextColor={t.ink3}
            style={[styles.field, font(400), { backgroundColor: t.card, borderRadius: t.r.field, color: t.ink, borderColor: t.edge, borderWidth: 1 }]}
          />
        </View>
      ) : null}
    </View>
  );
}

/** A field: its name over it. */
export function Field({ label, tall, style, ref, ...rest }: TextInputProps & { label?: string; tall?: boolean; ref?: Ref<TextInput> }) {
  const { t, font } = useLook();
  return (
    <View style={styles.fieldWrap}>
      {label ? <Txt size={13} weight={600} color={t.ink2}>{label}</Txt> : null}
      <TextInput
        placeholderTextColor={t.ink3}
        textAlignVertical={tall ? 'top' : 'center'}
        accessibilityLabel={label ?? rest.placeholder}
        {...rest}
        ref={ref}
        style={[styles.field, font(400), { borderRadius: t.r.field, backgroundColor: t.card, color: t.ink, borderColor: t.edge, borderWidth: 1 }, tall && styles.tall, style]}
      />
    </View>
  );
}

/** A light: a state with no room for a word. Always beside the word, or with a label of its own. */
export function Dot({ color, size = 8 }: { color: string; size?: number }) {
  return <View style={{ backgroundColor: color, borderRadius: size / 2, height: size, width: size }} />;
}

export function Sheet({ children, contentStyle }: { children: ReactNode; contentStyle?: StyleProp<ViewStyle> }) {
  return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={contentStyle}>{children}</ScrollView>;
}

export const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.75 },
  dot: { borderRadius: 6, borderWidth: 2, height: 12, position: 'absolute', right: -3, top: -3, width: 12 },
  dim: { opacity: 0.6 },
  off: { opacity: 0.45 },
  title: { lineHeight: 32 },
  label: { marginBottom: 8, marginLeft: 2, marginTop: 24 },
  button: { alignItems: 'center', borderColor: 'transparent', borderWidth: 1, flexDirection: 'row', gap: 8, justifyContent: 'center', minHeight: 44, paddingHorizontal: 16, paddingVertical: 8 },
  buttonText: { flexShrink: 1, textAlign: 'center' },
  shortcut: { alignItems: 'center', borderWidth: 1, flexDirection: 'row', gap: 9, minHeight: 44, paddingHorizontal: 12 },
  group: { overflow: 'hidden' },
  row: { gap: 12, paddingHorizontal: 14, paddingVertical: 12 },
  rowHead: { alignItems: 'center', flexDirection: 'row', gap: 12, minHeight: 28 },
  track: { borderRadius: 14, height: 28, justifyContent: 'center', paddingHorizontal: 2, width: 46 },
  knob: { backgroundColor: '#ffffff', borderRadius: 12, height: 24, width: 24 },
  segments: { borderWidth: 1, flexDirection: 'row', gap: 2, padding: 2 },
  segment: { alignItems: 'center', flex: 1, justifyContent: 'center', minHeight: 36, paddingHorizontal: 6 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chipsBox: { gap: 6 },
  hinted: { gap: 4 },
  hintedFit: { alignSelf: 'flex-start', gap: 4 },
  words: { gap: 4 },
  wordsHead: { alignItems: 'center', alignSelf: 'flex-start', flexDirection: 'row', gap: 6, minHeight: 32 },
  chip: { borderWidth: 1, justifyContent: 'center', minHeight: 36, paddingHorizontal: 14 },
  slider: { height: 44, justifyContent: 'center' },
  sliderTrack: { borderRadius: 4, borderWidth: 1, height: 8, overflow: 'hidden' },
  thumb: { backgroundColor: '#ffffff', borderRadius: THUMB / 2, borderWidth: 1, height: THUMB, position: 'absolute', top: 10, width: THUMB },
  swatches: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  swatch: { alignItems: 'center', borderRadius: 21, borderWidth: 2, height: 42, justifyContent: 'center', width: 42 },
  swatchFill: { alignItems: 'center', borderRadius: 16, height: 32, justifyContent: 'center', width: 32 },
  pickerGap: { gap: 10 },
  fieldWrap: { gap: 6 },
  field: { fontSize: 15, minHeight: 44, paddingHorizontal: 12, paddingVertical: 10 },
  tall: { minHeight: 120 },
});
