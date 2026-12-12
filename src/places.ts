import type { Manager, ManagerBot, ManagerProject } from './api';
import type { Route } from './crew';

/**
 * The phone's four places that the PC's dock has and the phone had no screen of: the yard, the crew map,
 * Engram and Settings. The route names are the dock's own ids, so one id names a place on both.
 */
export const PLACES = ['home:yard', 'home:map', 'home:brain', 'settings'] as const;
export type Place = (typeof PLACES)[number];

/** One project in the yard: its counts, and the bots whose work is on it, working ones first. */
export type YardRow = { project: ManagerProject; bots: ManagerBot[]; working: number };

/** Every project with the crew where its work is, busiest first; read from the manager's own lists, nothing added. */
export function yardRows(view: Pick<Manager, 'projects' | 'bots'>): YardRow[] {
  const rows = view.projects.map((project) => {
    const bots = view.bots
      .filter((b) => b.projectId === project.id)
      .sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running') || a.name.localeCompare(b.name));
    return { project, bots, working: bots.filter((b) => b.status === 'running').length };
  });
  return rows.sort((a, b) => b.working - a.working || b.project.running - a.project.running || b.project.at - a.project.at || a.project.name.localeCompare(b.project.name));
}

/** The words a yard row says about its crew. */
export function crewLine(row: YardRow): string {
  if (!row.bots.length) return 'No bot is on it';
  const on = row.working ? row.bots.filter((b) => b.status === 'running') : row.bots;
  const names = on.slice(0, 3).map((b) => b.name).join(', ');
  const more = on.length > 3 ? ` and ${on.length - 3} more` : '';
  return row.working ? `${row.working} working: ${names}${more}` : `Resting: ${names}${more}`;
}

/** A way in from Settings: where it goes, and what a screen reader says. */
export type SettingsLink = { title: string; detail: string; route: Route; phoneOnly?: boolean };
export type SettingsGroup = { title: string; links: SettingsLink[] };

/** Settings on the phone gathers every place that changes how the studio or this phone behaves. */
export const SETTINGS_GROUPS: SettingsGroup[] = [
  {
    title: 'The studio',
    links: [
      { title: 'Setup', detail: 'What the studio needs to run: free models, your AI sign-ins, keys', route: { name: 'setup' } },
      { title: 'Models', detail: 'Who runs on what, free models, and the week by bot', route: { name: 'models' } },
      { title: 'Connectors', detail: 'Services the crew may use, who may use each, and the sign-ins', route: { name: 'connectors' } },
      { title: 'Standing rules', detail: 'Answers given to every card of one kind. See and remove them', route: { name: 'card-rules' } },
      { title: 'Company', detail: 'Members and open invites', route: { name: 'company' } },
    ],
  },
  {
    title: 'This phone',
    links: [
      { title: 'Devices', detail: 'See and cut off what can reach your studio', route: { name: 'devices' } },
      { title: 'Pushes through ntfy', detail: 'Cards, finished jobs and faults, with Approve and Reject on the push', route: { name: 'push' }, phoneOnly: true },
      { title: 'PC screen', detail: "See the PC's screen, view only, after your fingerprint", route: { name: 'screen' } },
    ],
  },
];
