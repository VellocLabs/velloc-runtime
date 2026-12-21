import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSettingsBridge } from "@/browser/webview/nexusSettingsBridge";
import { notePlaceChange } from "@/browser/webview/pendingSessionPlace";
import { addRecentFolder } from "@/browser/webview/recentFoldersStorage";
import { isSandboxProjectRoot } from "@/browser/webview/projectTree";
import { memoryAddSessionFolders, memoryBindSessionEnvironment } from "@/browser/webview/settings/clients";
import { folderKey } from "@/utils/folderKey";
import type { ProjectFolderControls } from "./thread-contexts";
import { notifyEnvironmentSaved } from "./environment-saved-signal";
import type { ChosenPlace } from "./sessionPlaceModel";
import { NONE, type SessionEnvironmentSummary } from "./use-environments";

type Choice = {
  folders: string[];
  environmentId: string | null;
  environmentName?: string;
  /** With an environment: those of `folders` it does not have, added to this session alone. */
  sessionFolders?: string[];
  /** Folders to add to what the session holds; nothing else of it changes. */
  add?: string[];
  /** The main folder itself was chosen, so it becomes the most recent one. */
  recent?: boolean;
};

/**
 * The folders or environment a session without messages is set to start
 * with, and the way to change them (F-9). A change shows at once; changes are
 * applied one after another, a message waits for them, and a failed one shows
 * what the session holds.
 * `canBind`: the session can hold added folders and environments.
 */
export function useSessionPlace({
  sessionId,
  projectRoot,
  summary,
  canBind,
  onSelectFolder,
  onFailure,
}: {
  sessionId: string | null;
  projectRoot: string | undefined;
  summary: SessionEnvironmentSummary;
  canBind: boolean;
  onSelectFolder: ProjectFolderControls["onSelectFolder"] | undefined;
  onFailure: () => void;
}): { chosen: ChosenPlace; choose: (choice: Choice) => void } {
  const bridge = useSettingsBridge();
  const [wanted, setWanted] = useState<Choice | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const waiting = useRef(0);
  const rootRef = useRef(projectRoot);
  rootRef.current = projectRoot;

  useEffect(() => {
    if (waiting.current === 0 && summary !== NONE) setWanted(null);
  }, [summary]);
  // A session that re-opens in the chosen folder can drop its id for a moment; only another session clears the choice.
  const lastSessionId = useRef(sessionId);
  useEffect(() => {
    if (sessionId === null || sessionId === lastSessionId.current) return;
    lastSessionId.current = sessionId;
    setWanted(null);
  }, [sessionId]);

  const chosen = useMemo<ChosenPlace>(() => {
    if (wanted) {
      return {
        environmentId: wanted.environmentId,
        environmentName: wanted.environmentName ?? null,
        folders: wanted.folders,
      };
    }
    return {
      environmentId: summary.environmentId,
      environmentName: summary.name,
      folders: projectRoot ? [projectRoot, ...summary.folders] : [],
    };
  }, [wanted, summary, projectRoot]);

  const choose = useCallback(
    (choice: Choice) => {
      const [main, ...added] = choice.folders;
      if (!main) return;
      const { environmentId } = choice;
      setWanted(choice);
      waiting.current += 1;
      const apply = async () => {
        // The session moves first: an environment is copied only into a session in its folder.
        const there = rootRef.current !== undefined && folderKey(rootRef.current) === folderKey(main);
        if (!there) {
          const moved = await onSelectFolder?.(main, { notRecent: !choice.recent });
          if (moved === false) {
            if (environmentId !== null) onFailure();
            return;
          }
          rootRef.current = main;
        } else if (choice.recent && !isSandboxProjectRoot(main)) {
          addRecentFolder(main);
        }
        if (!bridge || !sessionId || !canBind) return;
        if (choice.add) {
          await memoryAddSessionFolders(bridge, { sessionId, folders: choice.add });
          return;
        }
        // A plain folder is bound too: it is the choice the next launch of this type starts from.
        await memoryBindSessionEnvironment(bridge, {
          sessionId,
          environmentId,
          ...(environmentId === null && added.length > 0 ? { folders: added } : {}),
        });
        // The bind copies the environment's own folders only.
        if (environmentId !== null && choice.sessionFolders?.length) {
          await memoryAddSessionFolders(bridge, { sessionId, folders: choice.sessionFolders });
        }
      };
      queue.current = queue.current
        .then(apply)
        .catch(onFailure)
        .finally(() => {
          waiting.current -= 1;
          if (waiting.current > 0) return;
          if (sessionId && canBind) notifyEnvironmentSaved(sessionId);
          else setWanted(null);
        });
      if (sessionId) notePlaceChange(sessionId, queue.current);
    },
    [bridge, sessionId, canBind, onSelectFolder, onFailure],
  );

  return { chosen, choose };
}
