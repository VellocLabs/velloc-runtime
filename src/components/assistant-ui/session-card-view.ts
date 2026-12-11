/**
 * The session card stack's view part (F-9, F-43): which cards the person opened or closed and
 * which lists they expanded, kept in the session's view.
 */
import { defineViewPart, useViewState } from "@/browser/webview/sessionView/viewPart";

export type SessionCardView = {
  /** Cards opened or closed by hand, by name; a card not named shows its default. */
  open: Record<string, boolean>;
  /** Expanded lists ("show all", a card's own disclosures), by name. */
  expanded: string[];
};

const ENTRY_NAME = /^[a-z][a-zA-Z0-9.-]{0,59}$/;
const MAX_ENTRIES = 32;

/** Security: a stored value is untrusted; only well-formed names and booleans are kept. */
export function loadSessionCardView(raw: unknown): SessionCardView | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const entry = raw as Record<string, unknown>;
  const open: Record<string, boolean> = {};
  if (entry.open && typeof entry.open === "object" && !Array.isArray(entry.open)) {
    for (const [name, value] of Object.entries(entry.open as Record<string, unknown>).slice(0, MAX_ENTRIES)) {
      if (ENTRY_NAME.test(name) && typeof value === "boolean") open[name] = value;
    }
  }
  const expanded: string[] = [];
  if (Array.isArray(entry.expanded)) {
    for (const name of entry.expanded.slice(0, MAX_ENTRIES)) {
      if (typeof name === "string" && ENTRY_NAME.test(name) && !expanded.includes(name)) expanded.push(name);
    }
  }
  return { open, expanded };
}

export const SESSION_CARD_VIEW = defineViewPart<SessionCardView>({
  name: "cards",
  defaultValue: { open: {}, expanded: [] },
  load: loadSessionCardView,
});

/** A card's open state, kept per session; `defaultOpen` when the person never toggled it. */
export function useCardOpen(name: string, defaultOpen: boolean): [boolean, () => void] {
  const [view, setView] = useViewState(SESSION_CARD_VIEW);
  const open = view.open[name] ?? defaultOpen;
  const toggle = () =>
    setView((prev) => {
      const next = { ...prev.open };
      const flipped = !(prev.open[name] ?? defaultOpen);
      if (flipped === defaultOpen) delete next[name];
      else next[name] = flipped;
      return { ...prev, open: next };
    });
  return [open, toggle];
}

/** A list's expanded state (closed by default), kept per session. */
export function useCardExpanded(name: string): [boolean, (expanded: boolean) => void] {
  const [view, setView] = useViewState(SESSION_CARD_VIEW);
  const expanded = view.expanded.includes(name);
  const set = (next: boolean) =>
    setView((prev) => {
      const rest = prev.expanded.filter((each) => each !== name);
      return { ...prev, expanded: next ? [...rest, name] : rest };
    });
  return [expanded, set];
}
