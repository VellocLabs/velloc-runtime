import * as React from "react";
import {
  ArrowLeftIcon,
  ChevronRightIcon,
  FolderIcon,
  LaptopIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useT } from "@/browser/webview/i18n";
import { useSettingsBridge } from "@/browser/webview/nexusSettingsBridge";
import { memorySessionEnvironment, memoryWriteSessionEnvironment } from "@/browser/webview/settings/clients";
import type { MemoryBridgeActionMap } from "@/browser/bridge/protocol";
import type { RuntimeConnection } from "@/browser/runtimeClient/RuntimeConnection";
import {
  checkEnvRows,
  envRowsOf,
  folderChanges,
  hasFolder,
  type EnvRow,
} from "@/browser/webview/layout/environmentDialogModel";
import { basenameRuntimePath } from "@/utils/runtimePaths";

type Loaded = MemoryBridgeActionMap["sessionEnvironment"]["result"];

const CARD_CLASS = "flex w-full min-w-0 items-center gap-3 rounded-xl border border-border px-4 py-3 text-start";
const LINK_CARD_CLASS = cn(
  CARD_CLASS,
  "outline-none hover:bg-highlight focus-visible:focus-ring",
);

/** Sends one folder edit to the session, applied live and saved in the project's local settings. */
export async function applyFolders(
  connection: () => Promise<RuntimeConnection>,
  sessionId: string,
  type: "addDirectories" | "removeDirectories",
  directories: string[],
) {
  if (directories.length === 0) return;
  const conn = await connection();
  await conn.request("session.applyPermissionUpdate", {
    sessionId,
    payload: { update: { type, directories, destination: "localSettings" } },
  });
}

/**
 * The rail's Edit environment dialog (F-9): the environment's name, its
 * folders (the project folder, then the ones added), its memory and its
 * variables. Nothing is written until Save.
 */
export function EnvironmentDialog({
  open,
  onOpenChange,
  sessionId,
  projectName,
  branch,
  onOpenInstructions,
  onOpenMemory,
  pickFolder,
  runtimeConnection,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessionId: string;
  projectName: string;
  branch?: string;
  onOpenInstructions: () => void;
  onOpenMemory: () => void;
  pickFolder?: () => Promise<string | null>;
  runtimeConnection?: () => Promise<RuntimeConnection>;
  onSaved: () => void;
}) {
  const t = useT();
  const bridge = useSettingsBridge();
  const [loaded, setLoaded] = React.useState<Loaded | null>(null);
  const [name, setName] = React.useState("");
  const [folders, setFolders] = React.useState<string[]>([]);
  const [rows, setRows] = React.useState<EnvRow[]>([]);
  const [view, setView] = React.useState<"main" | "variables">("main");
  const [saving, setSaving] = React.useState(false);
  const [failed, setFailed] = React.useState<"load" | "save" | null>(null);

  React.useEffect(() => {
    if (!open || !bridge) return;
    let live = true;
    // Each opening starts from what is saved now, never from the last opening.
    setView("main");
    setFailed(null);
    setLoaded(null);
    setName("");
    setFolders([]);
    setRows([]);
    void memorySessionEnvironment(bridge, { sessionId }).then(
      (next) => {
        if (!live) return;
        setLoaded(next);
        setName(next.name ?? "");
        setFolders(next.folders.slice(1).map((folder) => folder.path));
        setRows(envRowsOf(next.env));
      },
      () => {
        if (live) setFailed("load");
      },
    );
    return () => {
      live = false;
    };
  }, [open, bridge, sessionId]);

  const check = checkEnvRows(rows);
  const variableCount = Object.keys(check.env).length;
  const memoryCount = loaded?.memoryCount ?? 0;
  const primary = loaded?.folders[0];
  const canEditFolders = !!pickFolder && !!runtimeConnection;

  const addFolder = async () => {
    const path = await pickFolder?.();
    if (!path || !loaded?.projectRoot) return;
    if (hasFolder([loaded.projectRoot, ...folders], path)) return;
    setFolders((prev) => [...prev, path]);
  };

  const save = async () => {
    if (!bridge || !loaded?.projectRoot || check.invalid.length > 0) return;
    setSaving(true);
    setFailed(null);
    try {
      await memoryWriteSessionEnvironment(bridge, { sessionId, name: name.trim(), env: check.env, folders });
      // The session reaches the folders at once; the permission update also keeps them for its project.
      if (runtimeConnection) {
        const before = loaded.folders.slice(1).map((folder) => folder.path);
        const { added, removed } = folderChanges(before, folders);
        await applyFolders(runtimeConnection, sessionId, "addDirectories", added);
        await applyFolders(runtimeConnection, sessionId, "removeDirectories", removed);
      }
      onSaved();
      onOpenChange(false);
    } catch {
      setFailed("save");
    } finally {
      setSaving(false);
    }
  };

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
            <DialogTitle className="text-xl">{t("sessionRail.environment.title")}</DialogTitle>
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
                  <LaptopIcon aria-hidden strokeWidth={1.75} className="size-4" />
                </span>
                <input
                  data-testid="session-environment-name"
                  value={name}
                  placeholder={projectName}
                  maxLength={80}
                  onChange={(e) => setName(e.target.value)}
                  className="h-full min-w-0 flex-1 bg-transparent text-[15px] outline-none"
                />
              </span>
            </label>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="font-medium text-[14px]">{t("sessionRail.environment.folders")}</span>
                {canEditFolders ? (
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
                    <span className="truncate text-[14px]" title={primary.path}>
                      {basenameRuntimePath(primary.path)}
                    </span>
                    <button
                      type="button"
                      data-testid="session-environment-instructions"
                      onClick={onOpenInstructions}
                      className="flex items-center gap-0.5 self-start text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring"
                    >
                      {primary.instructionFile}
                      <ChevronRightIcon aria-hidden className="size-3.5" />
                    </button>
                  </span>
                  {branch ? (
                    <span className="flex shrink-0 items-center gap-1.5 text-[13px]" data-testid="session-environment-branch">
                      <span className="font-mono">{branch}</span>
                      <span className="text-muted-foreground">{t("sessionRail.environment.currentBranch")}</span>
                    </span>
                  ) : null}
                </div>
              ) : null}
              {folders.map((path) => (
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
                  {canEditFolders ? (
                    <button
                      type="button"
                      aria-label={t("sessionRail.environment.removeFolder")}
                      title={t("sessionRail.environment.removeFolder")}
                      onClick={() => setFolders((prev) => prev.filter((p) => p !== path))}
                      className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-highlight hover:text-foreground focus-visible:focus-ring"
                    >
                      <XIcon aria-hidden className="size-4" />
                    </button>
                  ) : null}
                </div>
              ))}
            </div>

            <button type="button" data-testid="session-environment-memory" onClick={onOpenMemory} className={LINK_CARD_CLASS}>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-[14px]">{t("sessionRail.env.memory")}</span>
                <span className="text-[13px] text-muted-foreground">
                  {t(memoryCount === 1 ? "sessionRail.environment.notesOne" : "sessionRail.environment.notes", { count: memoryCount })}
                </span>
              </span>
              <ChevronRightIcon aria-hidden className="size-4 text-muted-foreground" />
            </button>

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
          </div>
        )}

        {failed ? (
          <p className="text-[12px] text-destructive" data-testid="session-environment-error">
            {t(failed === "load" ? "sessionRail.environment.loadFailed" : "sessionRail.environment.saveFailed")}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
            {t("sessionRail.environment.cancel")}
          </Button>
          <Button
            type="button"
            data-testid="session-environment-save"
            disabled={!loaded?.projectRoot || saving || check.invalid.length > 0}
            onClick={() => void save()}
          >
            {t("sessionRail.environment.save")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
