import type { FontId } from './fonts';

/**
 * Botyard's look, by day and by night: the one identity it has on the PC and on the phone. The values
 * are the web page's design tokens (studio/src/ui/system/tokens.css), under the names the app's screens
 * ask for. Calm flat surfaces with hairline edges, and colour kept for meaning: yellow is the owner's
 * (what waits for you, and the one main action of a screen), blue is a link or what is picked, green is
 * working, amber waits, red has stopped.
 *
 * Two values are a step stronger than the web's so the promises below hold on every surface of a phone:
 * `ink3` by day, and `edge` by day and by night.
 */
export type PlateId = 'day' | 'night';

export type Plates = {
  id: PlateId;
  name: string;
  dark: boolean;
  /** The body font that goes with the look. */
  font: FontId;
  /** Behind everything. */
  app: string;
  /** A bar that sits on the app: the tabs, a header. */
  panel: string;
  /** A card. */
  card: string;
  /** What is lifted off a card: a popover, a name over a chat. */
  raised: string;
  /** A well: a switch's track, the ground of a row of tabs, a quiet chip, a meter. */
  control: string;
  /** Where you type a message. */
  composer: string;
  /** A card's edge, a rule between rows. */
  line: string;
  /** A quiet button's edge. */
  lineStrong: string;
  /** The outline of something you work: a field, a switch that is off, a swatch, a step not reached. At least 3:1 on every surface. */
  edge: string;
  /** Text: main, secondary, quiet. Each is at least 4.5:1 on every surface, the well included. */
  ink: string;
  ink2: string;
  ink3: string;
  /** The owner's yellow and the text on it: the one main action, and what waits for you. Nothing else is yellow. */
  go: string;
  goInk: string;
  /** The soft ground under what waits for you, its edge, and the text on it. */
  yours: string;
  yoursLine: string;
  yoursInk: string;
  /** A link, the focus, what is picked: as a fill, as text (at least 4.5:1 on every surface), the text on the fill, and a soft ground. */
  accent: string;
  accentText: string;
  accentInk: string;
  accentSoft: string;
  /** The state of work, read as text: at least 4.5:1 on every surface and on its own soft ground. `info` is being checked. */
  good: string;
  warn: string;
  bad: string;
  info: string;
  /** The soft ground under a state's word. */
  goodSoft: string;
  warnSoft: string;
  badSoft: string;
  infoSoft: string;
  /** A state as paint: a dot, a bar's fill, a switch that is on. */
  goodPaint: string;
  warnPaint: string;
  badPaint: string;
  infoPaint: string;
  greyPaint: string;
  /** Your own messages in a chat, and the text on them. */
  mine: string;
  mineInk: string;
};

export const NIGHT: Plates = {
  id: 'night',
  name: 'Night',
  dark: true,
  font: 'plex',
  app: '#14181e',
  panel: '#1b2028',
  card: '#1b2028',
  raised: '#1b2028',
  control: '#10141a',
  composer: '#1b2028',
  line: '#252b35',
  lineStrong: '#3a424f',
  edge: '#697382',
  ink: '#e8ecf1',
  ink2: '#a6b0bd',
  ink3: '#808b9a',
  go: '#ffc61a',
  goInk: '#1c1600',
  yours: '#2b2409',
  yoursLine: '#d4a70b',
  yoursInk: '#ffe9a3',
  accent: '#8ab4ff',
  accentText: '#8ab4ff',
  accentInk: '#0b1220',
  accentSoft: '#17233a',
  good: '#52d691',
  warn: '#f0b849',
  bad: '#ff7c6f',
  info: '#8ab4ff',
  goodSoft: '#11301f',
  warnSoft: '#33270b',
  badSoft: '#3b1714',
  infoSoft: '#15233f',
  goodPaint: '#2fc47c',
  warnPaint: '#ffc61a',
  badPaint: '#f25a4b',
  infoPaint: '#5b8ff5',
  greyPaint: '#6c7685',
  mine: '#17233a',
  mineInk: '#e8ecf1',
};

export const DAY: Plates = {
  id: 'day',
  name: 'Day',
  dark: false,
  font: 'plex',
  app: '#f6f7f9',
  panel: '#ffffff',
  card: '#ffffff',
  raised: '#ffffff',
  control: '#eceff3',
  composer: '#ffffff',
  line: '#dde2e8',
  lineStrong: '#c3cad3',
  edge: '#808997',
  ink: '#161b22',
  ink2: '#4c5765',
  ink3: '#626d7b',
  go: '#ffc61a',
  goInk: '#1c1600',
  yours: '#fff6d6',
  yoursLine: '#e9b70c',
  yoursInk: '#4a3600',
  accent: '#1f5bd8',
  accentText: '#1f5bd8',
  accentInk: '#ffffff',
  accentSoft: '#e3ebfb',
  good: '#0a7a42',
  warn: '#8a5600',
  bad: '#b8261b',
  info: '#1d55c9',
  goodSoft: '#def3e6',
  warnSoft: '#fbefcb',
  badSoft: '#fbe1de',
  infoSoft: '#e0e9fb',
  goodPaint: '#20b36b',
  warnPaint: '#ffc61a',
  badPaint: '#ee4c3d',
  infoPaint: '#3f7df2',
  greyPaint: '#98a2af',
  mine: '#e3ebfb',
  mineInk: '#161b22',
};

/** What the look setting can say: follow the phone, or stay on one. */
export type LookChoice = 'system' | PlateId;
export const LOOK_CHOICES: { id: LookChoice; name: string }[] = [
  { id: 'system', name: 'Match phone' },
  { id: 'day', name: 'Day' },
  { id: 'night', name: 'Night' },
];

export const platesFor = (choice: string, phoneIsLight: boolean): Plates =>
  choice === 'day' ? DAY : choice === 'night' ? NIGHT : phoneIsLight ? DAY : NIGHT;
