import { memo, type FC } from "react";
import { useAssistantState } from "@assistant-ui/react";
import { useShallow } from "zustand/react/shallow";
import { Ban, BrainIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { PlanCard, usePlanCardOpen } from "./plan-card";
import {
  NarrationPart,
  type ToolRunState,
} from "./narration-lead";
import {
  getTodoSectionToolTarget,
} from "../../utils/todoSections";
import {
  classifyToolGroupWork,
  isFailedToolCall,
  describeToolGroupWork,
  emptyToolGroupWorkTally,
} from "../../utils/toolGroupSummary";
import { formatToolLabel } from "@/utils/toolLabels";
import { rememberNarration } from "./planNarrationMemory";
import { useLocale, useT } from "@/browser/webview/i18n";
import { ModToolGroupSite, type ModToolUsePart } from "./mod-transcript-sites";
import { isSiteHooked, useModUi } from "./mod-ui-context";
import {
  type AggregateMessagePart,
  ToolPlanStreamPart,
} from "./tool-plan-stream-part";

/**
 * The header line a reasoning part contributes: its LAST non-empty paragraph,
 * since that is what the model is thinking about now — a streaming thought
 * grows at the end, and its opening lines are stale by the time a call runs.
 * Bold markers are dropped (reasoning summaries open each paragraph with a
 * `**Title**`); the header renders plain text.
 */
export function reasoningNarration(text: string | undefined): string {
  if (typeof text !== "string") return "";
  const paragraphs = text.split(/\n\s*\n/);
  for (let i = paragraphs.length - 1; i >= 0; i--) {
    const paragraph = paragraphs[i]!.replace(/\*\*/g, "").trim();
    if (paragraph) return paragraph;
  }
  return "";
}

const TOOL_BATCH_METADATA_KEY = "toolBatch";

// Aggregate snapshot — ALL fields must be primitives so `useShallow`'s
// reference comparison stays stable across renders. The first iteration of
// this component returned a `rows: StreamRow[]` array here; every selector
// call produced a new array, the shallow check failed every render, and
// react-store re-entered the selector → infinite render loop. The same
// trap is called out in ToolGroup's top comment — do not regress.
type ToolPlanStreamSnapshot = {
  runningToolName: string | undefined;
  /** Formatted label of the running tool (e.g. "Sub-agent: …", "create tab"),
   *  used as the narration fallback when the tool has no preamble text. */
  runningToolLabel: string | undefined;
  /** Formatted label of the range's latest call, set only while no call
   *  runs and the card is active: the tool line between calls, without the
   *  "Running" verb. */
  latestToolLabel: string | undefined;
  activeCount: number;
  concurrentBatchSize: number;
  callTotal: number;
  cancelledCount: number;
  errorCount: number;
  /**
   * Calls and failed calls per kind of work, for the header sentence. Flat
   * primitives, not a nested object: `useShallow` compares per field with
   * `Object.is`, and a fresh object each selector call would never be equal.
   */
  commandCount: number;
  commandFailed: number;
  readCount: number;
  readFailed: number;
  editedCount: number;
  editedFailed: number;
  deletedCount: number;
  deletedFailed: number;
  otherCount: number;
  otherFailed: number;
  /** Basename/target of the running tool, else the last tool — the header's
   *  final chip, mirroring the todo `currentOrLastTarget`. */
  currentOrLastTarget: string | undefined;
  /** Latest non-empty preamble text OR reasoning in the run — the header's
   *  second line (active only), mirroring the todo current-update
   *  text. A reasoning part contributes its latest paragraph. */
  currentUpdateText: string | undefined;
  /** `currentUpdateText` came from a reasoning part (the line wears the
   *  reasoning glyph so a thought never reads as something the model said). */
  currentUpdateIsReasoning: boolean;
  /** message.id — keys the cross-card narration memory. */
  messageId: string;
  /** Whether the parent assistant message is still streaming. */
  isMessageLive: boolean;
  /** Whether a tool-call or non-blank text part exists AFTER this card's
   *  range. False means this card is the message's LAST piece of work — the
   *  turn's current work surface even in the gap between one tool settling
   *  and the next streaming in. */
  hasWorkAfterRange: boolean;
  /**
   * Stable persist key for the open/closed state of the whole card.
   * First tool call's toolCallId — survives the live → persisted message
   * id swap.
   */
  persistKey: string | undefined;
  /** Tracks store mutations so a part that flips status re-renders any
   *  per-row child that didn't otherwise change. The string is built from
   *  primitive fields only (type + status type + cancel reason) so its
   *  reference is irrelevant — only its value matters for equality. */
  fingerprint: string;
};

function getConcurrentBatchSize(part: AggregateMessagePart): number {
  const artifact = part.artifact;
  if (!artifact || typeof artifact !== "object") return 0;
  const metadata = (artifact as Record<string, unknown>)[
    TOOL_BATCH_METADATA_KEY
  ];
  if (!metadata || typeof metadata !== "object") return 0;
  const record = metadata as Record<string, unknown>;
  return record.mode === "concurrent" &&
    typeof record.batchSize === "number" &&
    record.batchSize > 1
    ? record.batchSize
    : 0;
}

// Last non-empty narration per assistant message, so a later card of the same message
// keeps the header's second line instead of the "Running <tool>" fallback. Bounded via
// `rememberNarration`; `isReasoning` keeps a recalled thought's glyph.
const lastNarrationByMessageId = new Map<
  string,
  { text: string; isReasoning: boolean }
>();

/** Test-only: clears the cross-card narration memory between cases. */
export function __resetToolPlanStreamNarrationForTests(): void {
  lastNarrationByMessageId.clear();
}

export type ToolPlanStreamProps = {
  startIndex: number;
  endIndex: number;
  /** Transcript lines this run covers; see PlanCard's props. */
  "data-line-from"?: string;
  "data-line-to"?: string;
  /**
   * The transcript line behind each part, by part index — the same array
   * the body uses. This component renders its rows itself instead of
   * taking them as children, so the binding has to reach it directly or
   * the lines inside a multi-tool run are lost.
   */
  partLines?: readonly number[];
  /** Part a search asked for; this run opens itself when it holds it. */
  revealPart?: number;
  forceOpen?: boolean;
  /** Number of tool-call parts in [startIndex..endIndex]. */
  callTotal: number;
  /**
   * Part index of the text that introduces this run (outside the run's
   * range). Short narration becomes the run's line, with the chevron after
   * it; longer narration stays prose above the summary line.
   */
  narrationIndex?: number;
};

/** A run's calls when no `ToolGroup` hook asks for them. */
const NO_GROUP_CALLS: readonly ModToolUsePart[] = [];

/** The line behind part `index`, or null. */
function lineOfPart(
  partLines: readonly number[] | undefined,
  index: number,
): number | null {
  const line = partLines?.[index];
  return typeof line === "number" && Number.isFinite(line) ? line : null;
}

const ToolPlanStreamImpl: FC<ToolPlanStreamProps> = ({
  startIndex,
  endIndex,
  callTotal,
  "data-line-from": lineFrom,
  "data-line-to": lineTo,
  partLines,
  revealPart,
  forceOpen = false,
  narrationIndex,
}) => {
  const t = useT();
  const locale = useLocale();
  const snapshot = useAssistantState(
    useShallow(({ message }): ToolPlanStreamSnapshot => {
      let runningToolName: string | undefined;
      let runningToolLabel: string | undefined;
      let lastToolPart: AggregateMessagePart | undefined;
      let activeCount = 0;
      let concurrentBatchSize = 0;
      let cancelled = 0;
      let errored = 0;
      const work = emptyToolGroupWorkTally();
      let runningTarget: string | undefined;
      let lastTarget: string | undefined;
      let currentUpdateText: string | undefined;
      let currentUpdateIsReasoning = false;
      let firstToolCallId: string | undefined;
      let fingerprint = "";

      for (let i = startIndex; i <= endIndex; i++) {
        const part = message.parts[i] as AggregateMessagePart | undefined;
        if (!part) continue;
        // Concatenate per-part primitives only — no object refs. Cheap O(N)
        // with N tool calls; runs once per render of the parent shell.
        fingerprint +=
          (part.type === "tool-call"
            ? "t"
            : part.type === "text"
              ? "x"
              : part.type === "reasoning"
                ? "r"
                : "?") +
          (part.status?.type?.[0] ?? "_") +
          (part.status?.type === "incomplete"
            ? (part.status.reason?.[0] ?? "_")
            : "_") +
          (part.isError ? "e" : "_") +
          "|";
        // Text in the range drives the header's second line. Grouping puts
        // only blank text in a run (text ends a run), so from the message body
        // this branch sees nothing to show.
        if (part.type === "text") {
          const t = typeof part.text === "string" ? part.text.trim() : "";
          if (t) {
            currentUpdateText = t;
            currentUpdateIsReasoning = false;
          }
          continue;
        }
        // Reasoning is a row of this run too (groupSliceByPartType absorbs it),
        // and the header follows it: thinking → the line shows the thought;
        // the next thought replaces it, and so does later narration text.
        if (part.type === "reasoning") {
          const t = reasoningNarration(part.text);
          if (t) {
            currentUpdateText = t;
            currentUpdateIsReasoning = true;
          }
          continue;
        }
        if (part.type !== "tool-call") continue;
        if (typeof part.toolCallId !== "string") continue;
        concurrentBatchSize = Math.max(
          concurrentBatchSize,
          getConcurrentBatchSize(part),
        );
        if (firstToolCallId === undefined) firstToolCallId = part.toolCallId;
        lastToolPart = part;
        const kindCount = work[classifyToolGroupWork(part.toolName)];
        kindCount.total++;
        const target = getTodoSectionToolTarget(part.toolName, part.args);
        if (target) lastTarget = target;
        if (part.status?.type === "running") {
          runningToolName = part.toolName;
          runningToolLabel = formatToolLabel(part.toolName ?? "", part.args);
          if (target) runningTarget = target;
          activeCount++;
        } else if (
          part.status?.type === "complete" ||
          part.status?.type === "incomplete"
        ) {
          const reason =
            part.status.type === "incomplete" ? part.status.reason : undefined;
          if (isFailedToolCall(part.status.type, reason, part.isError)) {
            errored++;
            kindCount.failed++;
          } else if (part.status.type === "incomplete") {
            cancelled++;
          }
        }
      }

      // A run followed by a tool call or by text is past: the text starts the
      // next run or ends the turn. Reasoning and blank text do not end it.
      let hasWorkAfterRange = false;
      for (let i = endIndex + 1; i < message.parts.length; i++) {
        const part = message.parts[i] as AggregateMessagePart | undefined;
        if (
          part?.type === "tool-call" ||
          (part?.type === "text" &&
            typeof part.text === "string" &&
            part.text.trim() !== "")
        ) {
          hasWorkAfterRange = true;
          break;
        }
      }

      // Read only by an active card, which with nothing running is a live
      // message with no work after this range.
      const isMessageLive = message.status?.type === "running";
      const latestToolLabel =
        runningToolLabel === undefined &&
        lastToolPart &&
        isMessageLive &&
        !hasWorkAfterRange
          ? formatToolLabel(lastToolPart.toolName ?? "", lastToolPart.args)
          : undefined;

      return {
        runningToolName,
        runningToolLabel,
        latestToolLabel,
        activeCount,
        concurrentBatchSize,
        callTotal,
        cancelledCount: cancelled,
        errorCount: errored,
        commandCount: work.command.total,
        commandFailed: work.command.failed,
        readCount: work.read.total,
        readFailed: work.read.failed,
        editedCount: work.edited.total,
        editedFailed: work.edited.failed,
        deletedCount: work.deleted.total,
        deletedFailed: work.deleted.failed,
        otherCount: work.other.total,
        otherFailed: work.other.failed,
        currentOrLastTarget: runningTarget ?? lastTarget,
        currentUpdateText,
        currentUpdateIsReasoning,
        messageId: message.id,
        isMessageLive,
        hasWorkAfterRange,
        persistKey: firstToolCallId,
        fingerprint,
      };
    }),
  );

  // The run as a `ToolGroup` site (F-25): its calls are selected only
  // while some hook selects the site — the part objects themselves, so the
  // shallow compare keeps them while no call changes.
  const { hooked } = useModUi();
  const groupHooked =
    snapshot.persistKey !== undefined &&
    isSiteHooked(hooked, "ToolGroup", snapshot.persistKey);
  const groupCalls = useAssistantState(
    useShallow(({ message }): readonly ModToolUsePart[] => {
      if (!groupHooked) return NO_GROUP_CALLS;
      const calls: ModToolUsePart[] = [];
      for (let i = startIndex; i <= endIndex; i++) {
        const part = message.parts[i] as AggregateMessagePart | undefined;
        if (
          part?.type === "tool-call" &&
          typeof part.toolCallId === "string" &&
          typeof part.toolName === "string"
        ) {
          calls.push(part as ModToolUsePart);
        }
      }
      return calls;
    }),
  );
  const [open, setOpen] = usePlanCardOpen({
    persistKey: snapshot.persistKey,
    forceOpen,
  });

  const isRunning = snapshot.activeCount > 0;
  // "Active" = this card is the turn's CURRENT work surface: a tool is
  // running, OR the parent message is still streaming and no tool-call or
  // non-blank text exists after this range. The second disjunct covers the
  // gap between one tool settling and the next streaming in, so the card
  // does not flip Working→Done→Working at every tool boundary. Past cards of
  // the same live message (work after their range) stay settled.
  const isActive =
    isRunning || (snapshot.isMessageLive && !snapshot.hasWorkAfterRange);
  const isConcurrentBatch = snapshot.concurrentBatchSize > 1;
  const isConcurrentRunning = isRunning && isConcurrentBatch;
  const showConcurrentBadge = isConcurrentBatch;
  const allCancelled =
    snapshot.cancelledCount > 0 &&
    snapshot.cancelledCount === snapshot.callTotal;
  const hasError = snapshot.errorCount > 0;

  // Remember the freshest narration for this message. Render-phase write on
  // purpose: an idempotent set of a string derived from store state (safe
  // under StrictMode double-render), and sibling cards of the same message
  // render in part order, so the map always holds the message's LATEST text.
  if (snapshot.currentUpdateText) {
    rememberNarration(lastNarrationByMessageId, snapshot.messageId, {
      text: snapshot.currentUpdateText,
      isReasoning: snapshot.currentUpdateIsReasoning,
    });
  }

  // Header: one text line. The state word is spoken but not drawn, except
  // "Cancelled", which leads the line. A settled card reads as one sentence
  // naming the work done per kind, failures in parentheses; a running card
  // leads with its current target under a sheen and the sentence follows.
  const verb = isActive
    ? t("plan.verbWorking")
    : allCancelled
      ? t("plan.verbCancelled")
      : t("plan.verbDone");
  const headerState: ToolRunState = isActive
    ? "running"
    : allCancelled
      ? "cancelled"
      : hasError
        ? "failed"
        : "settled";

  const workSentence = describeToolGroupWork(
    {
      command: { total: snapshot.commandCount, failed: snapshot.commandFailed },
      read: { total: snapshot.readCount, failed: snapshot.readFailed },
      edited: { total: snapshot.editedCount, failed: snapshot.editedFailed },
      deleted: { total: snapshot.deletedCount, failed: snapshot.deletedFailed },
      other: { total: snapshot.otherCount, failed: snapshot.otherFailed },
    },
    t,
    locale,
  );
  const toolCountText =
    snapshot.callTotal > 0
      ? snapshot.callTotal === 1
        ? t("plan.countToolsOne", { count: snapshot.callTotal })
        : t("plan.countTools", { count: snapshot.callTotal })
      : undefined;

  // Second line: the latest thought in this card's range, else — for a card
  // with no narration of its own — the message-wide memory, else the
  // running tool's label, else between calls the latest call's plain label.
  // Shown while the card is active. An unnarrated card keeps its line
  // between calls through the memory; a narrated card's line is its own
  // thought or tool line, since its narration already stands above it.
  // A thought keeps its glyph wherever it comes from — a recalled one too.
  const narrationSource: { text: string; isReasoning: boolean } | undefined =
    !isActive
      ? undefined
      : snapshot.currentUpdateText
        ? {
            text: snapshot.currentUpdateText,
            isReasoning: snapshot.currentUpdateIsReasoning,
          }
        : ((narrationIndex === undefined
            ? lastNarrationByMessageId.get(snapshot.messageId)
            : undefined) ??
          (snapshot.runningToolLabel
            ? {
                text: t("plan.runningTarget", {
                  target: snapshot.runningToolLabel,
                }),
                isReasoning: false,
              }
            : snapshot.latestToolLabel
              ? { text: snapshot.latestToolLabel, isReasoning: false }
              : undefined));
  const narration = narrationSource?.text;
  const narrationIsReasoning = narrationSource?.isReasoning === true;
  const narrationLead =
    narrationIndex === undefined ? undefined : (
      <NarrationPart
        index={narrationIndex}
        line={lineOfPart(partLines, narrationIndex)}
        isRevealTarget={revealPart === narrationIndex}
        running={isActive}
      />
    );

  const target = snapshot.currentOrLastTarget;
  const leadsWithTarget = headerState === "running" && Boolean(target);
  const leadText =
    headerState === "cancelled"
      ? verb
      : leadsWithTarget
        ? target
        : workSentence || verb;
  const trailingText =
    headerState === "cancelled"
      ? toolCountText
      : leadsWithTarget
        ? workSentence
        : undefined;

  const header = (
    <span
      data-slot="tool-plan-stream-trigger-label"
      data-state={headerState}
      className="aui-tool-plan-stream-trigger-label-wrapper relative flex min-w-0 text-left leading-6"
    >
      {leadText === verb ? null : <span className="sr-only">{verb}</span>}
      {/* The spoken word stays outside the sweep: a text-clipped background
          paints every descendant glyph, an sr-only one included. */}
      <span
        data-slot="tool-plan-stream-trigger-sweep"
        className={cn(
          "flex min-w-0 items-baseline gap-2 overflow-hidden",
          headerState === "running" && "nexus-sheen",
        )}
      >
        <span
          data-slot="tool-plan-stream-title"
          className={cn(
            "min-w-0 truncate font-normal",
            headerState !== "running" &&
              "text-muted-foreground group-hover/trigger:text-foreground",
          )}
        >
          {leadText}
        </span>
        {trailingText ? (
          <span
            data-slot="tool-plan-stream-summary"
            className="min-w-0 shrink-[999] truncate text-muted-foreground"
          >
            <span className="mr-2 text-muted-foreground">·</span>
            {trailingText}
          </span>
        ) : null}
      </span>
    </span>
  );

  const headerAdornment = showConcurrentBadge ? (
    <span
      data-slot="tool-plan-stream-concurrent-badge"
      data-state={isConcurrentRunning ? "running" : "seen"}
      className={cn(
        "shrink-0 rounded border px-1.5 py-0.5 text-[11px] font-medium leading-4",
        isConcurrentRunning
          ? "border-success/35 bg-success/10 text-success"
          : "border-muted-foreground/25 bg-muted text-muted-foreground",
      )}
    >
      {isConcurrentRunning
        ? t("toolDetail.concurrentRunning")
        : t("toolDetail.concurrentBatch")}
    </span>
  ) : undefined;

  // Render one child per absolute index in [startIndex..endIndex]. The
  // child decides whether it's a preamble text or a tool-call row by
  // selecting its own part. Each child uses a small per-row selector,
  // which only re-runs when ITS part changes — switching off the
  // top-level render loop that would otherwise fire for every store tick.
  const indexCount = endIndex - startIndex + 1;
  const childIndices: number[] = new Array(indexCount);
  for (let k = 0; k < indexCount; k++) childIndices[k] = startIndex + k;

  // A `ToolGroup` hook's `isExpanded` holds the card open or shut over the
  // person's toggle; the toggle still sets what the next ask raises.
  const drawCard = (rewrite?: { isExpanded: boolean }) => (
    <PlanCard
      slotPrefix="tool-plan-stream"
      data-line-from={lineFrom}
      data-line-to={lineTo}
      open={rewrite?.isExpanded ?? open}
      onOpenChange={setOpen}
      persistKey={snapshot.persistKey}
      // Collapsed by default, live or settled. PlanCard persists user toggles
      // across the remount.
      look="line"
      leadingIcon={
        headerState === "cancelled" ? (
          <Ban
            data-slot="tool-plan-stream-state-icon"
            data-state="cancelled"
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground"
          />
        ) : undefined
      }
      header={header}
      headerDescription={narration ? (
        <span
          data-slot="tool-plan-stream-current-update"
          className={cn(
            "aui-tool-plan-stream-current-update line-clamp-4 min-w-0 text-muted-foreground leading-5",
          )}
        >
          {narrationIsReasoning ? (
            <BrainIcon
              data-slot="tool-plan-stream-reasoning-icon"
              aria-hidden
              className="mr-1.5 inline size-3.5 -translate-y-px align-middle text-muted-foreground"
            />
          ) : null}
          {narration}
        </span>
      ) : undefined}
      headerAdornment={headerAdornment}
    >
      {childIndices.map((absoluteIndex, k) => (
        <ToolPlanStreamPart
          key={absoluteIndex}
          absoluteIndex={absoluteIndex}
          partLine={lineOfPart(partLines, absoluteIndex)}
          isRevealTarget={revealPart === absoluteIndex}
          isLast={k === indexCount - 1}
        />
      ))}
    </PlanCard>
  );

  return (
    <>
      {narrationLead ?? null}
      <ModToolGroupSite
        requestId={snapshot.persistKey}
        calls={groupCalls}
        isActive={isActive}
        isExpanded={open}
        drawEngine={drawCard}
      />
    </>
  );
};

export const ToolPlanStream = memo(ToolPlanStreamImpl);
ToolPlanStream.displayName = "ToolPlanStream";
