// The elements one comment is about. The list is kept in this browser under one key per origin,
// so a selection can be built over several tabs and pages: every tab reads it and draws the picks
// that are on its own page. The helpers here are pure: they work on plain data, never on the page.
import { MAX_TARGETS } from '../shared/protocol.ts';

/** Where the selection is kept, in this browser, for this origin. */
export const SELECTION_KEY = 'live-review:selection';

/** One element a comment is about: which page, which selector, and what it says. */
export type Pick = { page: string; selector: string; snippet: string };

/** True when two picks name the same element on the same page. */
export function samePick(a: Pick, b: Pick): boolean {
  return a.page === b.page && a.selector === b.selector;
}

/** The list with a pick added, unless it is already there or the list is full. */
export function addPick(picks: Pick[], pick: Pick, max = MAX_TARGETS): Pick[] {
  if (picks.length >= max) return picks;
  if (picks.some((each) => samePick(each, pick))) return picks;
  return [...picks, pick];
}

/** The list without a pick. */
export function removePick(picks: Pick[], pick: Pick): Pick[] {
  return picks.filter((each) => !samePick(each, pick));
}

/** The list with a pick added, or taken out again when it is already there. */
export function togglePick(picks: Pick[], pick: Pick, max = MAX_TARGETS): Pick[] {
  return picks.some((each) => samePick(each, pick))
    ? removePick(picks, pick)
    : addPick(picks, pick, max);
}

/** How the selection reads in the composer: "1 item", "3 items · 2 pages". */
export function selectionSummary(picks: Pick[]): string {
  const items = `${picks.length} ${picks.length === 1 ? 'item' : 'items'}`;
  const pages = new Set(picks.map((pick) => pick.page)).size;
  return pages > 1 ? `${items} · ${pages} pages` : items;
}

/** The selection this browser keeps, dropping anything that is not a pick. */
export function readSelection(storage: () => Storage): Pick[] {
  let raw: string | null;
  try {
    raw = storage().getItem(SELECTION_KEY);
  } catch {
    // Private browsing can refuse storage; there is simply nothing picked.
    return [];
  }
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const picks: Pick[] = [];
  for (const entry of parsed) {
    if (picks.length >= MAX_TARGETS) break;
    if (!entry || typeof entry !== 'object') continue;
    const { page, selector, snippet } = entry as Record<string, unknown>;
    if (typeof page !== 'string') continue;
    if (typeof selector !== 'string') continue;
    if (typeof snippet !== 'string') continue;
    picks.push({ page, selector, snippet });
  }
  return picks;
}

/** Keeps the selection in this browser, so every tab of this origin sees it. */
export function writeSelection(storage: () => Storage, picks: Pick[]): void {
  try {
    storage().setItem(SELECTION_KEY, JSON.stringify(picks.slice(0, MAX_TARGETS)));
  } catch {
    // Private browsing can refuse storage; the session still works, it just asks again.
  }
}

/** Throws the selection away, in this browser and in every other tab of this origin. */
export function clearSelection(storage: () => Storage): void {
  try {
    storage().removeItem(SELECTION_KEY);
  } catch {
    // Private browsing can refuse storage; the selection is gone from this tab either way.
  }
}
