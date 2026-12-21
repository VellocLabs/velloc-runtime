import * as React from "react";
import {
  ArrowLeftIcon,
  ChevronRightIcon,
  FolderIcon,
  BoxIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useT } from "@/browser/webview/i18n";
import { useSettingsBridge, type NexusSettingsBridge } from "@/browser/webview/nexusSettingsBridge";
import {
  memoryDeleteEnvironment,
  memoryEnvironment,
  memoryEnvironments,
  memorySessionEnvironment,
  memorySessionEnvironmentName,
  memoryWriteEnvironment,
  memoryWriteSessionEnvironment,
} from "@/browser/webview/settings/clients";
import type { MemoryBridgeActionMap } from "@/browser/bridge/protocol";
import {
  checkEnvRows,
  envRowsOf,
  type EnvRow,
} from "@/browser/webview/layout/environmentDialogModel";
import { hasFolder } from "@/settings/folderChanges";
import { basenameRuntimePath } from "@/utils/runtimePaths";
import { notifyEnvironmentSaved } from "./environment-saved-signal";
import { uniqueEnvironmentName } from "./environment-card-model";

/** `projectRoot`: the asking session's project folder; null when no session asks. */
type Loaded = MemoryBridgeActionMap["sessionEnvironment"]["result"];

const CARD_CLASS = "flex w-full min-w-0 items-center gap-3 rounded-xl border border-border px-4 py-3 text-start";
const LINK_CARD_CLASS = cn(
  CARD_CLASS,
  "outline-none hover:bg-highlight focus-visible:focus-ring",
);

const FAILURE_KEYS = {
  load: "sessionRail.environment.loadFailed",
  save: "sessionRail.environment.saveFailed",
  delete: "sessionRail.environment.deleteFailed",
} as const;

/**
 * What the dialog edits: the saved environment a session started from (or a new
 * one from the session's folders and variables when none is saved), a saved
 * environment, or a new one, starting from `folders`. A session keeps its own
 * folders and variables; a new one made from it becomes the one it uses.
 */
export type EnvironmentDialogTarget =
  | { kind: "session"; sessionId: string }
  | { kind: "saved"; id: string }
  | { kind: "new"; folders?: string[] };

const EMPTY: Loaded = { projectRoot: null, environmentId: null, name: null, folders: [], memoryCount: 0, env: {} };

async function loadTarget(bridge: NexusSettingsBridge, target: EnvironmentDialogTarget): Promise<Loaded> {
  switch (target.kind) {
    case "session": {
      const own = await memorySessionEnvironment(bridge, { sessionId: target.sessionId });
      if (own.environmentId) {
        return { ...own, ...(await memoryEnvironment(bridge, { id: own.environmentId })) };
      }
      const { environments } = await memoryEnvironments(bridge);
      const main = basenameRuntimePath(own.folders[0]?.path ?? "");
      return { ...own, name: uniqueEnvironmentName(main, environments.map((row) => row.name)) };
    }
    case "saved":
      return { ...EMPTY, ...(await memoryEnvironment(bridge, { id: target.id })), environmentId: target.id };
    case "new":
      return EMPTY;
  }
}

/**
 * The environment dialog (F-9): the environment's name, its folders (the one
 * its sessions run in first), its variables and, for a session, its memory.
 * Nothing is written until Save, except a confirmed delete.
 */
/**
 * Makes a saved environment of what the session has now and has the session use
 * it, its folders and variables unchanged; returns the new one's id.
 */
async function saveForSession(bridge: NexusSettingsBridge, sessionId: string, name: string): Promise<string> {
  const own = await memorySessionEnvironment(bridge, { sessionId });
  const folders = own.folders.slice(1).map((folder) => folder.path);
  await memoryWriteSessionEnvironment(bridge, { sessionId, name, env: own.env, folders });
  notifyEnvironmentSaved(sessionId);
  const { environmentId } = await memorySessionEnvironmentName(bridge, { sessionId });
  if (!environmentId) throw new Error("the session has no saved environment");
  return environmentId;
}

export function EnvironmentDialog({
  open,
  onOpenChange,
  target,
  branch,
  onOpenInstructions,
  onOpenMemory,
  pickFolder,
  onExplainAddFolder,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: EnvironmentDialogTarget;
  branch?: string;
  /** With `onOpenMemory`, for a session only. */
  onOpenInstructions?: () => void;
  onOpenMemory?: () => void;
  /** Without it the folders cannot be changed here. */
  pickFolder?: () => Promise<string | null>;
  /** Without `pickFolder`: *Add* is shown and calls this instead. */
  onExplainAddFolder?: () => void;
  /** After a save, with the environment as saved and the folders it had before, or after a delete (null). */
  onSaved?: (saved: { id: string; name: string; cwd: string; folders: string[] } | null, before: string[]) => void;
}) {
  const t = useT();
  const bridge = useSettingsBridge();
  const [loaded, setLoaded] = React.useState<Loaded | null>(null);
  const [name, setName] = React.useState("");
  // The folder the sessions run in, then the added ones.
  const [folders, setFolders] = React.useState<string[]>([]);
  const [rows, setRows] = React.useState<EnvRow[]>([]);
  const [view, setView] = React.useState<"main" | "variables">("main");
  const [saving, setSaving] = React.useState(false);
  const [failed, setFailed] = React.useState<keyof typeof FAILURE_KEYS | null>(null);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const targetRef = React.useRef(target);
  targetRef.current = target;
  const targetKey = JSON.stringify(target);

  React.useEffect(() => {
    if (!open || !bridge) return;
    let live = true;
    // Each opening starts from what is saved now, never from the last opening.
    const asked = targetRef.current;
    setView("main");
    setFailed(null);
    setConfirmDelete(false);
    setLoaded(null);
    setName("");
    setFolders([]);
    setRows([]);
    void loadTarget(bridge, asked).then(
      (next) => {
        if (!live) return;
        setLoaded(next);
        setName(next.name ?? "");
        setFolders(
          asked.kind === "new"
            ? (asked.folders ?? [])
            : next.folders.map((folder) => folder.path),
        );
        setRows(envRowsOf(next.env));
      },
      () => {
        if (live) setFailed("load");
      },
    );
    return () => {
      live = false;
    };
  }, [open, bridge, targetKey]);

  const check = checkEnvRows(rows);
  const variableCount = Object.keys(check.env).length;
  const memoryCount = loaded?.memoryCount ?? 0;
  const [primary, ...added] = folders;
  const forSession = target.kind === "session";
  // The branch, the instructions and the memory are the session's project's: the saved main folder may be another one.
  const atProject = !loaded?.projectRoot || (!!primary && hasFolder([loaded.projectRoot], primary));
  const canEditFolders = !!pickFolder && !!loaded;
  const showsAddFolder = canEditFolders || (!!onExplainAddFolder && !!loaded);

  const addFolder = async () => {
    if (!pickFolder) {
      onExplainAddFolder?.();
      return;
    }
    const path = await pickFolder();
    if (!path) return;
    setFolders((prev) => (hasFolder(prev, path) ? prev : [...prev, path]));
  };

  const save = async () => {
    if (!bridge || !loaded || !primary || check.invalid.length > 0) return;
    setSaving(true);
    setFailed(null);
    try {
      const fields = { name: name.trim(), env: check.env };
      // The session takes the environment first; what was changed in the dialog is then written to the saved one alone.
      const id =
        loaded.environmentId ?? (target.kind === "session" ? await saveForSession(bridge, target.sessionId, fields.name) : null);
      const saved = await memoryWriteEnvironment(bridge, { ...(id ? { id } : {}), ...fields, folders });
      onSaved?.({ id: saved.id, name: fields.name || basenameRuntimePath(primary), cwd: primary, folders: added }, loaded.folders.map((folder) => folder.path));
      onOpenChange(false);
    } catch {
      setFailed("save");
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!bridge || !loaded?.environmentId) return;
    setSaving(true);
    setFailed(null);
    try {
      await memoryDeleteEnvironment(bridge, { id: loaded.environmentId });
      onSaved?.(null, []);
      onOpenChange(false);
    } catch {
      setFailed("delete");
    } finally {
      setSaving(false);
      setConfirmDelete(false);
    }
  };

  const removeButton = (path: string) => (
    <button
      type="button"
      aria-label={t("sessionRail.environment.removeFolder")}
      title={t("sessionRail.environment.removeFolder")}
      onClick={() => setFolders((prev) => prev.filter((p) => p !== path))}
      className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-highlight hover:text-foreground focus-visible:focus-ring"
    >
      <XIcon aria-hidden className="size-4" />
    </button>
  );

  const loadedFolder = (path: string) => loaded?.folders.find((folder) => folder.path === path);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="session-environment-dialog" className="flex max-h-[85vh] max-w-xl flex-col gap-5">
        {view === "variables" ? (
          <div className="flex items-center gap-2 pe-6">
            <button
              type="button"
              data-testid="session-environment-back"
              aria-label={t("sessionRail.dialog.back")}
              onClick={() => setView("main")}
              className="flex size-8 items-center justify-center rounded-md outline-none hover:bg-highlight focus-visible:focus-ring"
            >
              <ArrowLeftIcon aria-hidden className="size-4" />
            </button>
            <DialogTitle className="text-xl">{t("sessionRail.environment.variables")}</DialogTitle>
            <DialogDescription className="sr-only">{t("sessionRail.environment.variablesHint")}</DialogDescription>
          </div>
        ) : (
          <div className="pe-6">
            <DialogTitle className="text-xl">{t(target.kind === "new" || (loaded && !loaded.environmentId) ? "sessionRail.environment.newTitle" : "sessionRail.environment.title")}</DialogTitle>
            <DialogDescription className="sr-only">{t("sessionRail.environment.description")}</DialogDescription>
          </div>
        )}

        {view === "variables" ? (
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
            <p className="text-[13px] text-muted-foreground">{t("sessionRail.environment.variablesHint")}</p>
            {rows.map((row, index) => (
              <div key={index} className="flex items-center gap-2" data-testid="session-environment-var-row">
                <input
                  value={row.key}
                  aria-label={t("sessionRail.environment.varName")}
                  placeholder={t("sessionRail.environment.varName")}
                  aria-invalid={check.invalid.includes(index)}
                  onChange={(e) => setRows((prev) => prev.map((r, i) => (i === index ? { ...r, key: e.target.value } : r)))}
                  className={cn(
                    "h-9 w-[40%] min-w-0 rounded-lg border border-border bg-transparent px-3 font-mono text-[13px] outline-none focus-visible:focus-ring",
                    check.invalid.includes(index) && "border-destructive",
                  )}
                />
                <input
                  value={row.value}
                  aria-label={t("sessionRail.environment.varValue")}
                  placeholder={t("sessionRail.environment.varValue")}
                  onChange={(e) => setRows((prev) => prev.map((r, i) => (i === index ? { ...r, value: e.target.value } : r)))}
                  className="h-9 min-w-0 flex-1 rounded-lg border border-border bg-transparent px-3 font-mono text-[13px] outline-none focus-visible:focus-ring"
                />
                <button
                  type="button"
                  aria-label={t("sessionRail.environment.removeVar")}
                  title={t("sessionRail.environment.removeVar")}
                  onClick={() => setRows((prev) => prev.filter((_, i) => i !== index))}
                  className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-highlight hover:text-foreground focus-visible:focus-ring"
                >
                  <Trash2Icon aria-hidden className="size-4" />
                </button>
              </div>
            ))}
            {check.invalid.length > 0 ? (
              <p className="text-[12px] text-destructive">{t("sessionRail.environment.varInvalid")}</p>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="self-start"
              data-testid="session-environment-add-var"
              onClick={() => setRows((prev) => [...prev, { key: "", value: "" }])}
            >
              <PlusIcon aria-hidden className="size-4" />
              {t("sessionRail.environment.addVar")}
            </Button>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
            <label className="flex flex-col gap-2">
              <span className="font-medium text-[14px]">{t("sessionRail.environment.name")}</span>
              <span className="flex h-12 items-center gap-3 rounded-xl bg-muted px-2">
                <span className="flex size-8 items-center justify-center rounded-md bg-background/60">
                  <BoxIcon aria-hidden strokeWidth={1.75} className="size-4" />
                </span>
                <input
                  data-testid="session-environment-name"
                  value={name}
                  placeholder={primary ? basenameRuntimePath(primary) : ""}
                  maxLength={80}
                  onChange={(e) => setName(e.target.value)}
                  className="h-full min-w-0 flex-1 bg-transparent text-[15px] outline-none"
                />
              </span>
            </label>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="font-medium text-[14px]">{t("sessionRail.environment.folders")}</span>
                {showsAddFolder ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    data-testid="session-environment-add-folder"
                    onClick={() => void addFolder()}
                  >
                    <PlusIcon aria-hidden className="size-4" />
                    {t("sessionRail.environment.addFolder")}
                  </Button>
                ) : null}
              </div>
              {primary ? (
                <div className={CARD_CLASS} data-testid="session-environment-folder">
                  <FolderIcon aria-hidden strokeWidth={1.75} className="size-4 shrink-0 text-muted-foreground" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[14px]" title={primary}>
                      {basenameRuntimePath(primary)}
                    </span>
                    {onOpenInstructions && atProject ? (
                      <button
                        type="button"
                        data-testid="session-environment-instructions"
                        onClick={onOpenInstructions}
                        className="flex items-center gap-0.5 self-start text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring"
                      >
                        {loadedFolder(primary)?.instructionFile ?? primary}
                        <ChevronRightIcon aria-hidden className="size-3.5" />
                      </button>
                    ) : (
                      <span className="truncate text-[13px] text-muted-foreground">
                        {loadedFolder(primary)?.instructionFile ?? primary}
                      </span>
                    )}
                  </span>
                  {branch && atProject ? (
                    <span className="flex shrink-0 items-center gap-1.5 text-[13px]" data-testid="session-environment-branch">
                      <span className="font-mono">{branch}</span>
                      <span className="text-muted-foreground">{t("sessionRail.environment.currentBranch")}</span>
                    </span>
                  ) : null}
                  {canEditFolders && !forSession ? removeButton(primary) : null}
                </div>
              ) : null}
              {added.map((path) => (
                <div key={path} className={CARD_CLASS} data-testid="session-environment-added-folder">
                  <FolderIcon aria-hidden strokeWidth={1.75} className="size-4 shrink-0 text-muted-foreground" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[14px]" title={path}>
                      {basenameRuntimePath(path)}
                    </span>
                    <span className="truncate text-[13px] text-muted-foreground">
                      {loadedFolder(path)?.instructionFile ?? path}
                    </span>
                  </span>
                  {canEditFolders ? removeButton(path) : null}
                </div>
              ))}
            </div>

            {onOpenMemory && atProject ? (
            <button type="button" data-testid="session-environment-memory" onClick={onOpenMemory} className={LINK_CARD_CLASS}>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-[14px]">{t("sessionRail.env.memory")}</span>
                <span className="text-[13px] text-muted-foreground">
                  {t(memoryCount === 1 ? "sessionRail.environment.notesOne" : "sessionRail.environment.notes", { count: memoryCount })}
                </span>
              </span>
              <ChevronRightIcon aria-hidden className="size-4 text-muted-foreground" />
            </button>
            ) : null}

            <button
              type="button"
              data-testid="session-environment-variables"
              onClick={() => setView("variables")}
              className={LINK_CARD_CLASS}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-[14px]">{t("sessionRail.environment.variables")}</span>
                <span className="text-[13px] text-muted-foreground">
                  {variableCount === 0
                    ? t("sessionRail.environment.noVariables")
                    : t(
                        variableCount === 1 ? "sessionRail.environment.variableCountOne" : "sessionRail.environment.variableCount",
                        { count: variableCount },
                      )}
                </span>
              </span>
              <ChevronRightIcon aria-hidden className="size-4 text-muted-foreground" />
            </button>
            <p className="text-[12px] text-muted-foreground">
              {t("sessionRail.environment.scopeSaved")}
            </p>
          </div>
        )}

        {failed ? (
          <p className="text-[12px] text-destructive" data-testid="session-environment-error">
            {t(FAILURE_KEYS[failed])}
          </p>
        ) : null}
        {confirmDelete ? <p className="text-[13px]">{t("sessionRail.environment.deleteConfirm")}</p> : null}
        <div className="flex justify-end gap-2">
          {loaded?.environmentId && view === "main" ? (
            <Button
              type="button"
              variant="destructive"
              data-testid={confirmDelete ? "session-environment-delete-confirm" : "session-environment-delete"}
              className="me-auto"
              disabled={saving}
              onClick={() => (confirmDelete ? void remove() : setConfirmDelete(true))}
            >
              {t("sessionRail.environment.delete")}
            </Button>
          ) : null}
          <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
            {t("sessionRail.environment.cancel")}
          </Button>
          <Button
            type="button"
            data-testid="session-environment-save"
            disabled={!loaded || !primary || saving || check.invalid.length > 0}
            onClick={() => void save()}
          >
            {t("sessionRail.environment.save")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
