import * as React from "react";
import { useCardOpen } from "./session-card-view";
import {
  BrainIcon,
  CopyIcon,
  FolderIcon,
  GitBranchIcon,
  LaptopIcon,
  MonitorIcon,
  SettingsIcon,
  StickyNoteIcon,
  type LucideIcon,
} from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/browser/webview/i18n";
import { writeClipboard } from "@/utils/clipboard";
import { basenameRuntimePath } from "@/utils/runtimePaths";
import { useRemoteAccessView } from "@/browser/webview/remote/remoteAccessView";
import { mayIssue, useCan, useCapabilities } from "@/browser/webview/useCan";
import { InfoCard, type HandleProps } from "./session-info-card";
import { RemoteClientPageContext, useSessionRail } from "./session-rail-context";
import { ProjectFolderContext } from "./thread-contexts";
import { InstructionsDialog } from "./session-instructions-dialog";
import { MemoryDialog } from "./session-memory-dialog";
import { RemoteLinkMenu } from "./session-remote-link-menu";
import { EnvironmentDialog } from "./session-environment-dialog";
import { useSettingsBridge } from "@/browser/webview/nexusSettingsBridge";
import { memorySessionEnvironmentName } from "@/browser/webview/settings/clients";

/**
 * The rail's Environment card (F-9): where the session runs — this computer,
 * its project folder and branch — with its instructions, its memory and the
 * remote-control switch. Replaces the composer's folder and branch chips once
 * the first message is sent. Folded by default to the environment's name (its
 * saved name, else the project folder's); the gear opens Edit environment.
 */

const ROW_CLASS =
  "flex h-8 w-full min-w-0 items-center gap-2 rounded-lg px-1 text-start text-[13px] outline-none hover:bg-highlight focus-visible:focus-ring disabled:cursor-default disabled:hover:bg-transparent";
const ICON_CLASS = "size-4 shrink-0 text-muted-foreground";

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
  const [savedName, setSavedName] = React.useState<string | null>(null);
  const [nameGeneration, setNameGeneration] = React.useState(0);
  const bridge = useSettingsBridge();
  const [copied, setCopied] = React.useState(false);
  const remotePage = React.useContext(RemoteClientPageContext);
  // Showing the folder acts on the host machine (`full`): a scoped connection gets plain text.
  const capabilities = useCapabilities();
  const reveal = capabilities.can("ui", "revealProjectFolder") ? folder?.onRevealFolder : undefined;
  const canRemote = useCan("remote", "setAccess") && !remotePage;
  const { view, connection } = useRemoteAccessView(rail?.runtimeConnection, canRemote);
  const projectRoot = rail?.projectRoot;
  const branch = rail?.branch;
  const projectName = projectRoot ? basenameRuntimePath(projectRoot) : "";
  const environmentName = savedName || projectName;
  const access = view?.access;
  const sessionId = rail?.sessionId ?? null;
  // The environment actions are `full`: a scoped page keeps the settings link.
  const canEditEnvironment =
    !!bridge && !!sessionId && !!projectRoot && capabilities.can("memory", "sessionEnvironment");
  const pickFolder = capabilities.can("ui", "pickProjectFolder") ? rail?.pickFolder : undefined;
  // Sent by the card itself, so it waits for a pending grant.
  const mayReadName = mayIssue(capabilities, "memory", "sessionEnvironmentName");

  React.useEffect(() => {
    setSavedName(null);
    if (!canEditEnvironment || !mayReadName || !bridge || !sessionId) return;
    let live = true;
    void memorySessionEnvironmentName(bridge, { sessionId }).then(
      (env) => {
        if (live) setSavedName(env.name);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [canEditEnvironment, mayReadName, bridge, sessionId, nameGeneration]);

  React.useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const onRemoteChange = (next: boolean) => {
    // Turning remote access on, or off with devices attached, goes through the
    // Remote access page's own confirmations.
    if (next || (access?.clients ?? 0) > 0 || !connection) {
      rail?.openSettings?.("remoteAccess");
      return;
    }
    void connection.request("remote.setAccess", { enabled: false }).catch(() => {});
  };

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
              canEditEnvironment || rail?.openSettings ? (
                <button
                  type="button"
                  data-testid="session-env-settings"
                  aria-label={t("sessionRail.env.settings")}
                  title={t("sessionRail.env.settings")}
                  onClick={() => (canEditEnvironment ? setDialog("environment") : rail?.openSettings?.("general"))}
                  className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-highlight hover:text-foreground focus-visible:focus-ring"
                >
                  <SettingsIcon aria-hidden strokeWidth={1.75} className="size-4" />
                </button>
              ) : null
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
                  className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-highlight hover:text-foreground focus-visible:focus-ring"
                >
                  <CopyIcon aria-hidden strokeWidth={1.75} className="size-3.5" />
                </button>
              }
              title={reveal ? t("projectFolder.showInExplorer") : projectRoot}
              onClick={reveal ? () => reveal(projectRoot) : undefined}
            />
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
          {canRemote && access?.supported ? (
            <div className="flex h-8 min-w-0 items-center gap-2 px-1 text-[13px]">
              <MonitorIcon aria-hidden strokeWidth={1.75} className={ICON_CLASS} />
              <span className="min-w-0 flex-1 truncate">{t("sessionRail.env.remoteControl")}</span>
              {access.enabled && connection ? <RemoteLinkMenu access={access} connection={connection} /> : null}
              <Switch
                data-testid="session-env-remote"
                checked={access.enabled}
                onCheckedChange={onRemoteChange}
                aria-label={t("sessionRail.env.remoteControl")}
              />
            </div>
          ) : null}
        </div>
      ) : null}
      {rail?.sessionId ? (
        <>
          {canEditEnvironment ? (
            <EnvironmentDialog
              open={dialog === "environment"}
              onOpenChange={(next) => setDialog(next ? "environment" : null)}
              sessionId={rail.sessionId}
              projectName={projectName}
              branch={branch}
              onOpenInstructions={() => setDialog("instructions")}
              onOpenMemory={() => setDialog("memory")}
              pickFolder={pickFolder}
              runtimeConnection={rail.runtimeConnection}
              onSaved={() => setNameGeneration((n) => n + 1)}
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
