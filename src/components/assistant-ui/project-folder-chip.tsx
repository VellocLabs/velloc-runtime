import {
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  GitBranchIcon,
  SearchIcon,
  SettingsIcon,
} from "lucide-react";
import {
  type FC,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { useT } from "@/browser/webview/i18n";
import { useWorkspaceState } from "@/browser/webview/workspaceStore";
import { resolveChipFolder } from "@/components/assistant-ui/resolveChipFolder";
import { useCapabilities } from "@/browser/webview/useCan";
import { useSettingsBridge } from "@/browser/webview/nexusSettingsBridge";
import { basenameRuntimePath } from "@/utils/runtimePaths";
import { ProjectFolderContext } from './thread-contexts';
import { useSessionRail } from "./session-rail-context";
import { applyFolders, EnvironmentDialog } from "./session-environment-dialog";
import { InstructionsDialog } from "./session-instructions-dialog";
import { MemoryDialog } from "./session-memory-dialog";
import { notifyEnvironmentSaved } from "./environment-saved-signal";

const ITEM_CLASS = "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-highlight";
const SEPARATOR = <div className="mx-1 my-1 h-px bg-border" aria-hidden="true" />;

// Normalize a path for display-time equality (trailing-separator + slash-style
// differences): the resolved `projectRoot` carries a trailing separator while a
// recent-folder `path` (straight from the picker) does not, so a raw `===`
// would never mark the current folder. Cosmetic only (drives the ✓), so a
// case-sensitive compare after normalizing is sufficient.
function isSameFolderPath(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  return norm(a) === norm(b);
}

// Git-branch chip shown next to the folder chip (folder name + current
// branch). Click → a small "Copy branch name" menu. The branch comes from the runtime snapshot
// (`projectBranch`, resolved via the host Bash tool).
const ProjectBranchChip: FC<{ branch: string }> = ({ branch }) => {
  const t = useT();
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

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
        className="aui-project-branch-chip flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-muted-foreground text-body transition-colors hover:bg-highlight hover:text-foreground"
      >
        <GitBranchIcon className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
        <span className="max-w-80 truncate">{branch}</span>
      </button>
      {open && (
        <div
          role="menu"
          className="aui-project-branch-menu absolute bottom-full left-0 z-50 mb-1 min-w-44 overflow-hidden rounded-xl border bg-background p-1 shadow-md"
        >
          <button
            type="button"
            role="menuitem"
            onClick={handleCopy}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-highlight"
          >
            <CopyIcon className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
            <span>{t("projectFolder.copyBranch")}</span>
          </button>
        </div>
      )}
    </div>
  );
};

// Composer-bottom chip showing the session's project folder (F-9). Before the
// first message its menu switches folders (search, recent folders with a ✓ on
// the current, "Open folder…"); once the session has messages the folder is
// fixed and the menu acts on the environment instead (Edit environment,
// Show in Explorer, Copy path, Add folder…). Exported for its render test.
export const CurrentProjectFolderChip: FC = () => {
  const t = useT();
  const controls = useContext(ProjectFolderContext);
  // Two items act on the HOST machine: "Show in Explorer" opens its file
  // manager (`ui.revealProjectFolder`) and "Open folder…" its native folder
  // picker (`ui.pickProjectFolder`), both `full`. A scoped connection gets
  // neither item instead of one that is refused when clicked; Copy path and
  // the folder switcher's known folders stay. A `full` grant and a tree with
  // no capability provider both answer true, so the desktop menu is unchanged.
  const capabilities = useCapabilities();
  const canRevealFolder = capabilities.can("ui", "revealProjectFolder") && !!controls?.onRevealFolder;
  const canPickFolder = capabilities.can("ui", "pickProjectFolder") && !!controls?.onOpenFolder;
  const rootRef = useRef<HTMLDivElement>(null);
  // Last bound folder we displayed — keeps a locked session's chip stable
  // against transient snapshot flips (see `resolveChipFolder`).
  const rememberedRootRef = useRef<string | undefined>(undefined);
  const [open, setOpen] = useState(false);
  // The runtime's index, mirrored on the page: subscribing means a state that
  // lands after the menu opened still reaches it.
  const recent = useWorkspaceState(workspace => workspace.recentFolders);
  const [query, setQuery] = useState("");
  const [dialog, setDialog] = useState<"environment" | "instructions" | "memory" | null>(null);
  const [addFailed, setAddFailed] = useState(false);
  const rail = useSessionRail();
  const bridge = useSettingsBridge();
  const sessionId = rail?.sessionId ?? null;
  const railPickFolder = capabilities.can("ui", "pickProjectFolder") ? rail?.pickFolder : undefined;
  const railConnection = rail?.runtimeConnection;

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  useEffect(() => {
    if (!addFailed) return;
    const timer = setTimeout(() => setAddFailed(false), 4000);
    return () => clearTimeout(timer);
  }, [addFailed]);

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
  // *forced* to bind (needsProjectFolder); agent/chat/project default to their
  // per-type `<type>` root and may pick a different folder before the
  // first message. Mock/dev hosts (no native picker) still get no chip.
  if (!controls || !controls.canPick) {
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
  const label = showOpenCta ? t("projectFolder.openFolder") : folderName;
  const ariaLabel = t("projectFolder.chipLabel", { name: label });

  // The folder has revealable/copyable actions whenever a real folder is bound.
  const hasFolderActions = !showOpenCta && !!displayProjectRoot;
  // Recent bound folders EXCLUDING the current one — the current folder is
  // rendered separately at the top of the switcher (checked), so the active
  // folder is always visible even when it is the per-type default
  // (`shared-workspace/<type>`), which never enters the bound-folders MRU. This
  // also de-dupes the current folder out of the "Recent" section.
  const otherRecent = displayProjectRoot
    ? recent.filter((f) => !isSameFolderPath(f.path, displayProjectRoot))
    : recent;
  const needle = query.trim().toLowerCase();
  const matches = (name: string, path: string) =>
    !needle || name.toLowerCase().includes(needle) || path.toLowerCase().includes(needle);
  const showCurrent = !!displayProjectRoot && matches(folderName, displayProjectRoot);
  const shownRecent = otherRecent.filter((f) => matches(f.name, f.path));
  // The environment actions need the session and the settings bridge; the
  // Edit environment dialog is `full`, like the rail card's.
  const canEditEnvironment =
    controls.locked && !!bridge && !!sessionId && hasFolderActions &&
    capabilities.can("memory", "sessionEnvironment");
  const canAddFolder =
    controls.locked && !!sessionId && hasFolderActions && !!railPickFolder && !!railConnection;
  const handleAddFolder = () => {
    setOpen(false);
    if (!sessionId || !railPickFolder || !railConnection) return;
    void (async () => {
      const path = await railPickFolder();
      if (!path) return;
      await applyFolders(railConnection, sessionId, "addDirectories", [path]);
    })().catch(() => setAddFailed(true));
  };
  const handleReveal = () => {
    if (displayProjectRoot) controls.onRevealFolder?.(displayProjectRoot);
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
        title={displayProjectRoot}
        className="aui-project-folder-chip flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 font-medium text-muted-foreground text-body transition-colors hover:bg-highlight hover:text-foreground"
      >
        <FolderIcon className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
        <span className="max-w-40 truncate">{label}</span>
        <ChevronDownIcon className="size-3 shrink-0 opacity-60" aria-hidden="true" />
      </button>
      {open && (
        <div className="aui-project-folder-menu absolute bottom-full left-0 z-50 mb-1 min-w-56 overflow-hidden rounded-xl border bg-background p-1 shadow-md">
          {!controls.locked && otherRecent.length > 0 && (
            <>
              <div className="flex items-center gap-2 px-2.5 py-1.5">
                <SearchIcon className="size-3.5 shrink-0 opacity-60" aria-hidden="true" />
                <input
                  type="search"
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t("projectFolder.search")}
                  aria-label={t("projectFolder.search")}
                  className="aui-project-folder-search min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                />
              </div>
              {SEPARATOR}
            </>
          )}
          <div role="menu">
          {controls.locked ? (
            <>
              {canEditEnvironment && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    setDialog("environment");
                  }}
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
              {hasFolderActions && (canEditEnvironment || canRevealFolder) && SEPARATOR}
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
            </>
          ) : (
            <>
              {hasFolderActions && (
                <>
                  {canRevealFolder && (
                    <button type="button" role="menuitem" onClick={handleReveal} className={ITEM_CLASS}>
                      <FolderOpenIcon className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
                      <span>{t("projectFolder.showInExplorer")}</span>
                    </button>
                  )}
                  <button type="button" role="menuitem" onClick={handleCopyPath} className={ITEM_CLASS}>
                    <CopyIcon className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
                    <span>{t("projectFolder.copyPath")}</span>
                  </button>
                  {(showCurrent || shownRecent.length > 0 || canPickFolder) && SEPARATOR}
                </>
              )}
              {/* The current folder is always listed (checked), including the
                  per-type default that never enters the recents index. */}
              {showCurrent && (
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={true}
                  title={displayProjectRoot}
                  onClick={() => setOpen(false)}
                  className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-highlight"
                >
                  <span className="truncate">{folderName}</span>
                  <CheckIcon className="size-3.5 shrink-0" />
                </button>
              )}
              {shownRecent.length > 0 && (
                <>
                  <div className="px-2.5 py-1 text-muted-foreground text-xs select-none">
                    {t("projectFolder.recent")}
                  </div>
                  {shownRecent.map((folder) => (
                    <button
                      key={folder.path}
                      type="button"
                      role="menuitemradio"
                      aria-checked={false}
                      title={folder.path}
                      onClick={() => {
                        controls.onSelectFolder(folder.path);
                        setOpen(false);
                      }}
                      className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-highlight"
                    >
                      <span className="truncate">{folder.name}</span>
                    </button>
                  ))}
                </>
              )}
              {canPickFolder && (
                <>
                  {(showCurrent || shownRecent.length > 0) && SEPARATOR}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      controls.onOpenFolder?.();
                      setOpen(false);
                    }}
                    className={`aui-project-folder-menu-open ${ITEM_CLASS}`}
                  >
                    <FolderIcon className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
                    <span>{t("projectFolder.openFolder")}</span>
                  </button>
                </>
              )}
            </>
          )}
          </div>
        </div>
      )}
      {addFailed && (
        <div
          role="alert"
          className="absolute bottom-full left-0 z-50 mb-1 whitespace-nowrap rounded-lg border bg-background px-2.5 py-1.5 text-sm text-destructive shadow-md"
        >
          {t("projectFolder.addFolderFailed")}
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
    <div className="aui-project-folder-row flex max-w-full items-center gap-1.5 ml-5">
      {folderChip}
      {controls.branch ? <ProjectBranchChip branch={controls.branch} /> : null}
      {canEditEnvironment && sessionId ? (
        <>
          <EnvironmentDialog
            open={dialog === "environment"}
            onOpenChange={(next) => setDialog(next ? "environment" : null)}
            sessionId={sessionId}
            projectName={folderName}
            branch={controls.branch}
            onOpenInstructions={() => setDialog("instructions")}
            onOpenMemory={() => setDialog("memory")}
            pickFolder={railPickFolder}
            runtimeConnection={railConnection}
            onSaved={() => notifyEnvironmentSaved(sessionId)}
          />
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
