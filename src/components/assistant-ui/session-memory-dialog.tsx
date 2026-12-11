import * as React from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useUnsavedEditsGate } from "@/glic/unsavedEditsGate";
import { useLocale, useT } from "@/browser/webview/i18n";
import { useSettingsBridge } from "@/browser/webview/nexusSettingsBridge";
import { memoryDeleteFile, memorySessionFiles, memoryWriteFile } from "@/browser/webview/settings/clients";
import type { SessionMemoryFile } from "@/browser/bridge/protocol";
import { relativeAge } from "@/browser/webview/layout/memoryDialogModel";

/**
 * The rail's Memory dialog (F-9): the memories saved for this session's
 * project, newest first, with one shown at a time to read, edit or delete.
 * Deleting asks first; an edit is conflict-checked against the text read.
 */
export function MemoryDialog({
  open,
  onOpenChange,
  sessionId,
  onOpenSettings,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessionId: string;
  onOpenSettings?: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const bridge = useSettingsBridge();
  const [state, setState] = React.useState<{ dir: string | null; autoMemoryEnabled: boolean; files: SessionMemoryFile[] } | null>(null);
  const [selected, setSelected] = React.useState<string | null>(null);
  const [editing, setEditing] = React.useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const [error, setError] = React.useState<"conflict" | "failed" | null>(null);
  const dirty = editing !== null && editing !== state?.files.find((file) => file.name === selected)?.content;
  useUnsavedEditsGate(open && dirty);

  const read = React.useCallback(async () => {
    if (!bridge) return;
    try {
      const next = await memorySessionFiles(bridge, sessionId);
      setState(next);
      setSelected((current) =>
        current && next.files.some((file) => file.name === current) ? current : (next.files[0]?.name ?? null),
      );
    } catch {
      setState({ dir: null, autoMemoryEnabled: true, files: [] });
    }
  }, [bridge, sessionId]);

  React.useEffect(() => {
    if (!open) return;
    setEditing(null);
    setConfirmDelete(false);
    setError(null);
    void read();
  }, [open, read]);

  const file = state?.files.find((entry) => entry.name === selected) ?? null;
  const select = (name: string) => {
    setSelected(name);
    setEditing(null);
    setConfirmDelete(false);
    setError(null);
  };

  const save = async () => {
    if (!bridge || !state?.dir || !file || editing === null) return;
    try {
      const result = await memoryWriteFile(bridge, { dir: state.dir, name: file.name, content: editing, expected: file.content });
      if (!result.ok) {
        setError("conflict");
        return;
      }
      setEditing(null);
      setError(null);
      await read();
    } catch {
      setError("failed");
    }
  };

  const remove = async () => {
    if (!bridge || !state?.dir || !file) return;
    try {
      await memoryDeleteFile(bridge, { dir: state.dir, name: file.name });
      setConfirmDelete(false);
      setSelected(null);
      await read();
    } catch {
      setError("failed");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="session-memory-dialog" className="flex h-[min(640px,85vh)] max-w-4xl flex-col gap-4">
        <div className="pe-6">
          <DialogTitle className="text-xl">{t("sessionRail.memory.title")}</DialogTitle>
          <DialogDescription className="mt-1">{t("sessionRail.memory.description")}</DialogDescription>
        </div>
        <div className="flex min-h-0 flex-1 gap-4">
          <div className="flex w-[38%] min-w-0 flex-col border-border border-e pe-3">
            <p className="px-2 pb-1 text-[12px] text-muted-foreground">{t("sessionRail.memory.savedBy")}</p>
            <ul data-testid="session-memory-list" className="min-h-0 flex-1 overflow-y-auto">
              {state === null ? (
                <li className="px-2 py-2 text-[13px] text-muted-foreground">{t("settings.loading")}</li>
              ) : state.files.length === 0 ? (
                <li className="px-2 py-2 text-[13px] text-muted-foreground">{t("sessionRail.memory.empty")}</li>
              ) : (
                state.files.map((entry) => (
                  <li key={entry.name}>
                    <button
                      type="button"
                      data-testid={`session-memory-item-${entry.name}`}
                      aria-current={entry.name === selected}
                      onClick={() => select(entry.name)}
                      className={cn(
                        "block w-full truncate rounded-lg border border-transparent px-2 py-2 text-start text-[13px] outline-none hover:bg-highlight focus-visible:focus-ring",
                        entry.name === selected && "border-primary",
                      )}
                    >
                      {entry.description || entry.title}
                    </button>
                  </li>
                ))
              )}
            </ul>
            <p className="border-border border-t px-2 pt-2 text-[12px] text-muted-foreground">
              {state?.autoMemoryEnabled === false ? t("sessionRail.memory.autoOff") : t("sessionRail.memory.autoOn")}{" "}
              {onOpenSettings ? (
                <button
                  type="button"
                  data-testid="session-memory-settings"
                  onClick={() => {
                    onOpenSettings();
                    onOpenChange(false);
                  }}
                  className="underline underline-offset-2 outline-none hover:text-foreground focus-visible:focus-ring"
                >
                  {t("sessionRail.memory.changeInSettings")}
                </button>
              ) : null}
            </p>
          </div>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
            {file ? (
              <>
                <h3 data-testid="session-memory-detail-title" className="font-medium text-[15px]">
                  {file.description || file.title}
                </h3>
                <p className="truncate font-mono text-[12px] text-muted-foreground" title={`${state?.dir ?? ""}${file.name}`}>
                  {`${state?.dir ?? ""}${file.name}`}
                </p>
                {file.modifiedMs > 0 ? (
                  <p className="text-[12px] text-muted-foreground">
                    {t("sessionRail.memory.savedAt", { age: relativeAge(file.modifiedMs, Date.now(), locale) })}
                  </p>
                ) : null}
                <div className="flex items-center gap-2">
                  {editing === null ? (
                    <>
                      <Button data-testid="session-memory-edit" variant="secondary" size="sm" onClick={() => setEditing(file.content)}>
                        {t("sessionRail.memory.edit")}
                      </Button>
                      {confirmDelete ? (
                        <>
                          <span className="text-[12px]">{t("sessionRail.memory.deleteConfirm")}</span>
                          <Button data-testid="session-memory-delete-confirm" variant="destructive" size="sm" onClick={() => void remove()}>
                            {t("sessionRail.memory.delete")}
                          </Button>
                          <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>
                            {t("sessionRail.memory.cancel")}
                          </Button>
                        </>
                      ) : (
                        <Button data-testid="session-memory-delete" variant="secondary" size="sm" onClick={() => setConfirmDelete(true)}>
                          {t("sessionRail.memory.delete")}
                        </Button>
                      )}
                    </>
                  ) : (
                    <>
                      <Button data-testid="session-memory-save" size="sm" disabled={!dirty} onClick={() => void save()}>
                        {t("sessionRail.instructions.save")}
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setEditing(null)}>
                        {t("sessionRail.memory.cancel")}
                      </Button>
                    </>
                  )}
                  {error ? (
                    <span className="text-[12px] text-destructive">
                      {error === "conflict" ? t("sessionRail.instructions.conflict") : t("sessionRail.instructions.saveFailed")}
                    </span>
                  ) : null}
                </div>
                {editing === null ? (
                  <div
                    data-testid="session-memory-body"
                    className="min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap rounded-xl border p-4 text-[13px] leading-relaxed"
                  >
                    {file.body}
                  </div>
                ) : (
                  <textarea
                    data-testid="session-memory-editor"
                    value={editing}
                    onChange={(event) => setEditing(event.target.value)}
                    className="min-h-0 flex-1 resize-none rounded-xl border bg-background p-3 font-mono text-[13px] outline-none focus-visible:focus-ring"
                  />
                )}
              </>
            ) : null}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
