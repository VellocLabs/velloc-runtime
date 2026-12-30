import {
  BoxIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  ExternalLinkIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  GitBranchIcon,
  SearchIcon,
  SettingsIcon,
  SquareTerminalIcon,
} from "lucide-react";
import {
  type FC,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { SessionSetupContext } from "@/browser/webview/sessionSetup";
import { cn } from "@/lib/utils";
import { useComposerRuntime } from "@assistant-ui/react";
import { useT } from "@/browser/webview/i18n";
import { getWorkspaceStore, useWorkspaceState } from "@/browser/webview/workspaceStore";
import { addRecentFolder } from "@/browser/webview/recentFoldersStorage";
import { isSandboxProjectRoot } from "@/browser/webview/projectTree";
import { resolveChipFolder } from "@/components/assistant-ui/resolveChipFolder";
import { useDesktopFolderNotice } from "@/browser/webview/desktopFolderNotice";
import { useCapabilities } from "@/browser/webview/useCan";
import { useSettingsBridge } from "@/browser/webview/nexusSettingsBridge";
import { memoryAddSessionFolders, memoryEnvironments, memoryForgetEnvironmentUse } from "@/browser/webview/settings/clients";
import { hasFolder } from "@/settings/folderChanges";
import { notePlaceChange } from "@/browser/webview/pendingSessionPlace";
import { folderKey } from "@/utils/folderKey";
import { basenameRuntimePath } from "@/utils/runtimePaths";
import { ProjectFolderContext, isChatTemplate } from './thread-contexts';
import { useSessionRail } from "./session-rail-context";
import { EnvironmentDialog, type EnvironmentDialogTarget } from "./session-environment-dialog";
import { SessionPlaceMenu } from "./session-place-menu";
import { withFolder, withoutFolder, type Place } from "./sessionPlaceModel";
import { useSessionPlace } from "./useSessionPlace";
import { useSavedEnvironments, useSessionEnvironmentSummary } from "./use-environments";
import { InstructionsDialog } from "./session-instructions-dialog";
import { MemoryDialog } from "./session-memory-dialog";
import { notifyEnvironmentSaved } from "./environment-saved-signal";
import { useMenuBeside, useMenuRoomAbove } from "./use-menu-room-above";

const ITEM_CLASS = "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-highlight";
const SEPARATOR = <div className="mx-1 my-1 h-px bg-border" aria-hidden="true" />;


// Git-branch chip shown next to the folder chip (folder name + current
// branch). Click → Switch branch (when the runtime published the local
// branches) and Copy branch name. A pick does not switch: it puts a request
// in the composer for the person to send. Exported for its render test.
export const ProjectBranchChip: FC<{ branch: string; branches?: string[] }> = ({ branch, branches }) => {
  const t = useT();
  const composer = useComposerRuntime({ optional: true });
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [hoverOpened, setHoverOpened] = useState(false);
  const [focusSwitch, setFocusSwitch] = useState(false);
  const [query, setQuery] = useState("");
  const menuRef = useRef<HTMLDivElement>(null);
  useMenuRoomAbove(menuRef, open);
  const switchRef = useRef<HTMLDivElement>(null);
  const switchInputRef = useRef<HTMLInputElement>(null);
  useMenuRoomAbove(switchRef, open && switching);
  useMenuBeside(menuRef, switchRef, open && switching);
  useEffect(() => {
    if (!open) {
      setSwitching(false);
      setHoverOpened(false);
      setFocusSwitch(false);
      setQuery("");
    }
  }, [open]);
  useEffect(() => {
    if (open && switching && focusSwitch) {
      switchInputRef.current?.focus();
      setFocusSwitch(false);
    }
  }, [open, switching, focusSwitch]);
  const canSwitch = !!composer && !!branches && branches.length > 0;
  const needle = query.trim().toLowerCase();
  const shownBranches = (branches ?? []).filter((name) => !needle || name.toLowerCase().includes(needle));
  const handlePick = (name: string) => {
    composer?.setText(t("projectFolder.switchBranchRequest", { name: "`" + name + "`" }));
    setOpen(false);
  };

  // Dismiss on outside-click / Escape (same pattern as the folder chip).
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const handleCopy = () => {
    try {
      void globalThis.navigator?.clipboard?.writeText(branch);
    } catch {
      // clipboard may be unavailable; best-effort.
    }
    setOpen(false);
  };

  return (
    <div
      ref={rootRef}
      className="aui-project-branch-chip-root relative w-fit max-w-full"
    >
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("projectFolder.branchLabel", { name: branch })}
        title={branch}
        className="aui-project-branch-chip flex h-6 max-w-full items-center gap-1 rounded-lg px-2 text-foreground text-body transition-colors hover:bg-highlight hover:text-foreground"
      >
        <GitBranchIcon className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="max-w-80 truncate">{branch}</span>
      </button>
      {open && (
        <div
          ref={menuRef}
          role="menu"
          className="aui-project-branch-menu absolute bottom-full left-0 z-50 mb-1 min-w-44 rounded-xl border bg-background p-1 shadow-md"
        >
          {canSwitch && (
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={switching}
              onClick={() => {
                if (switching && hoverOpened) {
                  setFocusSwitch(true);
                } else {
                  setSwitching((s) => !s);
                  if (!switching) setFocusSwitch(true);
                }
                setHoverOpened(false);
              }}
              onPointerEnter={(event) => {
                if (event.pointerType === "mouse") {
                  setSwitching(true);
                  setHoverOpened(true);
                }
              }}
              className="aui-project-branch-switch flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-highlight"
            >
              <GitBranchIcon className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
              <span className="flex-1">{t("projectFolder.switchBranch")}</span>
              <ChevronRightIcon className="size-3.5 shrink-0 opacity-60" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={handleCopy}
            onPointerEnter={(event) => {
              if (event.pointerType === "mouse") {
                setSwitching(false);
                setHoverOpened(false);
                setFocusSwitch(false);
              }
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-highlight"
          >
            <CopyIcon className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
            <span>{t("projectFolder.copyBranch")}</span>
          </button>
        </div>
      )}
      {/* Beside the menu, not inside it: the menu scrolls and would clip it. */}
      {open && switching && canSwitch && (
        <div
          ref={switchRef}
          data-testid="branch-switch-menu"
          className="aui-project-branch-switch-menu absolute bottom-full z-50 mb-1 w-72 max-w-[calc(100vw-1rem)] rounded-xl border bg-background p-1 shadow-md"
        >
          <div className="flex items-center gap-2 px-2.5 py-1.5">
            <SearchIcon className="size-3.5 shrink-0 opacity-60" aria-hidden="true" />
            <input
              ref={switchInputRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("projectFolder.searchBranches")}
              aria-label={t("projectFolder.searchBranches")}
              className="aui-project-branch-search min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            />
          </div>
          {SEPARATOR}
          <div role="menu" className="max-h-64 overflow-y-auto">
            {shownBranches.map((name) => (
              <button
                key={name}
                type="button"
                role="menuitemradio"
                aria-checked={name === branch}
                title={name}
                onClick={() => handlePick(name)}
                className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-highlight"
              >
                <span className="truncate">{name}</span>
                {name === branch && <CheckIcon className="size-3.5 shrink-0" />}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

// Composer-bottom chip showing the session's project folder (F-9). Before the
// first message its menu sets where the session starts (`SessionPlaceMenu`);
// once the session has messages the folder is fixed and the menu acts on the
// environment instead (Edit environment, Show in Explorer, Copy path, Add
// folder…, plus Open repository on GitHub for a github.com `origin` and Open
// in terminal pane). Exported for its render test.
export const CurrentProjectFolderChip: FC = () => {
  const t = useT();
  const controls = useContext(ProjectFolderContext);
  const setup = useContext(SessionSetupContext);
  const inSetup = setup !== null && (setup.view !== "notice" || setup.suggests);
  /** It names the step the setup asks for. */
  const asksHere = inSetup && controls?.needsProjectFolder === true;
  // Two items act on the HOST machine: "Show in Explorer" opens its file
  // manager (`ui.revealProjectFolder`) and "Open folder…" its native folder
  // picker (`ui.pickProjectFolder`), both `full`. A remote client gets no
  // "Show in Explorer", and its folder items say to add the folder on the
  // desktop. A `full` grant and a tree with no capability provider both
  // answer true, so the desktop menu is unchanged.
  const capabilities = useCapabilities();
  const canRevealFolder = capabilities.can("ui", "revealProjectFolder") && !!controls?.onRevealFolder;
  const folderNotice = useDesktopFolderNotice();
  const canPickFolder = folderNotice.access !== "none" && !!controls?.onOpenFolder;
  const rootRef = useRef<HTMLDivElement>(null);
  // Last bound folder we displayed — keeps a locked session's chip stable
  // against transient snapshot flips (see `resolveChipFolder`).
  const rememberedRootRef = useRef<string | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useMenuRoomAbove(menuRef, open);
  // The runtime's index, mirrored on the page: subscribing means a state that
  // lands after the menu opened still reaches it.
  const recent = useWorkspaceState(workspace => workspace.recentFolders);
  const [dialog, setDialog] = useState<"instructions" | "memory" | null>(null);
  const [environmentTarget, setEnvironmentTarget] = useState<EnvironmentDialogTarget | null>(null);
  const [failure, setFailure] = useState<"addFolder" | "environment" | null>(null);
  const rail = useSessionRail();
  const bridge = useSettingsBridge();
  const sessionId = rail?.sessionId ?? null;
  const railPickFolder = folderNotice.access === "pick" ? rail?.pickFolder : undefined;
  const explainAddFolder =
    folderNotice.access === "explain" && rail?.pickFolder ? () => folderNotice.explain("add") : undefined;
  // Read again each time the menu opens, so the check is on what the session uses now.
  const current = useSessionEnvironmentSummary(controls?.canPick ? sessionId : null, controls?.projectRoot, open);
  const canUseEnvironments =
    !!controls && !controls.locked && !!bridge && !!sessionId && capabilities.can("memory", "environments");
  const [forgotten, setForgotten] = useState(0);
  const environments = useSavedEnvironments(open && canUseEnvironments, forgotten);
  const onPlaceFailure = useCallback(() => setFailure("environment"), []);
  const { chosen, choose } = useSessionPlace({
    sessionId,
    projectRoot: controls?.needsProjectFolder ? undefined : controls?.projectRoot,
    summary: current,
    canBind: canUseEnvironments,
    onSelectFolder: controls?.onSelectFolder,
    onFailure: onPlaceFailure,
  });

  // Recorded when the menu closes: the rows stay where they are while it is open.
  const addedHere = useRef<string[]>([]);
  useEffect(() => {
    if (open) return;
    for (const path of addedHere.current) if (!isSandboxProjectRoot(path)) addRecentFolder(path);
    addedHere.current = [];
  }, [open]);
  const chosenRef = useRef(chosen);
  chosenRef.current = chosen;

  useEffect(() => {
    if (!failure) return;
    const timer = setTimeout(() => setFailure(null), 4000);
    return () => clearTimeout(timer);
  }, [failure]);

  // Dismiss on outside-click / Escape (same as ComposerModePicker).
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Gate: any session on a folder-picker-capable host gets the chip. `code` is
  // *forced* to bind (needsProjectFolder); agent/project default to their
  // per-type `<type>` root and may pick a different folder before the
  // first message. Mock/dev hosts (no native picker) still get no chip.
  // A chat session has no folder or environment to choose (F-9).
  if (!controls || !controls.canPick || isChatTemplate(controls.templateType)) {
    return null;
  }

  // Resolve the folder to show (stable across a locked session's lifetime, and
  // resilient to a transient snapshot reporting the sandbox / needs-folder).
  const {
    remembered,
    display: displayProjectRoot,
    showOpenCta,
  } = resolveChipFolder(rememberedRootRef.current, controls);
  rememberedRootRef.current = remembered;

  const folderName = displayProjectRoot
    ? basenameRuntimePath(displayProjectRoot)
    : "";
  // Show the "Open folder…" call-to-action only when genuinely unbound — never
  // for a locked (bound) session, even if a stray snapshot says otherwise.
  // A started session cannot open a folder, so it has nothing to show yet.
  if (controls.locked && showOpenCta) {
    return null;
  }
  const usesEnvironment = chosen.environmentId !== null;
  const addedCount = chosen.folders.length - 1;
  const mainName = !controls.locked && chosen.folders[0] ? basenameRuntimePath(chosen.folders[0]) : folderName;
  const placeName =
    chosen.environmentName ||
    (addedCount > 0 ? t("projectFolder.withAdded", { name: mainName, count: addedCount }) : mainName);
  const label = showOpenCta ? t("projectFolder.openFolder") : placeName;
  const ariaLabel = t("projectFolder.chipLabel", { name: label });

  // The folder has revealable/copyable actions whenever a real folder is bound.
  const hasFolderActions = !showOpenCta && !!displayProjectRoot;
  const ownWorkspaceRoot = controls.ownWorkspaceRoot;
  // The environment actions need the session and the settings bridge; the
  // Edit environment dialog is `full`, like the rail card's.
  const canEditEnvironment =
    controls.locked && !!bridge && !!sessionId && hasFolderActions &&
    capabilities.can("memory", "sessionEnvironment");
  const canAddFolder =
    controls.locked && !!bridge && !!sessionId && hasFolderActions && (!!railPickFolder || !!explainAddFolder) &&
    capabilities.can("memory", "addSessionFolders");
  const handleAddFolder = () => {
    setOpen(false);
    if (explainAddFolder) {
      explainAddFolder();
      return;
    }
    if (!bridge || !sessionId || !railPickFolder) return;
    void (async () => {
      const path = await railPickFolder();
      if (!path) return;
      await memoryAddSessionFolders(bridge, { sessionId, folders: [path] });
      notifyEnvironmentSaved(sessionId);
    })().catch(() => setFailure("addFolder"));
  };
  const pickFolder = (path: string) => {
    setOpen(false);
    choose({ folders: [path], environmentId: null, recent: true });
  };
  /** Those of `folders` an environment does not have. */
  const besides = (environment: { cwd: string; folders?: string[] }, folders: string[]) =>
    folders.filter((path) => !hasFolder([environment.cwd, ...(environment.folders ?? [])], path));
  // With an environment chosen, an added folder is this session's alone.
  const addFolder = (path: string) => {
    const place = chosenRef.current;
    const folders = withFolder(place.folders, path);
    choose({
      folders,
      environmentId: place.environmentId,
      ...(place.environmentId !== null ? { environmentName: place.environmentName ?? undefined, add: [path] } : {}),
    });
  };
  // Taking out a folder of the chosen environment leaves it; one of this session alone does not.
  const dropFolder = async (path: string) => {
    const { environmentId } = chosenRef.current;
    let environment = environments.find((row) => row.id === environmentId);
    if (environmentId !== null && !environment && bridge) {
      environment = (await memoryEnvironments(bridge)).environments.find((row) => row.id === environmentId);
      if (chosenRef.current.environmentId !== environmentId) return;
    }
    const folders = withoutFolder(chosenRef.current.folders, path);
    if (!environment || besides(environment, [path]).length === 0) {
      choose({ folders, environmentId: null });
      return;
    }
    choose({
      folders,
      environmentId,
      environmentName: environment.name,
      sessionFolders: besides(environment, folders),
    });
  };
  const openFolder = (add: boolean) => {
    setOpen(false);
    if (folderNotice.access === "explain") {
      folderNotice.explain("open");
      return;
    }
    // Without the rail's picker the page's own one opens the folder it picks.
    if (!railPickFolder) {
      controls.onOpenFolder?.();
      return;
    }
    void railPickFolder().then((path) => {
      if (!path) return;
      if (!add) {
        pickFolder(path);
        return;
      }
      addRecentFolder(path);
      addFolder(path);
    }, onPlaceFailure);
  };
  /** `kept`: folders of this session alone that stay with it. */
  const takeEnvironment = (environment: { id: string; name: string; cwd: string; folders: string[] }, kept: string[] = []) => {
    setOpen(false);
    const sessionFolders = besides(environment, kept);
    choose({
      folders: [environment.cwd, ...environment.folders, ...sessionFolders],
      environmentId: environment.id,
      environmentName: environment.name,
      sessionFolders,
    });
  };
  const forget = (place: Place) => {
    if (place.kind === "folder") {
      getWorkspaceStore().removeRecentFolder(place.path);
    } else if (bridge) {
      void memoryForgetEnvironmentUse(bridge, { id: place.id }).then(() => setForgotten((n) => n + 1), () => {});
    }
  };
  const openSessionDialog = (next: "instructions" | "memory") => {
    setEnvironmentTarget(null);
    setDialog(next);
  };
  const editEnvironment = (target: EnvironmentDialogTarget) => {
    setOpen(false);
    setEnvironmentTarget(target);
  };
  const handleReveal = () => {
    if (displayProjectRoot) controls.onRevealFolder?.(displayProjectRoot);
    setOpen(false);
  };
  const repositoryUrl = controls.onOpenExternalUrl ? controls.repositoryUrl : undefined;
  const handleOpenRepository = () => {
    if (repositoryUrl) controls.onOpenExternalUrl?.(repositoryUrl);
    setOpen(false);
  };
  const canOpenTerminal = hasFolderActions && !!controls.onOpenTerminalPane;
  const handleOpenTerminal = () => {
    controls.onOpenTerminalPane?.();
    setOpen(false);
  };
  const handleCopyPath = () => {
    if (displayProjectRoot) {
      try {
        void globalThis.navigator?.clipboard?.writeText(displayProjectRoot);
      } catch {
        // clipboard may be unavailable; best-effort.
      }
    }
    setOpen(false);
  };

  const folderChip = (
    <div
      ref={rootRef}
      className="aui-project-folder-chip-root relative w-fit max-w-full"
    >
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={ariaLabel}
        data-locked={controls.locked ? "true" : undefined}
        data-needs-folder={controls.needsProjectFolder ? "true" : undefined}
        title={chosen.folders.join("\n") || displayProjectRoot}
        className={cn(
          "aui-project-folder-chip flex h-6 max-w-full items-center gap-1 rounded-lg px-2 font-medium text-foreground text-body transition-colors hover:bg-highlight hover:text-foreground",
          // Over the setup steps or the suggestions it is a button among buttons.
          inSetup && "relative -start-2 h-7 gap-1.5 border bg-background px-[9px]",
          asksHere && "border-setup-hot-text text-setup-hot-text hover:text-setup-hot-text",
        )}
      >
        {usesEnvironment ? (
          <BoxIcon className="size-3.5 shrink-0" data-testid="place-icon-environment" aria-hidden="true" />
        ) : (
          <FolderIcon className="size-3.5 shrink-0" data-testid="place-icon-folder" aria-hidden="true" />
        )}
        <span className="max-w-40 truncate">{label}</span>
        {!asksHere && <ChevronDownIcon className="size-3 shrink-0" aria-hidden="true" />}
      </button>
      {open && !controls.locked && (
        <SessionPlaceMenu
          sources={{
            chosen,
            recent,
            environments,
            ...(ownWorkspaceRoot
              ? { ownWorkspace: { path: ownWorkspaceRoot, label: t("projectFolder.ownWorkspace") } }
              : {}),
          }}
          withEnvironments={canUseEnvironments}
          actions={{
            onPickFolder: pickFolder,
            ...(canUseEnvironments
              ? {
                  onAddFolder: (path: string) => {
                    addedHere.current.push(path);
                    addFolder(path);
                  },
                  onDropFolder: (path: string) => {
                    addedHere.current = addedHere.current.filter((added) => folderKey(added) !== folderKey(path));
                    const dropped = dropFolder(path).catch(onPlaceFailure);
                    if (sessionId) notePlaceChange(sessionId, dropped);
                  },
                }
              : {}),
            onPickEnvironment: (id) => {
              const environment = environments.find((row) => row.id === id);
              if (environment) takeEnvironment(environment);
              // Chosen but no longer saved: there is nothing to pick again.
              else setOpen(false);
            },
            ...(capabilities.can("workspace", "removeRecentFolder") ? { onForget: forget } : {}),
            ...(canPickFolder ? { onOpenFolder: () => openFolder(false) } : {}),
            ...(canPickFolder && canUseEnvironments && railPickFolder ? { onOpenAndAdd: () => openFolder(true) } : {}),
            onEditEnvironment: (id) => editEnvironment({ kind: "saved", id }),
            onNewEnvironment: () => editEnvironment({ kind: "new", folders: chosen.folders.slice(0, 1) }),
            ...(!usesEnvironment && addedCount > 0
              ? { onSaveAsEnvironment: () => editEnvironment({ kind: "new", folders: chosen.folders }) }
              : {}),
          }}
        />
      )}
      {open && controls.locked && (
        <div ref={menuRef} className="aui-project-folder-menu absolute bottom-full left-0 z-50 mb-1 min-w-56 overflow-x-hidden rounded-xl border bg-background p-1 shadow-md">
          <div role="menu">
              {canEditEnvironment && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => editEnvironment({ kind: "session", sessionId })}
                  className={ITEM_CLASS}
                >
                  <SettingsIcon className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
                  <span>{t("projectFolder.editEnvironment")}</span>
                </button>
              )}
              {hasFolderActions && canRevealFolder && (
                <button type="button" role="menuitem" onClick={handleReveal} className={ITEM_CLASS}>
                  <FolderOpenIcon className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
                  <span>{t("projectFolder.showInExplorer")}</span>
                </button>
              )}
              {hasFolderActions && repositoryUrl && (
                <button type="button" role="menuitem" onClick={handleOpenRepository} className={ITEM_CLASS}>
                  <ExternalLinkIcon className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
                  <span>{t("projectFolder.openRepository")}</span>
                </button>
              )}
              {hasFolderActions && (canEditEnvironment || canRevealFolder || !!repositoryUrl) && SEPARATOR}
              {hasFolderActions && (
                <button type="button" role="menuitem" onClick={handleCopyPath} className={ITEM_CLASS}>
                  <CopyIcon className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
                  <span>{t("projectFolder.copyPath")}</span>
                </button>
              )}
              {canAddFolder && (
                <button type="button" role="menuitem" onClick={handleAddFolder} className={ITEM_CLASS}>
                  <FolderPlusIcon className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
                  <span>{t("projectFolder.addFolder")}</span>
                </button>
              )}
              {canOpenTerminal && (
                <>
                  {SEPARATOR}
                  <button type="button" role="menuitem" onClick={handleOpenTerminal} className={ITEM_CLASS}>
                    <SquareTerminalIcon className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
                    <span>{t("projectFolder.openInTerminal")}</span>
                  </button>
                </>
              )}
          </div>
        </div>
      )}
      {failure && (
        <div
          role="alert"
          className="absolute bottom-full left-0 z-50 mb-1 whitespace-nowrap rounded-lg border bg-background px-2.5 py-1.5 text-sm text-destructive shadow-md"
        >
          {t(failure === "addFolder" ? "projectFolder.addFolderFailed" : "projectFolder.environmentFailed")}
        </div>
      )}
    </div>
  );

  // Folder name (first item) + the folder's git branch (second item).
  // Rendered inside the composer footer's single bottom row (folder left,
  // cache/context indicators right), so no standalone-row positioning here —
  // the parent row owns the bottom-margin compensation against the footer's
  // padding.
  return (
    <div className="aui-project-folder-row flex max-w-full items-center gap-1.5">
      {folderChip}
      {controls.branch ? <ProjectBranchChip branch={controls.branch} branches={controls.branches} /> : null}
      {folderNotice.notice}
      {environmentTarget && sessionId ? (
        <EnvironmentDialog
          open
          onOpenChange={(next) => {
            if (!next) setEnvironmentTarget(null);
          }}
          target={environmentTarget}
          {...(environmentTarget.kind === "session"
            ? {
                branch: controls.branch,
                onOpenInstructions: () => openSessionDialog("instructions"),
                onOpenMemory: () => openSessionDialog("memory"),
              }
            : {})}
          pickFolder={railPickFolder}
          onExplainAddFolder={explainAddFolder}
          onSaved={(saved, before) => {
            if (!saved) notifyEnvironmentSaved(sessionId);
            // Before the first message a new environment is used at once, and so is an edit of the chosen one.
            else if (environmentTarget.kind !== "session" && (environmentTarget.kind === "new" || saved.id === chosen.environmentId)) {
              // What the edited environment did not have was added to this session.
              const kept = environmentTarget.kind === "saved" ? chosen.folders.filter((path) => !hasFolder(before, path)) : [];
              takeEnvironment(saved, kept);
            }
          }}
        />
      ) : null}
      {canEditEnvironment && sessionId ? (
        <>
          <InstructionsDialog
            open={dialog === "instructions"}
            onOpenChange={(next) => setDialog(next ? "instructions" : null)}
            sessionId={sessionId}
            projectName={folderName}
          />
          <MemoryDialog
            open={dialog === "memory"}
            onOpenChange={(next) => setDialog(next ? "memory" : null)}
            sessionId={sessionId}
            onOpenSettings={rail?.openSettings ? () => rail.openSettings?.("memory") : undefined}
          />
        </>
      ) : null}
    </div>
  );
};
