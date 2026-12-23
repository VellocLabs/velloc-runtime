import { useCallback, useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { rememberBounded } from "@/components/assistant-ui/boundedUiMemory";
import { PlanListItem } from "../tool-ui/plan/parts/ListItem";
import {
  useIsPartRevealTarget,
  usePartLineAttrs,
  useRevealSelf,
} from "./part-line-context";
import type { PlanTodoStatus } from "../tool-ui/plan/types";
import { ToolCallDetailBody } from "./tool-call-detail-body";
import {
  SPAWN_TOOL_ID,
  WORKSPACE_DIFF_TOOL_NAME,
  SUPER_EDIT_TOOL_NAME,
  SUPER_SHELL_TOOL_NAME,
  formatSuperEditToolLabel,
  formatToolLabel,
  isBackgroundAgentRequest,
  isBackgroundShellRequest,
} from "@/utils/toolLabels";
import {
  extractBackgroundTaskId,
  isPendingBackgroundAgentResult,
  ToolFallbackArgs,
  ToolFallbackError,
} from "./tool-fallback";
import { useToolLabelArgs } from "./use-tool-label-args";
import { tenseForCallStatus } from "../../utils/descriptionTense";
import {
  extractBackgroundShellResultPreview,
  extractShellWritesBlocked,
  isBackgroundShellToolName,
  type BrowserToolCallDetailRecord,
} from "../../utils/toolCallDetails";
import { useShellWritesBlockedNotice } from "./shell-writes-blocked";
import { BackgroundTaskJumpButton } from "./background-task-jump";
import { PanelJumpChevron } from "./panel-jump-chevron";
import { useT } from "@/browser/webview/i18n";
import { useBackgroundTasksContext } from "./background-tasks-context";
import { useRightPanelContent } from "./right-panel-content-context";
import { useToolCallDetailContext } from "./tool-call-detail-context";
import { fileBaseName } from "./file-content-view";
import { buildEditDiffTarget } from "./edit-tool-diff";
import { SKILL_TOOL_NAME } from "@/prompting/skillToolName";
import {
  EDIT_TOOL_ID,
  READ_TOOL_ID,
  WRITE_TOOL_ID,
} from "@/prompting/fileToolNames";
import { readSkillBodyRef } from "@/browser/webview/assistantUiAdapterParts";
import { toolPlanRowOpenState } from "./tool-plan-row-open-state";
import type { PartRowKind } from "./tool-plan-stream-part";

function planStatusForTool(
  statusType: string | undefined,
  cancelReason: string | undefined,
  isError: boolean | undefined,
): PlanTodoStatus {
  if (!statusType) return "pending";
  if (statusType === "running") return "in_progress";
  if (statusType === "incomplete") {
    // Two distinct failure modes for tools that didn't run to completion:
    //   - reason === "cancelled" → user/system stopped the tool   → cancelled
    //   - any other reason       → the tool errored mid-flight    → failed
    // The disc SVG differs (X vs. AlertCircle) so the user can tell them
    // apart at a glance without expanding the row.
    return cancelReason === "cancelled" ? "cancelled" : "failed";
  }
  if (statusType === "complete" && isError) {
    // The result envelope said `ok:false` — the tool ran to completion
    // but reported a failed outcome. Surface it as `failed` so the row
    // matches the user's mental model ("the tool didn't succeed"),
    // matching the same disc the hard-error path uses.
    return "failed";
  }
  if (cancelReason !== undefined) {
    // Defensive: belt-and-braces for non-conformant runtimes.
    return "cancelled";
  }
  return "completed";
}

type ToolCallPlanRowProps = {
  row: Extract<PartRowKind, { kind: "tool-call" }>;
  isLast: boolean;
  isNew: boolean;
};

/** Best-effort string view of a tool result (mirrors tool-fallback). */
function resultAsText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value == null) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function ToolCallPlanRow({ row, isLast, isNew }: ToolCallPlanRowProps) {
  const t = useT();
  // This row IS a transcript line, so it carries it and reveals itself
  // when asked. Without this the request reaches the run but stops at the
  // card, and the user is shown a summary instead of their line.
  const lineAttrs = usePartLineAttrs();
  const revealRef = useRevealSelf<HTMLLIElement>();
  const isRevealTarget = useIsPartRevealTarget();
  const { openTasksDrawer } = useBackgroundTasksContext();
  const { openFile, openDiff, openSkill, openWorkspaceDiff } =
    useRightPanelContent();
  const toolDetailContext = useToolCallDetailContext();
  // The args this row's LABEL renders from — the transcript args, or the
  // sidecar-recovered ones for a historical row whose args were stripped
  // whole (mirrors the single-tool ToolFallback card).
  const labelArgs = useToolLabelArgs(
    row.toolCallId,
    row.toolName,
    row.args,
    row.status?.type === "running",
  );
  const [open, setOpen] = useState<boolean>(
    () => toolPlanRowOpenState.get(row.toolCallId) ?? false,
  );
  useEffect(() => {
    if (isRevealTarget) setOpen(true);
  }, [isRevealTarget]);
  const handleOpenChange = useCallback(
    (next: boolean) => {
      setOpen(next);
      rememberBounded(toolPlanRowOpenState, row.toolCallId, next);
    },
    [row.toolCallId],
  );

  const statusType = row.status?.type;
  const cancelReason =
    row.status?.type === "incomplete" ? row.status.reason : undefined;
  const planStatus = planStatusForTool(statusType, cancelReason, row.isError);

  // Per-tool presentation, mirroring the single-tool ToolFallback card so a
  // tool renders identically whether it lands alone (ToolFallback) or among
  // ≥2 calls (this Plan surface). Without this the Plan surface fell back to
  // the raw `formatToolLabel` + inline args/result body for every tool:
  // `SuperEdit` showed its script source, `Skill` showed its args, and
  // Read/Edit hid the filename until expanded.
  const isRunJs = row.toolName === SUPER_EDIT_TOOL_NAME;
  const isSkill = row.toolName === SKILL_TOOL_NAME;
  const isRead = row.toolName === READ_TOOL_ID;
  const isEdit = row.toolName === EDIT_TOOL_ID;
  const isWrite = row.toolName === WRITE_TOOL_ID;
  const argsObj =
    labelArgs && typeof labelArgs === "object"
      ? (labelArgs as Record<string, unknown>)
      : {};
  const filePath =
    typeof argsObj.file_path === "string" ? argsObj.file_path : undefined;
  const skillArgName =
    typeof argsObj.skill === "string" ? argsObj.skill : undefined;

  // SuperEdit: the public task id IS the tool call id (SideTaskCoordinator
  // .registerRunJs), so the card jumps straight to this run's drawer detail —
  // its script source + result live there and load lazily, never inline.
  const runJsTaskId = isRunJs && openTasksDrawer ? row.toolCallId : null;
  // SuperShell: its drawer row is keyed by the tool call id as well (mirrors
  // ToolFallback), so the row jumps to the run's Super Shell detail.
  const superShellTaskId =
    row.toolName === SUPER_SHELL_TOOL_NAME && openTasksDrawer
      ? row.toolCallId
      : null;

  // Skill: a body-less one-liner ("Loading Skill: <name>" / "Skill: <name>")
  // with a ">>" jump to the SKILL.md instructions in the right panel. The body
  // ref rides the part result; absent (live, pre-reconcile) → no ">>" yet.
  const skillRef = isSkill ? readSkillBodyRef(row.result) : null;
  const skillName = skillRef?.name ?? skillArgName;
  const canOpenSkill =
    !!openSkill &&
    !!skillRef &&
    (skillRef.detailId !== null || skillRef.inlineBody !== null);

  // Shell classification (mirrors tool-fallback): a running background handoff
  // vs. a foreground-completed background task. A completed shell is NOT a
  // launch — it keeps its normal output body and just gains a jump.
  // Gate on the shell tool name: the `completed` preview branch matches any
  // result with a bare `task_id`, so a non-shell row must not be classified as a
  // background shell (mirrors tool-fallback and the adapter callers).
  const shellPreview = isBackgroundShellToolName(row.toolName)
    ? extractBackgroundShellResultPreview(row.result)
    : null;
  const shellTaskId = shellPreview?.shell_id ?? null;
  // The write guard's "N writes blocked" (F-45 G26), as on the single card;
  // the opened row's detail body lists the paths.
  const writesBlockedNotice = useShellWritesBlockedNotice(
    isBackgroundShellToolName(row.toolName)
      ? extractShellWritesBlocked(row.result)
      : null,
  );
  const isShellRunningHandoff = Boolean(
    shellPreview?.status === "running" ||
      (isBackgroundShellRequest(row.toolName, row.args) &&
        row.status?.type === "running"),
  );

  // A background AGENT launch (ack id in result, or an in-flight bg request).
  const agentTaskId =
    row.toolName === SPAWN_TOOL_ID
      ? extractBackgroundTaskId(resultAsText(row.result).trim())
      : null;
  const isAgentLaunch =
    agentTaskId !== null ||
    (row.toolName === SPAWN_TOOL_ID &&
      isBackgroundAgentRequest(row.args) &&
      (row.status?.type === "running" ||
        isPendingBackgroundAgentResult(row.result)));

  // The drawer jump id — agent launch, background shell (running OR completed),
  // or Super Edit; Skill jumps to its right-panel instructions instead.
  const backgroundTaskId = agentTaskId ?? shellTaskId;

  // A FAILED skill keeps the "Skill: <name>" label but drops the body-less
  // one-liner for an expandable body (args + error) so the failure is
  // diagnosable — same as SkillToolUI's failed card.
  const isSkillFailure = isSkill && planStatus === "failed";
  // "Args-only" rows: the full detail lives in the drawer / Skill panel, so ">" shows
  // only the call args. Read/Edit and a completed shell keep their lazy body; a failed
  // skill uses its own.
  const isArgsOnlyBody =
    isAgentLaunch ||
    isShellRunningHandoff ||
    runJsTaskId !== null ||
    superShellTaskId !== null ||
    (isSkill && !isSkillFailure);

  // Edit's filename opens the Diff panel; the hunks come from the lazily loaded
  // detail (buildEditDiffTarget), so fetch it on click (mirrors ToolFallback's
  // handleOpenEditDiff). Read only needs the path, so it opens directly.
  const handleOpenEditDiff = async () => {
    if (!openDiff) return;
    let record: BrowserToolCallDetailRecord | null | undefined =
      toolDetailContext?.getCachedToolCallDetail(row.toolCallId);
    if (record === undefined || record === null) {
      record = await toolDetailContext?.loadToolCallDetail(row.toolCallId);
    }
    const target = buildEditDiffTarget(record?.args ?? row.args, record?.editDiff);
    if (target) openDiff(target);
  };
  // WorkspaceDiff mirrors the single-tool card: the title jumps to the
  // named file's session diff, or (path-less) the turn-history Diff tab.
  const isWorkspaceDiff = row.toolName === WORKSPACE_DIFF_TOOL_NAME;
  const workspaceDiffPath =
    isWorkspaceDiff && typeof argsObj.path === "string"
      ? argsObj.path
      : undefined;
  const labelLinkHandler =
    (isRead || isWrite) && openFile && filePath
      ? () => openFile({ path: filePath })
      : isEdit && openDiff && filePath
        ? handleOpenEditDiff
        : isWorkspaceDiff && openWorkspaceDiff
          ? () => openWorkspaceDiff(workspaceDiffPath)
          : undefined;

  const descriptionTense = tenseForCallStatus(
    statusType,
    row.isError,
    isShellRunningHandoff,
  );
  const labelText = isRunJs
    ? formatSuperEditToolLabel(labelArgs, descriptionTense)
    : isSkill
      ? skillName
        ? statusType === "running"
          ? t("skill.cardLabelLoading", { name: skillName })
          : t("skill.cardLabel", { name: skillName })
        : t("skill.cardLabelUnnamed")
      : isRead && filePath
        ? `Read ${fileBaseName(filePath)}`
        : isEdit && filePath
          ? `Edited ${fileBaseName(filePath)}`
          : isWrite && filePath
            ? `Wrote ${fileBaseName(filePath)}`
            : formatToolLabel(row.toolName, labelArgs, descriptionTense);

  const label = (
    // The truncate span must be a FLEX ITEM (min-w-0) for `truncate` to clip —
    // a bare inline `truncate` span ignores overflow, so a long tool label
    // (e.g. "PowerShell: <cmd>") runs past the chevron and bleeds into the row.
    // Mirrors TodoItemRow's working wrapper (see todo-section.tsx).
    <span className="flex min-w-0">
      {labelLinkHandler ? (
        <span
          role="link"
          tabIndex={0}
          data-slot="plan-tool-row-title-link"
          className={cn(
            "min-w-0 cursor-pointer truncate hover:underline",
            statusType === "running" && "font-semibold",
          )}
          onClick={(event) => {
            event.stopPropagation();
            void labelLinkHandler();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.stopPropagation();
              event.preventDefault();
              void labelLinkHandler();
            }
          }}
        >
          {labelText}
        </span>
      ) : (
        <span
          className={cn(
            "min-w-0 truncate",
            statusType === "running" && "font-semibold",
          )}
        >
          {labelText}
        </span>
      )}
      {writesBlockedNotice ? (
        <span
          data-slot="plan-tool-row-notice"
          className="ml-2 shrink-0 text-muted-foreground"
        >
          {writesBlockedNotice}
        </span>
      ) : null}
    </span>
  );

  // Every jump-to-background/panel control is the same compact ">>" glyph
  // (PanelJumpChevron / BackgroundTaskJumpButton both render it), on the header
  // line beside the ">" collapse chevron. Agent launch + background shell
  // (running OR completed) jump to the drawer; Super Edit / Super Shell to
  // their drawer detail; a settled Skill to the right-panel instructions.
  const trailingAction =
    backgroundTaskId && openTasksDrawer ? (
      <BackgroundTaskJumpButton
        taskId={backgroundTaskId}
        isAgent={row.toolName === SPAWN_TOOL_ID}
      />
    ) : runJsTaskId ? (
      <PanelJumpChevron
        onOpen={() => openTasksDrawer?.(runJsTaskId)}
        label={t("backgroundTasks.openInDrawer")}
        dataTestId="run-js-jump-to-background-tasks"
      />
    ) : superShellTaskId ? (
      <PanelJumpChevron
        onOpen={() => openTasksDrawer?.(superShellTaskId)}
        label={t("backgroundTasks.openInDrawer")}
        dataTestId="super-shell-jump-to-background-tasks"
      />
    ) : canOpenSkill ? (
      <PanelJumpChevron
        onOpen={() => {
          if (!skillRef) return;
          openSkill!({
            name: skillRef.name,
            ...(skillRef.args !== undefined ? { args: skillRef.args } : {}),
            detailId: skillRef.detailId,
            inlineBody: skillRef.inlineBody,
          });
        }}
        label={t("skill.viewInPanel")}
        dataTestId="skill-view-in-panel"
      />
    ) : undefined;

  return (
    <PlanListItem
      rowRef={revealRef}
      {...lineAttrs}
      status={planStatus}
      label={label}
      showConnector={!isLast}
      open={open}
      onOpenChange={handleOpenChange}
      trailingAction={trailingAction}
      className={cn(
        isNew &&
          "motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-1 motion-safe:duration-300 motion-safe:ease-out",
      )}
    >
      {isArgsOnlyBody ? (
        // Launch / Skill / Super Edit / Super Shell row: the full detail lives
        // in the drawer / Skill panel (reached via ">>"); the ">" expand shows
        // just the call args. `labelArgs` carries the slim command/description
        // (and the inline agent prompt) synchronously, so no sidecar fetch is
        // needed.
        <div className="flex flex-col gap-2 text-sm" data-slot="tool-call-detail-body">
          <ToolFallbackArgs value={labelArgs} />
          <ToolFallbackError status={row.status} />
        </div>
      ) : isSkillFailure ? (
        // Skill args ride the transcript row INLINE (sanitize keeps `{skill,
        // args}`), but the skill body/detail is lazy — a skill that fails before
        // its sidecar is written has none, so ToolCallDetailBody's lazy
        // `detail?.args` would render nothing. Show the inline args + the error
        // directly, mirroring SkillToolUI's failed card.
        <div className="flex flex-col gap-2 text-sm" data-slot="tool-call-detail-body">
          <ToolFallbackArgs value={row.args} />
          <ToolFallbackError status={row.status} />
        </div>
      ) : (
        <ToolCallDetailBody
          toolCallId={row.toolCallId}
          toolName={row.toolName}
          args={row.args}
          result={row.result}
          status={row.status}
          isError={row.isError}
          open={open}
        />
      )}
    </PlanListItem>
  );
}
