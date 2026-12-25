import { StatusBar } from 'expo-status-bar';
import * as SecureStore from 'expo-secure-store';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Animated, AppState, BackHandler, Easing, Linking, Platform, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { claimDevice, connectFromLink, Connection, faceSource, getFaces, getFirstRun, hello, onPC } from './src/api';
import { tooOld } from './src/door';
import { holdsLink } from './src/pairLink';
import { isTailnet } from './src/connection';
import { openPlace } from './src/openLink';
import { UpdateScreen } from './src/screens/Update';
import { setSharedFaces } from './src/mascot/look';
import { ChatBot } from './src/api';
import { Crew, leadOf, Nav, Route, Tab, useCrew } from './src/crew';
import { JobLinks } from './src/ui/Markdown';
import { BotScreen } from './src/screens/Bot';
import { BotEditScreen } from './src/screens/BotEdit';
import { BotNewScreen } from './src/screens/BotNew';
import { BotRulesScreen } from './src/screens/BotRules';
import { FirstRunScreen } from './src/screens/FirstRun';
import { ProjectEditScreen, ProjectNewScreen } from './src/screens/ProjectEdit';
import { RoutineScreen } from './src/screens/Routine';
import { SetupScreen } from './src/screens/Setup';
import { leaving } from './src/ui/form';
import { ChatScreen } from './src/screens/Chat';
import { ConnectScreen } from './src/screens/Connect';
import { CONNECTION_KEY, liveConfig, startNotifications, stopNotifications } from './src/notify';
import { ChangesScreen } from './src/screens/Changes';
import { ReviewScreen } from './src/screens/Review';
import { TrayScreen } from './src/screens/Tray';
import { PushScreen } from './src/screens/Push';
import { ReviewsScreen } from './src/screens/Reviews';
import { HomeScreen } from './src/screens/Home';
import { DevicesScreen } from './src/screens/Devices';
import { ScreenScreen } from './src/screens/Screen';
import { CardRulesScreen } from './src/screens/CardRules';
import { RoutinesScreen } from './src/screens/Routines';
import { TracksScreen } from './src/screens/Tracks';
import { ToolScreen, ToolsScreen } from './src/screens/Tools';
import { LaunchScreen } from './src/screens/Launch';
import { TripScreen } from './src/screens/Trip';
import { TripReviewScreen } from './src/screens/TripReview';
import { JobScreen, NewJobScreen } from './src/screens/Job';
import { ImprovementsScreen } from './src/screens/Improvements';
import { EngramNoteScreen, EngramScreen } from './src/screens/Engram';
import { OwnPageScreen, StatusScreen, TraceScreen } from './src/screens/OwnPage';
import { ModelsScreen } from './src/screens/Models';
import { BotsScreen } from './src/screens/Crew';
import { JobsScreen } from './src/screens/Jobs';
import { CompanyScreen, LibraryScreen } from './src/screens/Library';
import { ConnectorScreen, ConnectorsScreen } from './src/screens/Connectors';
import { ProjectScreen, ProjectsScreen } from './src/screens/Projects';
import { RepositoryScreen } from './src/screens/Repository';
import { RunScreen, RunsScreen } from './src/screens/Runs';
import { StudioScreen } from './src/screens/Studio';
import { StyleScreen } from './src/screens/Style';
import { BrainScreen, CrewMapScreen, SettingsScreen, YardScreen } from './src/screens/Places';
import { BotBadge } from './src/mascot/BotBadge';
import { portraitOf } from './src/mascot/look';
import { LookProvider, Prefs, useLook } from './src/theme/prefs';
import { Icon, IconName } from './src/ui/Icon';
import { Txt, useTap } from './src/ui/kit';
import { tell } from './src/ui/ask';
import { Wallpaper } from './src/ui/Wallpaper';

const WEB = Platform.OS === 'web';
/** From this width, on the PC, chats sit beside the conversation instead of under it. */
const WIDE = 900;
const LIST_WIDTH = 400;
const RESTING = portraitOf({ name: 'Lead', role: 'lead' });
const useNativeDriver = !WEB;
/**
 * The web build is for checking the design, so it skips pairing and runs on sample data. The app has
 * no address built in: it learns the PC's from pairing, and the ways in from away from the door's /v1/hello.
 */
const SAMPLE: Connection = { host: '192.168.0.2:5288', token: '' };
/** How often the app asks the PC for its other ways in, until it hears back. */
const HELLO_RETRY_MS = 30_000;

const secure = {
  // Add ?pair to the web address to see the pairing screen.
  get: () => (WEB ? Promise.resolve(window.location.search.includes('pair') ? null : JSON.stringify(SAMPLE)) : SecureStore.getItemAsync(CONNECTION_KEY)),
  set: (value: string) => (WEB ? Promise.resolve() : SecureStore.setItemAsync(CONNECTION_KEY, value)),
  clear: () => (WEB ? Promise.resolve() : SecureStore.deleteItemAsync(CONNECTION_KEY)),
};

const TABS: { id: Tab; name: string; icon: IconName }[] = [
  { id: 'home', name: 'Now', icon: 'home' },
  { id: 'studio', name: 'Studio', icon: 'studio' },
  { id: 'style', name: 'Style', icon: 'style' },
];

const isUnread = (bot: ChatBot, p: Prefs) => {
  const last = bot.lastMessage;
  return Boolean(last && !last.mine && last.at > (p.seen[bot.id] ?? ''));
};

/** The bottom menu: the three places, always there. A chat is opened from Now, never from here. */
function TabBar({ tab, onChange }: { tab: Tab; onChange: (next: Tab) => void }) {
  const { p, t } = useLook();
  const insets = useSafeAreaInsets();
  const tap = useTap();
  return (
    <View style={[styles.tabBar, { backgroundColor: t.panel, borderTopColor: t.line, paddingBottom: insets.bottom }]} accessibilityRole="tablist">
      {TABS.map(({ id, name, icon }) => {
        const active = tab === id;
        return (
          <Pressable
            key={id}
            accessibilityRole="tab"
            accessibilityLabel={name}
            accessibilityState={{ selected: active }}
            onPress={() => {
              tap();
              onChange(id);
            }}
            style={({ pressed }) => [styles.tab, pressed && { opacity: 0.7 }]}
          >
            {/* The place you are in: ink, and the owner's yellow as a short rule over it. */}
            {active ? <View style={[styles.tabMark, { backgroundColor: t.go }]} /> : null}
            <Icon name={icon} size={22} color={active ? t.ink : t.ink3} weight={active ? 2.1 : 1.8} />
            {p.tabLabels ? <Txt size={11} weight={active ? 700 : 600} color={active ? t.ink : t.ink3}>{name}</Txt> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

function Pushed({ route, connection, crew, nav, onStyle, onForget }: { route: Route; connection: Connection; crew: Crew; nav: Nav; onStyle: () => void; onForget: () => void }) {
  const { t } = useLook();
  const slide = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(slide, { toValue: 1, duration: 220, easing: Easing.out(Easing.cubic), useNativeDriver }).start();
  }, [slide]);
  return (
    <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: t.app, opacity: slide, transform: [{ translateX: slide.interpolate({ inputRange: [0, 1], outputRange: [36, 0] }) }] }]}>
      {route.name === 'chat' ? <ChatScreen key={route.botId} botId={route.botId} connection={connection} crew={crew} nav={nav} /> : null}
      {route.name === 'job' ? <JobScreen key={route.id} id={route.id} connection={connection} crew={crew} nav={nav} /> : null}
      {route.name === 'changes' ? <ChangesScreen id={route.id} connection={connection} nav={nav} /> : null}
      {route.name === 'reviews' ? <ReviewsScreen key={`${route.job ?? ''}${route.project ?? ''}`} job={route.job} project={route.project} title={route.title} connection={connection} nav={nav} /> : null}
      {route.name === 'tray' ? <TrayScreen connection={connection} nav={nav} /> : null}
      {route.name === 'review' ? <ReviewScreen key={`${route.job ?? ''}${route.bot ?? ''}`} job={route.job} bot={route.bot} connection={connection} nav={nav} /> : null}
      {route.name === 'routines' ? <RoutinesScreen connection={connection} crew={crew} nav={nav} /> : null}
      {route.name === 'bots' ? <BotsScreen connection={connection} nav={nav} /> : null}
      {route.name === 'runs' ? <RunsScreen key={route.bot ?? ''} bot={route.bot} connection={connection} nav={nav} /> : null}
      {route.name === 'run' ? <RunScreen key={route.id} id={route.id} connection={connection} nav={nav} /> : null}
      {route.name === 'jobs' ? <JobsScreen project={route.project} bot={route.bot} pile={route.pile} tab={route.tab} connection={connection} crew={crew} nav={nav} /> : null}
      {route.name === 'projects' ? <ProjectsScreen connection={connection} nav={nav} /> : null}
      {route.name === 'project' ? <ProjectScreen key={route.id} id={route.id} connection={connection} nav={nav} /> : null}
      {route.name === 'library' ? <LibraryScreen connection={connection} nav={nav} /> : null}
      {route.name === 'company' ? <CompanyScreen connection={connection} nav={nav} /> : null}
      {route.name === 'connectors' ? <ConnectorsScreen connection={connection} nav={nav} /> : null}
      {route.name === 'connector' ? <ConnectorScreen id={route.id} connection={connection} nav={nav} /> : null}
      {route.name === 'models' ? <ModelsScreen connection={connection} nav={nav} /> : null}
      {route.name === 'improvements' ? <ImprovementsScreen connection={connection} nav={nav} /> : null}
      {route.name === 'engram' ? <EngramScreen connection={connection} nav={nav} /> : null}
      {route.name === 'home:yard' ? <YardScreen connection={connection} nav={nav} /> : null}
      {route.name === 'home:map' ? <CrewMapScreen connection={connection} nav={nav} /> : null}
      {route.name === 'home:brain' ? <BrainScreen connection={connection} nav={nav} /> : null}
      {route.name === 'settings' ? <SettingsScreen nav={nav} onStyle={onStyle} onForget={onForget} /> : null}
      {route.name === 'engramNote' ? <EngramNoteScreen key={route.id} id={route.id} connection={connection} nav={nav} /> : null}
      {route.name === 'status' ? <StatusScreen connection={connection} nav={nav} /> : null}
      {route.name === 'own' ? <OwnPageScreen key={route.page} page={route.page} title={route.title} connection={connection} nav={nav} /> : null}
      {route.name === 'devices' ? <DevicesScreen connection={connection} nav={nav} /> : null}
      {route.name === 'push' ? <PushScreen connection={connection} nav={nav} /> : null}
      {route.name === 'screen' ? <ScreenScreen connection={connection} nav={nav} /> : null}
      {route.name === 'card-rules' ? <CardRulesScreen connection={connection} nav={nav} /> : null}
      {route.name === 'new' ? <NewJobScreen connection={connection} crew={crew} nav={nav} /> : null}
      {route.name === 'bot' ? <BotScreen key={route.botId} botId={route.botId} connection={connection} crew={crew} nav={nav} /> : null}
      {route.name === 'botEdit' ? <BotEditScreen key={route.botId} botId={route.botId} connection={connection} nav={nav} /> : null}
      {route.name === 'botRules' ? <BotRulesScreen key={route.botId} botId={route.botId} botName={route.botName} connection={connection} crew={crew} nav={nav} /> : null}
      {route.name === 'botNew' ? <BotNewScreen from={route.from} connection={connection} nav={nav} /> : null}
      {route.name === 'setup' ? <SetupScreen connection={connection} nav={nav} /> : null}
      {route.name === 'firstRun' ? <FirstRunScreen step={route.step} connection={connection} nav={nav} /> : null}
      {route.name === 'projectNew' ? <ProjectNewScreen connection={connection} nav={nav} /> : null}
      {route.name === 'repository' ? <RepositoryScreen key={route.folder} id={route.id} folder={route.folder} connection={connection} nav={nav} /> : null}
      {route.name === 'projectEdit' ? <ProjectEditScreen key={route.id} id={route.id} connection={connection} nav={nav} /> : null}
      {route.name === 'routine' ? <RoutineScreen key={route.id} id={route.id} connection={connection} crew={crew} nav={nav} /> : null}
      {route.name === 'tracks' ? <TracksScreen connection={connection} nav={nav} /> : null}
      {route.name === 'tools' ? <ToolsScreen connection={connection} nav={nav} /> : null}
      {route.name === 'tool' ? <ToolScreen key={`${route.id}${route.run ?? ''}`} id={route.id} run={route.run} connection={connection} nav={nav} /> : null}
      {route.name === 'launch' ? <LaunchScreen connection={connection} nav={nav} product={route.product} /> : null}
      {route.name === 'trip' ? <TripScreen key={route.id} id={route.id} connection={connection} nav={nav} /> : null}
      {route.name === 'trace' ? <TraceScreen key={`${route.run ?? ''}${route.trip ?? ''}`} run={route.run} trip={route.trip} connection={connection} nav={nav} /> : null}
      {route.name === 'tripReview' ? <TripReviewScreen key={route.id} id={route.id} connection={connection} nav={nav} /> : null}
    </Animated.View>
  );
}

function Studio({ connection, onForget }: { connection: Connection; onForget: () => void }) {
  const { p, t } = useLook();
  const crew = useCrew(connection);
  const { width } = useWindowDimensions();
  const wide = width >= WIDE;
  const [tab, setTab] = useState<Tab>('home');
  const [stack, setStack] = useState<Route[]>([]);
  // The screen on top, for the guard that asks before unsaved work is left.
  const top = useRef<Route | undefined>(undefined);
  top.current = stack[stack.length - 1];

  const nav = useMemo<Nav>(() => ({
    // Beside the list, choosing another chat swaps the conversation instead of piling on it.
    push: (route) => setStack((current) => (wide && route.name === 'chat' ? [route] : [...current, route])),
    back: () => {
      // A screen with unsaved work asks first, and steps back itself on a yes.
      if (leaving.blocked(top.current?.name)) return;
      setStack((current) => current.slice(0, -1));
      crew.reload();
    },
    replace: (route) => setStack((current) => {
      const rest = current.slice(0, -1);
      return JSON.stringify(rest[rest.length - 1]) === JSON.stringify(route) ? rest : [...rest, route];
    }),
  }), [crew.reload, wide]);
  // An empty studio opens on its first run, once each time the app starts. The PC window has its own.
  const offered = useRef(false);
  useEffect(() => {
    if (offered.current || onPC()) return;
    offered.current = true;
    getFirstRun(connection).then((first) => first.show && setStack((current) => (current.length ? current : [{ name: 'firstRun' }]))).catch(() => undefined);
  }, [connection]);
  // A tap on the home-screen widget or on a push opens `botyard://open/<place>` (src/openLink.ts).
  useEffect(() => {
    if (WEB) return;
    const go = (url: string | null) => {
      const place = openPlace(url);
      if (!place) return;
      if (place.tab) setTab(place.tab);
      setStack(place.route ? [place.route] : []);
    };
    Linking.getInitialURL().then(go).catch(() => undefined);
    const subscription = Linking.addEventListener('url', ({ url }) => go(url));
    return () => subscription.remove();
  }, []);
  // A job link in any message opens that job here.
  const openJob = useCallback((ref: string) => nav.push({ name: 'job', id: ref }), [nav]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (stack.length) {
        nav.back();
        return true;
      }
      if (tab !== 'home') {
        setTab('home');
        return true;
      }
      return false;
    });
    return () => subscription.remove();
  }, [stack.length, tab, nav]);

  const lead = leadOf(crew.bots);
  const unread = Boolean(lead && isUnread(lead, p));
  // The lead's chat opens over Now with a way back; a studio with no lead shows the crew, any of whom can be chatted with.
  const talk = useCallback(() => {
    if (lead) nav.push({ name: 'chat', botId: lead.id });
    else if (crew.bots?.length) nav.push({ name: 'bots' });
    else tell('No bot is here yet', crew.error || (crew.bots ? 'This studio has no bots yet. Add one from the Studio tab.' : 'The crew list is still loading. Try again in a moment.'));
  }, [lead, crew.bots, crew.error, nav]);
  const list = (
    <>
      {p.wallpaperEverywhere ? <Wallpaper id={p.wallpaper} /> : null}
      {tab === 'home' ? <HomeScreen connection={connection} crew={crew} nav={nav} onTalk={talk} leadName={lead?.name} leadUnread={unread} /> : null}
      {tab === 'studio' ? <StudioScreen connection={connection} nav={nav} /> : null}
      {tab === 'style' ? <StyleScreen crew={crew} nav={nav} onForget={onForget} /> : null}
      <TabBar tab={tab} onChange={setTab} />
    </>
  );
  // Settings sends the owner to the Style tab, which sits under the pushed screens.
  const showStyle = useCallback(() => { setStack([]); setTab('style'); }, []);
  const pushed = stack.map((route, index) => <Pushed key={`${route.name}-${index}`} route={route} connection={connection} crew={crew} nav={nav} onStyle={showStyle} onForget={onForget} />);

  if (wide) {
    return (
      <JobLinks.Provider value={openJob}>
      <View style={styles.panes}>
        <View style={[styles.listPane, { borderRightColor: t.line }]}>{list}</View>
        <View style={styles.fill}>
          {stack.length ? pushed : (
            <View style={styles.resting}>
              <BotBadge who={RESTING} size={120} state="free" />
              <Txt color={t.ink2}>Pick a job, or talk to the lead.</Txt>
            </View>
          )}
        </View>
      </View>
      </JobLinks.Provider>
    );
  }

  return (
    <JobLinks.Provider value={openJob}>
    <View style={styles.fill}>
      {list}
      {pushed}
      <StatusBar style={t.dark ? 'light' : 'dark'} />
    </View>
    </JobLinks.Provider>
  );
}

function Root() {
  const { p, t } = useLook();
  const [connection, setConnection] = useState<Connection | null>(null);
  // The bots' portraits, as the map on the PC shows them: read once per connection, shown wherever a bot is.
  const [, facesRead] = useState(0);
  useEffect(() => {
    if (!connection) return;
    let gone = false;
    getFaces(connection).then(async ({ faces }) => {
      const out: Record<string, { uri: string; headers?: Record<string, string> }> = {};
      for (const [id, name] of Object.entries(faces)) {
        const source = await faceSource(connection, name).catch(() => null);
        if (source) out[id] = source;
      }
      if (gone) return;
      setSharedFaces(out);
      facesRead((n) => n + 1);
    }).catch(() => {});
    return () => { gone = true; };
  }, [connection]);
  const [ready, setReady] = useState(false);
  // The newest connection, so answers that arrive late change it rather than an older copy.
  const latest = useRef<Connection | null>(null);
  const claimed = useRef<string | null>(null);
  // What went wrong with a pairing link opened from outside the app, said on the first screen.
  const [problem, setProblem] = useState('');
  // Set when the PC's Botyard no longer answers an app this old: one screen says so, instead of errors.
  const outdated = useSyncExternalStore(tooOld.subscribe, tooOld.get, tooOld.get);

  const remember = useCallback(async (next: Connection) => {
    latest.current = next;
    await secure.set(JSON.stringify(next));
    setConnection(next);
  }, []);

  const amend = useCallback((change: Partial<Connection>) => {
    if (latest.current) remember({ ...latest.current, ...change });
  }, [remember]);

  const forget = useCallback(async () => {
    latest.current = null;
    claimed.current = null;
    await secure.clear();
    setConnection(null);
  }, []);

  useEffect(() => {
    // A pairing link (src/pairLink.ts) opened from the camera: a code in it is handed in for a key.
    const pair = (url: string | null) => connectFromLink(url, { check: false }).then(async (paired) => {
      setProblem('');
      await remember(paired);
      return true;
    }, (err: Error) => {
      // A link that was already used is no reason to say anything to a phone that is paired.
      if (!latest.current) setProblem(err.message);
      return false;
    });
    (async () => {
      const saved = await secure.get();
      if (saved) latest.current = JSON.parse(saved);
      const url = await Linking.getInitialURL();
      if (!holdsLink(url) || !(await pair(url))) setConnection(latest.current);
      setReady(true);
    })();
    const subscription = Linking.addEventListener('url', ({ url }) => {
      if (holdsLink(url)) pair(url);
    });
    return () => subscription.remove();
  }, [remember]);

  // A device paired with a shared or typed-in key swaps it for its own the first time it can, once.
  useEffect(() => {
    if (WEB || !connection || connection.deviceId || claimed.current === connection.token) return;
    claimed.current = connection.token;
    const name = (Platform.constants as { Model?: string }).Model || 'Phone';
    claimDevice(connection, name).then(({ id, key }) => amend({ token: key, deviceId: id })).catch(() => {
      claimed.current = null;
    });
  }, [connection, amend]);

  // The PC tells the app its other ways in, so away access needs nothing typed on the phone. It can
  // only say so while the app can reach it, so the app keeps asking until it hears, and asks again
  // each time it comes back to the front.
  useEffect(() => {
    if (WEB || !connection) return;
    let heard = false;
    const ask = () => hello(connection).then(({ away, tailnet, edge, features }) => {
      heard = true;
      // The edge only over HTTPS, so the key never crosses the internet readable.
      const cloud = edge && /^https:\/\/[a-z0-9.-]+$/.test(edge.host) && /^[0-9a-f]{64}$/.test(edge.gate) ? edge : undefined;
      const current = latest.current;
      // What the door can do is kept with the connection: the app signs its requests on home Wi-Fi once the door reads signatures.
      const tail = isTailnet(tailnet) ? (tailnet as string) : undefined;
      if ((away ?? undefined) !== current?.away || tail !== current?.tailnet || JSON.stringify(cloud) !== JSON.stringify(current?.edge) || JSON.stringify(features) !== JSON.stringify(current?.features)) {
        amend({ away: away ?? undefined, tailnet: tail, edge: cloud, features });
      }
    }).catch(() => undefined);
    ask();
    const retry = setInterval(() => !heard && ask(), HELLO_RETRY_MS);
    const front = AppState.addEventListener('change', (state) => state === 'active' && ask());
    return () => {
      clearInterval(retry);
      front.remove();
    };
  }, [connection, amend]);

  // The live line gets the door's details again when a way or a feature changes, never on every render.
  const doorDetails = connection ? liveConfig(connection) : '';
  useEffect(() => {
    if (WEB || !ready) return;
    (p.notify && doorDetails ? startNotifications(latest.current ?? undefined) : stopNotifications()).catch(() => undefined);
  }, [ready, doorDetails, p.notify]);

  return (
    <View style={[styles.fill, { backgroundColor: t.app }]}>
      {!ready ? <View style={styles.center}><ActivityIndicator color={t.accent} /></View> : outdated ? <UpdateScreen onAgain={() => tooOld.set(false)} /> : connection ? <Studio connection={connection} onForget={forget} /> : <ConnectScreen onConnect={remember} problem={problem} />}
    </View>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <LookProvider>
        <Root />
      </LookProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  panes: { flex: 1, flexDirection: 'row' },
  listPane: { borderRightWidth: 1, width: LIST_WIDTH },
  resting: { alignItems: 'center', flex: 1, gap: 10, justifyContent: 'center' },
  center: { alignItems: 'center', flex: 1, justifyContent: 'center' },
  tabBar: { borderTopWidth: 1, bottom: 0, flexDirection: 'row', left: 0, position: 'absolute', right: 0 },
  tab: { alignItems: 'center', flex: 1, gap: 4, justifyContent: 'center', minHeight: 58 },
  tabMark: { borderBottomLeftRadius: 2, borderBottomRightRadius: 2, height: 2, left: '28%', position: 'absolute', right: '28%', top: 0 },
});
