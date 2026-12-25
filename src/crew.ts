import { useCallback, useEffect, useState } from 'react';
import { ChatBot, Connection, getChats, JobPile, NeedsYou, WorkTab } from './api';

const REFRESH_MS = 20_000;

export type Crew = { bots: ChatBot[] | null; error: string; reload: () => Promise<void> };

/** The bots and their latest messages, shared by every screen that shows them. */
export function useCrew(connection: Connection | null): Crew {
  const [bots, setBots] = useState<ChatBot[] | null>(null);
  const [error, setError] = useState('');

  const reload = useCallback(async () => {
    if (!connection) return;
    try {
      const answer = await getChats(connection);
      setBots(answer.bots);
      // The door keeps the last list it had when the engine is down, and says so.
      setError(answer.error || '');
    } catch (err) {
      setError((err as Error).message);
    }
  }, [connection]);

  useEffect(() => {
    reload();
    const timer = setInterval(reload, REFRESH_MS);
    return () => clearInterval(timer);
  }, [reload]);

  return { bots, error, reload };
}

export type Route =
  | { name: 'chat'; botId: string }
  | { name: 'job'; id: string }
  | { name: 'changes'; id: string }
  /** Mark exact places in a job's work, or in what a bot said in its chat, and send every mark at once. */
  | { name: 'review'; job?: string; bot?: string }
  /** Answer several waiting questions, hold each, and send them all at once. */
  | { name: 'tray' }
  /** The kept record of reviews for a job or a project, read-only. */
  | { name: 'reviews'; job?: string; project?: string; title?: string }
  | { name: 'routines' }
  | { name: 'models' }
  | { name: 'improvements' }
  /** Engram: the owner's notes, read-only. */
  | { name: 'engram' }
  /** The dock's own places on the PC, by the dock's ids (src/places.ts): the yard, the crew map, Engram, Settings. */
  | { name: 'home:yard' }
  | { name: 'home:map' }
  | { name: 'home:brain' }
  | { name: 'settings' }
  | { name: 'engramNote'; id: string }
  /** Status: Botyard now, every project's progress, the crew, does everything work (screens/OwnPage.tsx draws it). */
  | { name: 'status' }
  /** A page of the owner's own that has a phone view (screens/OwnPage.tsx). */
  | { name: 'own'; page: string; title: string }
  | { name: 'devices' }
  /** Pushes through ntfy: on or off, the server and topic, and the link that subscribes the ntfy app. */
  | { name: 'push' }
  /** The PC's screen, view only, after the fingerprint. */
  | { name: 'screen' }
  | { name: 'card-rules' }
  | { name: 'new' }
  | { name: 'bot'; botId: string }
  | { name: 'bots' }
  | { name: 'runs'; bot?: string }
  | { name: 'run'; id: string }
  /** `tab` opens the Work list on that tab; `pile` is the older name for one, kept for links made before. */
  | { name: 'jobs'; project?: string; bot?: string; pile?: JobPile; tab?: WorkTab }
  | { name: 'projects' }
  | { name: 'project'; id: string }
  | { name: 'library' }
  | { name: 'company' }
  | { name: 'connectors' }
  | { name: 'connector'; id: string }
  | { name: 'botEdit'; botId: string }
  /** `botName` titles the page for a bot the crew list has not caught up with yet. */
  | { name: 'botRules'; botId: string; botName?: string }
  /** `from` starts on a template instead of the list to pick from. */
  | { name: 'botNew'; from?: string }
  | { name: 'setup' }
  /** `step` opens that step instead of the next one left. */
  | { name: 'firstRun'; step?: string }
  | { name: 'projectNew' }
  | { name: 'projectEdit'; id: string }
  | { name: 'repository'; id: string; folder: string }
  | { name: 'routine'; id: string }
  | { name: 'tracks' }
  /** Tools: the yard's tools as cards; `tool` is one tool's form and its runs, `run` opens on that run. */
  | { name: 'tools' }
  | { name: 'tool'; id: string; run?: string }
  | { name: 'launch'; product?: string }
  | { name: 'trip'; id: string }
  /** The Trace view: a run's timeline, a trip's steps, or (with neither) where the week went. */
  | { name: 'trace'; run?: string; trip?: string }
  /** The look at the whole change a trip would land: the diff, the checks and the brief, with the reviewer's answer. */
  | { name: 'tripReview'; id: string };
export type Tab = 'home' | 'studio' | 'style';
/**
 * The one bot the owner chats with on the phone: the studio's lead, the bot whose role is `lead`.
 * Everyone else is reached through jobs. A studio with no lead (or a door too old to say) has none,
 * and then every bot is offered instead.
 */
export const leadOf = <B extends { id: string; role?: string }>(bots: B[] | null) => bots?.find((bot) => bot.role === 'lead') ?? null;
/** Who a job or routine can be given to by hand: everyone but the lead, who is the "decides" choice. */
export const handsOf = <B extends { id: string; role?: string }>(bots: B[] | null) => (bots ?? []).filter((bot) => bot.role !== 'lead');
/** `replace` swaps the top screen, and steps back instead when that route is already underneath. */
export type Nav = { push: (route: Route) => void; back: () => void; replace: (route: Route) => void };

/** A card that waits on the owner's answer: an approval or a question. */
export const isDecision = (n: Pick<NeedsYou, 'kind'>) => n.kind === 'approval' || n.kind === 'question';
/** The one Needs-you number everywhere: decision cards that are not archived. */
export const waitingCount = (items: Pick<NeedsYou, 'kind' | 'archived'>[]) => items.filter((n) => isDecision(n) && !n.archived).length;
