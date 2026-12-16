/**
 * The gallery of ready-made bots on the phone (screens/BotNew.tsx): finding a template by what it does.
 * The same words find it as on the PC's Add a bot (studio/src/ui/studio-shape.js templateWords).
 */
import type { GalleryTemplate } from './api';

/** The words a template is found by: its name, what it does, its first message, what it works with, its tags. */
export const templateWords = (t: GalleryTemplate) => [t.name, t.title, t.does, t.hello, ...(t.worksWith || []), ...(t.tags || []), t.aiName].join(' ').toLowerCase();

/** The templates that hold every word typed, in the gallery's own order. Nothing typed: all of them. */
export function findTemplates(list: GalleryTemplate[] = [], search = ''): GalleryTemplate[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((t) => words.every((word) => templateWords(t).includes(word)));
}
