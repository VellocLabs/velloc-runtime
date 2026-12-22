import { memo, useContext, useEffect, useState } from "react";
import {
  MessagePrimitive,
  useAssistantState,
  type ToolCallMessagePartStatus,
} from "@assistant-ui/react";
import { useShallow } from "zustand/react/shallow";
import { cn } from "@/lib/utils";
import { PlanRowLookContext } from "../tool-ui/plan/parts/ListItem";
import { PartLineProvider, useRevealSelf } from "./part-line-context";
import { isTeammateSpawnTool } from "@/utils/toolLabels";
import { classifyTeammateSpawn } from "./tool-fallback";
import { TeammateSpawnCard } from "./teammate-spawn-card";
import { ChildSessionCard, classifyChildSpawn } from "./child-session-card";
import { AssistantText } from "./assistant-text";
import { ModToolUseSite } from "./mod-transcript-sites";
import { modToolUseValue } from "./mod-ui-context";
import { ReasoningPlanRow } from "./reasoning-plan-row";
import { ToolCallPlanRow } from "./tool-call-plan-row";

/**
 * Minimal component map for the inline preamble texts that the model
 * sometimes emits between tool calls. We only need the text part here —
 * other part types within a tool-group range have already been filtered
 * out by `groupSliceByPartType` at the caller. Each is a mod's
 * `AssistantMessage` site (F-25).
 */
const PREAMBLE_COMPONENTS = {
  Text: AssistantText,
} as const;

/** A reasoning row's collapsed label: the thought's first line, clipped. */
function reasoningPreview(text: string | undefined): string {
  if (typeof text !== "string") return "";
  for (const line of text.split("\n")) {
    const trimmed = line.replace(/\*\*/g, "").trim();
    if (trimmed) return trimmed.length > 160 ? trimmed.slice(0, 160) : trimmed;
  }
  return "";
}

export type AggregateMessagePart = {
  type: string;
  text?: string;
  toolCallId?: string;
  toolName?: string;
  args?: unknown;
  result?: unknown;
  status?: ToolCallMessagePartStatus;
  isError?: boolean;
  artifact?: unknown;
};

export type PartRowKind =
  | { kind: "text" }
  | {
      kind: "reasoning";
      /** This thought is the live tail of a streaming message. */
      streaming: boolean;
      preview: string;
      /** Key of its open state in `toolPlanRowOpenState` — see
       *  `reasoningRowOpenKey`. */
      openKey: string;
    }
  | {
      kind: "tool-call";
      toolCallId: string;
      toolName: string;
      args: unknown;
      result: unknown;
      status: ToolCallMessagePartStatus | undefined;
      isError: boolean | undefined;
    }
  | { kind: "unknown" };

type ToolPlanStreamPartProps = {
  absoluteIndex: number;
  /** Transcript line behind this part, bound by the caller. */
  partLine: number | null;
  /** True when a search asked for this specific part. */
  isRevealTarget?: boolean;
  isLast: boolean;
};

/**
 * Per-row renderer. Selects ONLY its own message part — small, local
 * shallow comparison keeps re-renders narrow. Renders nothing if the
 * part is missing or of an unhandled type.
 */
export const ToolPlanStreamPart = memo(function ToolPlanStreamPart({
  absoluteIndex,
  partLine,
  isRevealTarget = false,
  isLast,
}: ToolPlanStreamPartProps) {
  // Inline shallow selector: project the part into a flat object. `args`,
  // `result`, and `status` are objects but the framework store keeps them
  // stable across unrelated re-renders, so shallow equality remains correct.
  const row = useAssistantState(
    useShallow(({ message }): PartRowKind => {
      const part = message.parts[absoluteIndex] as
        | AggregateMessagePart
        | undefined;
      if (!part) return { kind: "unknown" };
      if (part.type === "text") return { kind: "text" };
      if (part.type === "reasoning") {
        return {
          kind: "reasoning",
          streaming:
            message.status?.type === "running" &&
            absoluteIndex === message.parts.length - 1,
          preview: reasoningPreview(part.text),
          openKey: reasoningRowOpenKey(
            message.parts as readonly (AggregateMessagePart | undefined)[],
            absoluteIndex,
            message.id,
          ),
        };
      }
      if (
        part.type === "tool-call" &&
        typeof part.toolCallId === "string" &&
        typeof part.toolName === "string"
      ) {
        return {
          kind: "tool-call",
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          args: part.args,
          result: part.result,
          status: part.status,
          isError: part.isError,
        };
      }
      return { kind: "unknown" };
    }),
  );

  // "Is new" → animate in on the very first commit, then never again.
  // Cheaper than tracking id-sets in the parent and avoids any cross-row
  // coupling that could re-introduce the loop.
  const [isNew, setIsNew] = useState(true);
  useEffect(() => {
    if (!isNew) return;
    const timer = setTimeout(() => setIsNew(false), 500);
    return () => clearTimeout(timer);
  }, [isNew]);

  const preambleRef = useRevealSelf<HTMLLIElement>();
  const flat = useContext(PlanRowLookContext) === "flat";
  if (row.kind === "unknown") return null;

  if (row.kind === "text") {
    return (
      <li
        ref={preambleRef}
        data-slot="tool-plan-stream-preamble"
        data-line-ordinal={partLine === null ? undefined : String(partLine)}
        data-search-hit={isRevealTarget ? "true" : undefined}
        // On the rail the text sits in the label column (`pl-11`) with the
        // connector running past it, so line and label stay on one x.
        className={cn(
          "relative text-muted-foreground text-sm leading-5",
          flat ? "px-3 py-2" : "-mx-2 py-1 pl-11 pr-2",
          isNew &&
            "motion-safe:animate-in motion-safe:fade-in motion-safe:duration-300",
        )}
      >
        {flat ? null : (
          <div
            className="bg-border absolute top-0 left-5 w-px"
            style={{ height: "calc(100% + 0.25rem)" }}
            aria-hidden="true"
          />
        )}
        <PartLineProvider line={partLine} isRevealTarget={isRevealTarget}>
          <MessagePrimitive.PartByIndex
            index={absoluteIndex}
            components={PREAMBLE_COMPONENTS}
          />
        </PartLineProvider>
      </li>
    );
  }

  if (row.kind === "reasoning") {
    return (
      <PartLineProvider line={partLine} isRevealTarget={isRevealTarget}>
        <ReasoningPlanRow
          absoluteIndex={absoluteIndex}
          openKey={row.openKey}
          streaming={row.streaming}
          preview={row.preview}
          isLast={isLast}
          isNew={isNew}
        />
      </PartLineProvider>
    );
  }

  // A teammate spawn is a SECOND CONVERSATION, not a step in this one, so it
  // renders as its own card here too — identical to the single-call surface
  // (ToolFallbackRouted), which is the point: a spawn must not look like a
  // different thing depending on how many tools its message happened to hold.
  // Grouping already tries to keep it out of a collapsed container
  // (assistant-message-body); this is what it renders as if it lands in one
  // anyway — a run whose spawn sits between two other calls.
  if (row.kind === "tool-call" && isTeammateSpawnTool(row.toolName)) {
    const spawn = classifyTeammateSpawn(row.args, row.result);
    if (spawn) {
      return (
        <PartLineProvider line={partLine} isRevealTarget={isRevealTarget}>
          <li data-slot="plan-tool-row" className="list-none">
            <TeammateSpawnCard spawn={spawn} />
          </li>
        </PartLineProvider>
      );
    }
  }

  if (row.kind === "tool-call") {
    const childSpawn = classifyChildSpawn(row.toolName, row.args, row.result);
    if (childSpawn) {
      return (
        <PartLineProvider line={partLine} isRevealTarget={isRevealTarget}>
          <li data-slot="plan-tool-row" className="list-none">
            <ChildSessionCard spawn={childSpawn} />
          </li>
        </PartLineProvider>
      );
    }
  }

  // A mod hooking `ToolUse` (F-25) draws the row through `ui.render`;
  // a rewritten input / output reaches the label as the row's own args.
  return (
    <PartLineProvider line={partLine} isRevealTarget={isRevealTarget}>
      <ModToolUseSite
        part={row}
        as="li"
        drawEngine={(rewrite) => (
          <ToolCallPlanRow
            row={
              rewrite
                ? {
                    ...row,
                    args: modToolUseValue(rewrite, "input", row.args),
                    result: modToolUseValue(rewrite, "output", row.result),
                  }
                : row
            }
            isLast={isLast}
            isNew={isNew}
          />
        )}
      />
    </PartLineProvider>
  );
});

/**
 * A stable key for a reasoning row's open state. A thought has no id of its
 * own, and neither the message id (swapped live → persisted) nor the part
 * index (a regroup or a merged row shifts it) survives the card remount, so
 * the thought is keyed by the tool call it leads into — or, for a trailing
 * thought, the one it follows — and its distance from that call.
 */
function reasoningRowOpenKey(
  parts: readonly (AggregateMessagePart | undefined)[],
  index: number,
  messageId: string,
): string {
  for (let i = index + 1; i < parts.length; i++) {
    const part = parts[i];
    if (part?.type === "tool-call" && typeof part.toolCallId === "string") {
      return `reasoning:before:${part.toolCallId}:${i - index}`;
    }
  }
  for (let i = index - 1; i >= 0; i--) {
    const part = parts[i];
    if (part?.type === "tool-call" && typeof part.toolCallId === "string") {
      return `reasoning:after:${part.toolCallId}:${index - i}`;
    }
  }
  return `reasoning:${messageId}:${index}`;
}
