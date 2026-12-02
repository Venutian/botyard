/**
 * Where a tap from outside the app lands: the home-screen widget and a push through ntfy open
 * `botyard://open/<place>`. One reader, no screen code, so a test can run it.
 *
 *   tray   the cards that wait on you, to answer
 *   jobs   the jobs running now
 *   spend  what the crew used (Models, limits and money)
 *   home   Now, which shows the pace
 */
import type { Route, Tab } from './crew';

export type Place = { tab?: Tab; route?: Route };

const PLACES: Record<string, Place> = {
  tray: { tab: 'home', route: { name: 'tray' } },
  jobs: { tab: 'home', route: { name: 'jobs', pile: 'inhand' } },
  spend: { tab: 'home', route: { name: 'models' } },
  pace: { tab: 'home' },
  home: { tab: 'home' },
};

export function openPlace(url: string | null | undefined): Place | null {
  const m = /^botyard:\/\/open\/([a-z]+)\/?(?:[?#].*)?$/i.exec(url || '');
  return m ? PLACES[m[1].toLowerCase()] ?? null : null;
}
