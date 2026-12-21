import * as React from "react";
import { useCardExpanded, useCardOpen } from "./session-card-view";
import {
  BrainIcon,
  CopyIcon,
  FolderIcon,
  GitBranchIcon,
  LaptopIcon,
  SettingsIcon,
  StickyNoteIcon,
  type LucideIcon,
} from "lucide-react";
import { useT } from "@/browser/webview/i18n";
import { writeClipboard } from "@/utils/clipboard";
import { basenameRuntimePath } from "@/utils/runtimePaths";
import { useDesktopFolderNotice } from "@/browser/webview/desktopFolderNotice";
import { mayIssue, useCapabilities } from "@/browser/webview/useCan";
import { InfoCard, type HandleProps } from "./session-info-card";
import { useSessionRail } from "./session-rail-context";
import { ProjectFolderContext } from "./thread-contexts";
import { InstructionsDialog } from "./session-instructions-dialog";
import { MemoryDialog } from "./session-memory-dialog";
import { EnvironmentDialog } from "./session-environment-dialog";
import { NONE, useSessionEnvironmentSummary } from "./use-environments";
import { useSettingsBridge } from "@/browser/webview/nexusSettingsBridge";
import { memoryProjectInstructions } from "@/browser/webview/settings/clients";
import { FOLDER_ROWS_SHOWN, folderRowsOf } from "./environment-card-model";

/**
 * The rail's Environment card (F-9): where the session runs — this computer,
 * its folders (the main one first, the rest as peers) — with its instructions,
 * its memory. A session with no saved environment offers Save, which makes one
 * from its folders and has the session use it; otherwise the gear edits the
 * saved one. Neither changes this session's folders or variables. Folded by
 * default to the environment's name (its saved name, else the project folder's).
 */

const ROW_CLASS =
  "flex h-8 w-full min-w-0 items-center gap-2 rounded-lg px-1 text-start text-[13px] outline-none hover:bg-highlight focus-visible:focus-ring disabled:cursor-default disabled:hover:bg-transparent";
const ICON_CLASS = "size-4 shrink-0 text-muted-foreground";
const ICON_BUTTON_CLASS =
  "flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-highlight hover:text-foreground focus-visible:focus-ring";
const TEXT_BUTTON_CLASS =
  "shrink-0 rounded-md px-2 text-[12px] text-muted-foreground outline-none hover:bg-highlight hover:text-foreground focus-visible:focus-ring";

function Row({
  icon: Icon,
  testId,
  label,
  detail,
  title,
  onClick,
  trailing,
  dataPath,
}: {
  icon: LucideIcon;
  testId: string;
  label: string;
  detail?: string;
  title?: string;
  onClick?: () => void;
  trailing?: React.ReactNode;
  /** The full path the row names, for anything that reads it back. */
  dataPath?: string;
}) {
  return (
    <div className="flex min-w-0 items-center gap-1">
      <button type="button" data-testid={testId} data-path={dataPath} title={title} disabled={!onClick} onClick={onClick} className={ROW_CLASS}>
        <Icon aria-hidden strokeWidth={1.75} className={ICON_CLASS} />
        <span className="shrink-0 truncate">{label}</span>
        {detail ? <span className="min-w-0 truncate text-muted-foreground">· {detail}</span> : null}
      </button>
      {trailing}
    </div>
  );
}

export function EnvironmentCard({ flat, label, handle }: { flat: boolean; label: string; handle: HandleProps }) {
  const t = useT();
  const rail = useSessionRail();
  const folder = React.useContext(ProjectFolderContext);
  const [open, toggleOpen] = useCardOpen("environment", false);
  const [dialog, setDialog] = React.useState<"environment" | "instructions" | "memory" | null>(null);
  const [foldersExpanded, setFoldersExpanded] = useCardExpanded("environment.folders");
  // null until read; a project folder with no instruction file shows an add link.
  const [hasInstructions, setHasInstructions] = React.useState<boolean | null>(null);
  const bridge = useSettingsBridge();
  const [copied, setCopied] = React.useState(false);
  // Showing the folder acts on the host machine (`full`): a scoped connection gets plain text.
  const capabilities = useCapabilities();
  const reveal = capabilities.can("ui", "revealProjectFolder") ? folder?.onRevealFolder : undefined;
  const projectRoot = rail?.projectRoot;
  const branch = rail?.branch;
  const projectName = projectRoot ? basenameRuntimePath(projectRoot) : "";
  const sessionId = rail?.sessionId ?? null;
  const summary = useSessionEnvironmentSummary(sessionId, projectRoot);
  const environmentName = summary.name || projectName;
  // The environment actions are `full`: a scoped page keeps the settings link.
  const canEditEnvironment =
    !!bridge && !!sessionId && !!projectRoot && capabilities.can("memory", "sessionEnvironment");
  const folderNotice = useDesktopFolderNotice();
  // Not while the session's own is still unread: a saved one would show Save for a moment.
  const offersSave = canEditEnvironment && summary !== NONE && !summary.environmentId;
  const pickFolder = folderNotice.access === "pick" ? rail?.pickFolder : undefined;
  const explainAddFolder =
    folderNotice.access === "explain" && rail?.pickFolder ? () => folderNotice.explain("add") : undefined;
  const extraFolders = folderRowsOf(summary.folders, foldersExpanded);

  React.useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const mayReadInstructions = mayIssue(capabilities, "memory", "projectInstructions");
  React.useEffect(() => setHasInstructions(null), [sessionId, projectRoot]);
  // Read again when the dialog closes: it may have made the file.
  const editingInstructions = dialog === "instructions";
  React.useEffect(() => {
    if (!open || editingInstructions || !mayReadInstructions || !bridge || !sessionId || !projectRoot) return;
    let live = true;
    void memoryProjectInstructions(bridge, sessionId).then(
      (next) => {
        if (live) setHasInstructions(next.exists);
      },
      () => {
        if (live) setHasInstructions(null);
      },
    );
    return () => {
      live = false;
    };
  }, [open, editingInstructions, mayReadInstructions, bridge, sessionId, projectRoot]);

  return (
    <InfoCard
      id="environment"
      flat={flat}
      label={label}
      handle={handle}
      expanded={open}
      onActivate={toggleOpen}
      summary={open ? null : environmentName || null}
    >
      {open ? (
        <div data-testid="session-card-environment-rows" className="mt-0.5 flex flex-col">
          <Row
            icon={LaptopIcon}
            testId="session-env-host"
            label={environmentName || t("sessionRail.env.thisComputer")}
            detail={environmentName ? t("sessionRail.env.thisComputer") : undefined}
            trailing={
              <>
                {offersSave ? (
                  <button type="button" data-testid="session-env-save" onClick={() => setDialog("environment")} className={TEXT_BUTTON_CLASS}>
                    {t("sessionRail.environment.save")}
                  </button>
                ) : canEditEnvironment || rail?.openSettings ? (
                  <button
                    type="button"
                    data-testid="session-env-settings"
                    aria-label={t("sessionRail.env.settings")}
                    title={t("sessionRail.env.settings")}
                    onClick={() => (canEditEnvironment ? setDialog("environment") : rail?.openSettings?.("general"))}
                    className={ICON_BUTTON_CLASS}
                  >
                    <SettingsIcon aria-hidden strokeWidth={1.75} className="size-4" />
                  </button>
                ) : null}
              </>
            }
          />
          {projectRoot ? (
            <Row
              icon={FolderIcon}
              testId="session-env-folder"
              label={projectName}
              detail={projectRoot}
              dataPath={projectRoot}
              trailing={
                <button
                  type="button"
                  data-testid="session-env-copy-path"
                  aria-label={t("projectFolder.copyPath")}
                  title={t("projectFolder.copyPath")}
                  onClick={() => {
                    void writeClipboard(projectRoot).catch(() => {});
                  }}
                  className={ICON_BUTTON_CLASS}
                >
                  <CopyIcon aria-hidden strokeWidth={1.75} className="size-3.5" />
                </button>
              }
              title={reveal ? t("projectFolder.showInExplorer") : projectRoot}
              onClick={reveal ? () => reveal(projectRoot) : undefined}
            />
          ) : null}
          {extraFolders.map((path) => (
            <Row
              key={path}
              icon={FolderIcon}
              testId="session-env-folder-extra"
              label={basenameRuntimePath(path)}
              detail={path}
              dataPath={path}
              title={reveal ? t("projectFolder.showInExplorer") : path}
              onClick={reveal ? () => reveal(path) : undefined}
            />
          ))}
          {summary.folders.length > FOLDER_ROWS_SHOWN ? (
            <button
              type="button"
              data-testid="session-env-folders-more"
              aria-expanded={foldersExpanded}
              onClick={() => setFoldersExpanded(!foldersExpanded)}
              className="mt-0.5 flex h-8 w-full items-center rounded-lg px-1 text-start text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring"
            >
              {foldersExpanded ? t("sessionCards.showLess") : t("sessionCards.showMore")}
            </button>
          ) : null}
          {branch ? (
            <Row
              icon={GitBranchIcon}
              testId="session-env-branch"
              label={copied ? t("sessionRail.env.copied") : branch}
              title={t("projectFolder.copyBranch")}
              onClick={() => {
                void writeClipboard(branch).then(() => setCopied(true), () => {});
              }}
            />
          ) : null}
          {rail?.sessionId && projectRoot ? (
            <Row
              icon={StickyNoteIcon}
              testId="session-env-instructions"
              label={t("sessionRail.env.instructions")}
              onClick={() => setDialog("instructions")}
              trailing={
                hasInstructions === false ? (
                  <button
                    type="button"
                    data-testid="session-env-instructions-add"
                    onClick={() => setDialog("instructions")}
                    className={TEXT_BUTTON_CLASS}
                  >
                    {t("sessionRail.env.addInstructions")}
                  </button>
                ) : null
              }
            />
          ) : null}
          {rail?.sessionId ? (
            <Row
              icon={BrainIcon}
              testId="session-env-memory"
              label={t("sessionRail.env.memory")}
              onClick={() => setDialog("memory")}
            />
          ) : null}
        </div>
      ) : null}
      {folderNotice.notice}
      {rail?.sessionId ? (
        <>
          {canEditEnvironment ? (
            <EnvironmentDialog
              open={dialog === "environment"}
              onOpenChange={(next) => setDialog(next ? "environment" : null)}
              target={{ kind: "session", sessionId: rail.sessionId }}
              branch={branch}
              onOpenInstructions={() => setDialog("instructions")}
              onOpenMemory={() => setDialog("memory")}
              pickFolder={pickFolder}
              onExplainAddFolder={explainAddFolder}
            />
          ) : null}
          <InstructionsDialog
            open={dialog === "instructions"}
            onOpenChange={(next) => setDialog(next ? "instructions" : null)}
            sessionId={rail.sessionId}
            projectName={projectName}
          />
          <MemoryDialog
            open={dialog === "memory"}
            onOpenChange={(next) => setDialog(next ? "memory" : null)}
            sessionId={rail.sessionId}
            onOpenSettings={rail.openSettings ? () => rail.openSettings?.("memory") : undefined}
          />
        </>
      ) : null}
    </InfoCard>
  );
}
