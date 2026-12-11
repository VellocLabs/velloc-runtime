import * as React from "react";
import { ChevronLeftIcon, ChevronRightIcon, InfoIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useUnsavedEditsGate } from "@/glic/unsavedEditsGate";
import { useT } from "@/browser/webview/i18n";
import { useSettingsBridge } from "@/browser/webview/nexusSettingsBridge";
import {
  memoryProjectInstructions,
  memoryUserInstructions,
  memoryWriteProjectInstructions,
  memoryWriteUserInstructions,
} from "@/browser/webview/settings/clients";
import { useRightPanelContent } from "./right-panel-content-context";

/**
 * The rail's Instructions dialog (F-9): the session project's instruction
 * file ("Everyone on this project") or the user's own ("Only me"), edited in
 * place and saved on Save. Writes are conflict-checked against the text last
 * read; a project file that links elsewhere is opened in the file panel
 * instead of edited here.
 */

type Scope = "project" | "user";

type Loaded = {
  path: string | null;
  realPath: string | null;
  content: string;
  readable: boolean;
  linked: boolean;
};

export function InstructionsDialog({
  open,
  onOpenChange,
  sessionId,
  projectName,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessionId: string;
  projectName: string;
}) {
  const t = useT();
  const bridge = useSettingsBridge();
  const { openFile } = useRightPanelContent();
  const [scope, setScope] = React.useState<Scope>("project");
  const [loaded, setLoaded] = React.useState<Loaded | null>(null);
  const [draft, setDraft] = React.useState("");
  const [status, setStatus] = React.useState<"idle" | "saving" | "saved" | "conflict" | "failed">("idle");
  const dirty = loaded !== null && draft !== loaded.content;
  useUnsavedEditsGate(open && dirty);

  const read = React.useCallback(async () => {
    if (!bridge) return;
    setLoaded(null);
    try {
      const next: Loaded =
        scope === "project"
          ? await memoryProjectInstructions(bridge, sessionId)
          : { ...(await memoryUserInstructions(bridge)), realPath: null, linked: false };
      setLoaded(next);
      setDraft(next.content);
    } catch {
      setLoaded({ path: null, realPath: null, content: "", readable: false, linked: false });
      setDraft("");
    }
  }, [bridge, scope, sessionId]);

  React.useEffect(() => {
    if (!open) return;
    setStatus("idle");
    void read();
  }, [open, read]);

  const save = async () => {
    if (!bridge || !loaded || !dirty) return;
    setStatus("saving");
    try {
      const result =
        scope === "project"
          ? await memoryWriteProjectInstructions(bridge, { sessionId, content: draft, expected: loaded.content })
          : await memoryWriteUserInstructions(bridge, { content: draft, expected: loaded.content });
      if (!result.ok) {
        // Changed on disk since it was read: keep the draft, show the new baseline.
        setLoaded({ ...loaded, content: result.content });
        setStatus("conflict");
        return;
      }
      setLoaded({ ...loaded, content: result.content });
      setStatus("saved");
    } catch {
      setStatus("failed");
    }
  };

  const editable = !!loaded && loaded.readable && !loaded.linked && loaded.path !== null;
  const otherScope: Scope = scope === "project" ? "user" : "project";
  const scopeButton = (value: Scope, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={scope === value}
      data-testid={`session-instructions-scope-${value}`}
      onClick={() => setScope(value)}
      className={cn(
        "h-8 rounded-lg px-3 text-[13px] outline-none focus-visible:focus-ring",
        scope === value ? "border border-primary bg-background" : "text-foreground/80 hover:text-foreground",
      )}
    >
      {label}
    </button>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="session-instructions-dialog" className="max-w-2xl gap-5">
        <div className="flex items-center gap-2 pe-6">
          <button
            type="button"
            aria-label={t("sessionRail.dialog.back")}
            onClick={() => onOpenChange(false)}
            className="flex size-7 items-center justify-center rounded-md outline-none hover:bg-highlight focus-visible:focus-ring"
          >
            <ChevronLeftIcon aria-hidden className="size-4" />
          </button>
          <DialogTitle className="text-lg">{t("sessionRail.instructions.title", { name: projectName })}</DialogTitle>
        </div>
        <DialogDescription className="sr-only">{t("sessionRail.instructions.description")}</DialogDescription>
        <div role="tablist" className="flex w-fit gap-0.5 rounded-xl bg-muted p-0.5">
          {scopeButton("project", t("sessionRail.instructions.everyone"))}
          {scopeButton("user", t("sessionRail.instructions.onlyMe"))}
        </div>
        {loaded === null ? (
          <p className="text-[13px] text-muted-foreground">{t("settings.loading")}</p>
        ) : loaded.linked ? (
          <div data-testid="session-instructions-linked" className="flex items-center gap-3 rounded-xl border p-4 text-[13px]">
            <InfoIcon aria-hidden className="size-5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">{t("sessionRail.instructions.linked")}</span>
            {openFile && loaded.realPath ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  openFile({ path: loaded.realPath! });
                  onOpenChange(false);
                }}
              >
                {t("sessionRail.instructions.openInPanel")}
              </Button>
            ) : null}
          </div>
        ) : !loaded.readable ? (
          <p className="text-[13px] text-destructive">{t("sessionRail.instructions.unreadable")}</p>
        ) : (
          <textarea
            data-testid="session-instructions-editor"
            value={draft}
            disabled={!editable}
            placeholder={t("sessionRail.instructions.placeholder")}
            onChange={(event) => {
              setDraft(event.target.value);
              if (status !== "conflict") setStatus("idle");
            }}
            className="h-64 w-full resize-none rounded-xl border bg-background p-3 font-mono text-[13px] outline-none focus-visible:focus-ring"
          />
        )}
        <div className="flex items-center gap-2 text-[13px]">
          <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground" title={loaded?.path ?? undefined}>
            {loaded?.path ? (loaded.path.split(/[\\/]/).pop() ?? loaded.path) : ""}
          </span>
          <button
            type="button"
            data-testid="session-instructions-other"
            onClick={() => setScope(otherScope)}
            className="flex shrink-0 items-center gap-0.5 rounded-md px-1 text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring"
          >
            {otherScope === "user" ? t("sessionRail.instructions.personal") : t("sessionRail.instructions.project")}
            <ChevronRightIcon aria-hidden className="size-4" />
          </button>
        </div>
        <div className="flex items-center justify-end gap-3">
          {status === "conflict" ? (
            <span className="text-[12px] text-destructive">{t("sessionRail.instructions.conflict")}</span>
          ) : status === "failed" ? (
            <span className="text-[12px] text-destructive">{t("sessionRail.instructions.saveFailed")}</span>
          ) : status === "saved" ? (
            <span className="text-[12px] text-muted-foreground">{t("sessionRail.instructions.saved")}</span>
          ) : null}
          <Button
            data-testid="session-instructions-save"
            variant="secondary"
            disabled={!editable || !dirty || status === "saving"}
            onClick={() => void save()}
          >
            {t("sessionRail.instructions.save")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
