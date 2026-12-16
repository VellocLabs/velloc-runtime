/**
 * What the composer's folder menu lists before the first message (F-9): the
 * chosen place (a saved environment, or a main folder with added ones), then
 * recent others. Pure; paths compare by `folderKey`.
 */
import type { SavedEnvironmentRow } from "@/browser/bridge/protocol/memory";
import type { RecentFolder } from "@/browser/runtimeProtocol/workspace";
import { hasFolder } from "@/settings/folderChanges";
import { folderKey } from "@/utils/folderKey";
import { basenameRuntimePath } from "@/utils/runtimePaths";

/** Chosen folders the first menu shows before the rest is behind a count. */
export const CHOSEN_SHOWN = 5;
/** Recent places shown after the chosen ones. */
export const OTHERS_SHOWN = 2;

/** `folders[0]` is the main folder; empty while the session has none. */
export type ChosenPlace = { environmentId: string | null; environmentName: string | null; folders: string[] };

export type FolderPlace = {
  kind: "folder";
  path: string;
  name: string;
  chosen: boolean;
  main: boolean;
  /** On the recent list, so it can be taken off it. */
  recent: boolean;
};
export type EnvironmentPlace = { kind: "environment"; id: string; name: string; cwd: string; chosen: boolean };
export type Place = FolderPlace | EnvironmentPlace;

export type PlaceSources = {
  chosen: ChosenPlace;
  recent: readonly RecentFolder[];
  environments: readonly SavedEnvironmentRow[];
  ownWorkspace?: { path: string; label: string };
};

function folderPlace(path: string, { chosen, recent, ownWorkspace }: PlaceSources): FolderPlace {
  const key = folderKey(path);
  const index = chosen.folders.findIndex((folder) => folderKey(folder) === key);
  const own = ownWorkspace && folderKey(ownWorkspace.path) === key;
  return {
    kind: "folder",
    path,
    name: own ? ownWorkspace.label : basenameRuntimePath(path),
    chosen: index >= 0,
    main: index === 0,
    recent: !own && recent.some((folder) => folderKey(folder.path) === key),
  };
}

const environmentPlace = (row: SavedEnvironmentRow, chosenId: string | null): EnvironmentPlace => ({
  kind: "environment",
  id: row.id,
  name: row.name,
  cwd: row.cwd,
  chosen: row.id === chosenId,
});

/** The first menu: what is chosen, then the most recent others. `hidden` counts chosen folders left out. */
export function menuPlaces(sources: PlaceSources): { places: Place[]; hidden: number } {
  const { chosen, recent, environments, ownWorkspace } = sources;
  const chosenPlaces: Place[] =
    chosen.environmentId !== null
      ? [
          {
            kind: "environment",
            id: chosen.environmentId,
            name: chosen.environmentName || basenameRuntimePath(chosen.folders[0] ?? ""),
            cwd: chosen.folders[0] ?? "",
            chosen: true,
          },
        ]
      : chosen.folders.map((path) => folderPlace(path, sources));
  const others = [
    ...recent
      .filter((folder) => !ownWorkspace || folderKey(folder.path) !== folderKey(ownWorkspace.path))
      .filter((folder) => !hasFolder(chosen.folders, folder.path))
      .map((folder) => ({ at: folder.lastUsedAt, place: folderPlace(folder.path, sources) as Place })),
    ...environments
      .filter((row) => row.lastUsedAt > 0 && row.id !== chosen.environmentId)
      .map((row) => ({ at: row.lastUsedAt, place: environmentPlace(row, chosen.environmentId) as Place })),
  ].sort((a, b) => b.at - a.at);
  return {
    places: [...chosenPlaces.slice(0, CHOSEN_SHOWN), ...others.slice(0, OTHERS_SHOWN).map((other) => other.place)],
    hidden: Math.max(0, chosenPlaces.length - CHOSEN_SHOWN),
  };
}

/**
 * Every folder the person has used: the type's own workspace, the recent ones,
 * those of environments, then any other chosen. Choosing one does not move its row.
 */
export function folderPlaces(sources: PlaceSources): FolderPlace[] {
  const paths: string[] = [];
  const add = (path: string) => {
    if (path && !hasFolder(paths, path)) paths.push(path);
  };
  if (sources.ownWorkspace) add(sources.ownWorkspace.path);
  for (const folder of sources.recent) add(folder.path);
  for (const row of sources.environments) [row.cwd, ...(row.folders ?? [])].forEach(add);
  for (const path of sources.chosen.folders) add(path);
  return paths.map((path) => folderPlace(path, sources));
}

export function environmentPlaces({ environments, chosen }: PlaceSources): EnvironmentPlace[] {
  return environments.map((row) => environmentPlace(row, chosen.environmentId));
}

/** Whether a place's name or path holds the typed text. */
export function placeMatches(place: Place, query: string): boolean {
  const needle = query.trim().toLowerCase();
  const path = place.kind === "folder" ? place.path : place.cwd;
  return !needle || place.name.toLowerCase().includes(needle) || path.toLowerCase().includes(needle);
}

/** The folders with `path` added last, or as the main one when there is none. */
export function withFolder(folders: readonly string[], path: string): string[] {
  return hasFolder(folders, path) ? [...folders] : [...folders, path];
}

/** The folders without `path`; the next one becomes the main folder. The last folder stays. */
export function withoutFolder(folders: readonly string[], path: string): string[] {
  const key = folderKey(path);
  const left = folders.filter((folder) => folderKey(folder) !== key);
  return left.length > 0 ? left : [...folders];
}
