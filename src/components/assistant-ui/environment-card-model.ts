/**
 * Pure helpers of the rail's Environment card (F-9): the name a new saved
 * environment starts with, and how many of a session's folders the card shows
 * before its show-more band. Folders are peers; the first one is the main
 * folder, nothing nests.
 */

import { ENV_NAME_MAX } from "@/settings/projectEnvironmentShape";

/** Folders listed under the main one before the show-more band. */
export const FOLDER_ROWS_SHOWN = 2;

/**
 * `base` when no saved name matches it (case-insensitive), else `base (2)`,
 * `base (3)`, ... the first one that is free. `base` is cut so the result, number
 * included, is a name a save accepts.
 */
export function uniqueEnvironmentName(base: string, existing: readonly string[]): string {
  const taken = new Set(existing.map((name) => name.trim().toLowerCase()));
  const fitted = (suffix: string) => base.trim().slice(0, ENV_NAME_MAX - suffix.length).trimEnd() + suffix;
  if (!taken.has(fitted("").toLowerCase())) return fitted("");
  for (let n = 2; ; n += 1) {
    const candidate = fitted(` (${n})`);
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/** The extra folders the card lists now. */
export function folderRowsOf(extras: readonly string[], expanded: boolean): readonly string[] {
  return expanded ? extras : extras.slice(0, FOLDER_ROWS_SHOWN);
}
