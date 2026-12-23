/**
 * The transcript rows Velloc raises `ui.render` for (F-25): `UserMessage`,
 * `AssistantMessage`, `CommandOutput`, `PromptHint`, `ToolUse`, `ToolResult`,
 * `ToolGroup` and a placed row, each drawn over the engine's own drawing.
 */
import * as React from "react";
import { cn } from "@/lib/utils";
import { ModPluginFrame } from "./mod-ui";
import { ModRenderTree, useCellViewport, useModRender } from "./mod-render";
import {
  isSiteHooked,
  ModToolUseRewriteContext,
  useModUi,
  type ModUiEngineRewrite,
  type ModUiPromptHintRewrite,
  type ModUiToolUseRewrite,
} from "./mod-ui-context";

/** `PromptHint`'s one instance (`mods/modRender.ts` `PROMPT_HINT_ID`), as
 *  the band's is `band`. */
export const MOD_PROMPT_HINT_ID = "hint";

/** The props of a `UserMessage` row, as the page knows them. */
export type ModUserMessageProps = {
  text: string;
  origin: { kind: "plugin"; name: string; asUser?: true } | { kind: "unclassified" };
  isExpanded: boolean;
};

/** The props of one text block of an assistant reply, as the page knows
 *  them: the part's text, and whether it is the row's first. */
export type ModAssistantMessageProps = {
  text: string;
  isFirstOfReply: boolean;
};

/** The props of a slash command's output row, as the page knows them
 *  `command` without the slash, `args` as typed. */
export type ModCommandOutputProps = {
  command: string;
  args: string;
  text: string;
  isErrored: boolean;
};

/** The props of the composer's hint line, as the page knows them: whether
 *  the prompt holds text, whether a turn runs, and the line as drawn (`""`
 *  where it draws nothing). */
export type ModPromptHintProps = {
  isDraft: boolean;
  isWorking: boolean;
  hint: string;
};

/** The props of a tool call's row, as the page knows them:
 *  `input` and `output` as the transcript stores them — a slimmed preview
 *  for a tool whose payload lives in the detail sidecar. */
export type ModToolUseProps = {
  tool_use_id: string;
  tool: string;
  input: unknown;
  isRunning: boolean;
  isErrored: boolean;
  isInterrupted: boolean;
  output?: unknown;
};

/** A tool-call part's fields, as the card and the plan row receive them. */
export type ModToolUsePart = {
  toolCallId: string;
  toolName: string;
  args: unknown;
  result?: unknown;
  status?: { type: string; reason?: string } | undefined;
  isError?: boolean | undefined;
};

/**
 * A tool-call part as `ToolUse` props: running while it runs or waits on a
 * person (a part with no status yet runs until it has a result), interrupted
 * when cancelled, errored when it failed or ended incomplete for another
 * reason. `output` is absent while it runs.
 */
export function modToolUseProps(part: ModToolUsePart): ModToolUseProps {
  const type = part.status?.type;
  const isRunning =
    type === "running" || type === "requires-action" || (type === undefined && part.result === undefined);
  const isInterrupted = type === "incomplete" && part.status?.reason === "cancelled";
  const isErrored = !isInterrupted && (part.isError === true || type === "incomplete");
  return {
    tool_use_id: part.toolCallId,
    tool: part.toolName,
    input: part.args ?? null,
    isRunning,
    isErrored,
    isInterrupted,
    ...(isRunning ? {} : { output: part.result ?? null }),
  };
}

/** A site whose engine drawing is a transcript row, asked for while some
 *  hook selects it: the row as the engine draws it until the answer comes,
 *  then the answer — the row with its props rewritten, or a hook's tree
 *  with each engine node drawn with its own rewrite. `as: "li"` seats it in
 *  a plan list, the engine's own `<li>` row inside a list of its own. */
function ModEngineSiteBody({
  component,
  requestId,
  props,
  drawEngine,
  slot,
  className,
  as = "div",
}: {
  component: "UserMessage" | "AssistantMessage" | "CommandOutput" | "ToolUse" | "ToolResult" | "ToolGroup" | "PromptHint";
  requestId: string;
  props:
    | ModUserMessageProps
    | ModAssistantMessageProps
    | ModCommandOutputProps
    | ModToolUseProps
    | ModToolResultProps
    | ModToolGroupProps
    | ModPromptHintProps;
  drawEngine: (rewrite?: ModUiEngineRewrite) => React.ReactNode;
  slot: string;
  className: string;
  as?: "div" | "li";
}) {
  const ref = React.useRef<HTMLElement | null>(null);
  const viewport = useCellViewport(ref);
  const drawn = useModRender(component, requestId, props, viewport);
  const engine = (rewrite?: ModUiEngineRewrite) =>
    as === "li" ? <ul className="m-0 list-none p-0">{drawEngine(rewrite)}</ul> : drawEngine(rewrite);
  let body: React.ReactNode;
  if (drawn?.kind === "tree") {
    const rewrites = drawn.rewrites ?? {};
    body = (
      <ModRenderTree
        tree={drawn.tree}
        site={{ component, requestId, plugin: drawn.plugin }}
        engine={(nodeRef) => engine(rewrites[String(nodeRef)])}
      />
    );
  } else {
    // Asked for and not yet answered, or answered `engine`: the row as the
    // engine draws it, its props rewritten when a hook rewrote them.
    body = engine(drawn?.kind === "engine" ? drawn.rewrite : undefined);
  }
  const Tag = as;
  return (
    <Tag
      ref={ref as React.Ref<HTMLDivElement & HTMLLIElement>}
      data-slot={slot}
      data-mod-drawn={drawn?.kind ?? "pending"}
      data-mod-request-id={requestId}
      className={cn(as === "li" && "list-none", className)}
    >
      {body}
    </Tag>
  );
}

/** A `text` rewrite alone: what the `UserMessage`, `AssistantMessage` and
 *  `CommandOutput` rows draw with. */
function textRewriteOf(rewrite: ModUiEngineRewrite | undefined): { text: string } | undefined {
  return rewrite && "text" in rewrite ? rewrite : undefined;
}

/** An `input` / `output` rewrite alone: what a `ToolUse` row draws with. */
function toolUseRewriteOf(rewrite: ModUiEngineRewrite | undefined): ModUiToolUseRewrite | undefined {
  return rewrite && ("input" in rewrite || "output" in rewrite) ? rewrite : undefined;
}

/**
 * A person's row in the transcript, drawn through `ui.render` when some
 * loaded hook selects `UserMessage` — "a rewrite of `text` draws in the row
 * alone: the stored message … stays as it was". Unhooked, it is the
 * engine's drawing and asks for nothing.
 */
export function ModUserMessageSite({
  requestId,
  props,
  drawEngine,
}: {
  requestId: string;
  props: ModUserMessageProps;
  drawEngine: (rewrite?: { text: string }) => React.ReactNode;
}) {
  const { hooked } = useModUi();
  if (!isSiteHooked(hooked, "UserMessage", requestId)) return <>{drawEngine()}</>;
  return (
    <ModEngineSiteBody
      component="UserMessage"
      requestId={requestId}
      props={props}
      drawEngine={(rewrite) => drawEngine(textRewriteOf(rewrite))}
      slot="mod-user-message"
      className="flex min-w-0 max-w-full flex-col items-end"
    />
  );
}

/**
 * One text block of an assistant reply, drawn through `ui.render` when some
 * loaded hook selects `AssistantMessage` — "a rewrite changes the drawing and
 * leaves the stored message alone". `requestId` is `<row id>:<part index>`.
 * Unhooked, it is the engine's drawing and asks for nothing.
 */
export function ModAssistantMessageSite({
  requestId,
  props,
  drawEngine,
}: {
  requestId: string;
  props: ModAssistantMessageProps;
  drawEngine: (rewrite?: { text: string }) => React.ReactNode;
}) {
  const { hooked } = useModUi();
  if (!isSiteHooked(hooked, "AssistantMessage", requestId)) return <>{drawEngine()}</>;
  return (
    <ModEngineSiteBody
      component="AssistantMessage"
      requestId={requestId}
      props={props}
      drawEngine={(rewrite) => drawEngine(textRewriteOf(rewrite))}
      slot="mod-assistant-message"
      className="min-w-0 max-w-full"
    />
  );
}

/**
 * A slash command's output row, drawn through `ui.render` when some loaded
 * hook selects `CommandOutput` — "a rewrite of `text` draws there and the
 * stored row keeps what the model reads; a hook's own tree draws in the
 * row's place, the transcript's width". Unhooked, it is the engine's
 * drawing and asks for nothing.
 */
export function ModCommandOutputSite({
  requestId,
  props,
  drawEngine,
}: {
  requestId: string;
  props: ModCommandOutputProps;
  drawEngine: (rewrite?: { text: string }) => React.ReactNode;
}) {
  const { hooked } = useModUi();
  if (!isSiteHooked(hooked, "CommandOutput", requestId)) return <>{drawEngine()}</>;
  return (
    <ModEngineSiteBody
      component="CommandOutput"
      requestId={requestId}
      props={props}
      drawEngine={(rewrite) => drawEngine(textRewriteOf(rewrite))}
      slot="mod-command-output"
      className="min-w-0 max-w-full space-y-2.5"
    />
  );
}

/** A `hint` / `tail` rewrite alone: what the composer's hint line draws
 *  with. */
function promptHintRewriteOf(rewrite: ModUiEngineRewrite | undefined): ModUiPromptHintRewrite | undefined {
  return rewrite && "hint" in rewrite ? rewrite : undefined;
}

/**
 * The composer's hint line (`PromptHint`) as a mod site, raised with the empty prompt
 * too (`hint: ""`). Never takes the keys: a Button in it answers a click, not a
 * `hotkey`. Unhooked, it is the engine's line and asks for nothing.
 */
export function ModPromptHintSite({
  props,
  drawEngine,
}: {
  props: ModPromptHintProps;
  drawEngine: (rewrite?: ModUiPromptHintRewrite) => React.ReactNode;
}) {
  const { hooked } = useModUi();
  if (!isSiteHooked(hooked, "PromptHint", MOD_PROMPT_HINT_ID)) return <>{drawEngine()}</>;
  return (
    <ModEngineSiteBody
      component="PromptHint"
      requestId={MOD_PROMPT_HINT_ID}
      props={props}
      drawEngine={(rewrite) => drawEngine(promptHintRewriteOf(rewrite))}
      slot="mod-prompt-hint"
      className="flex min-w-0 flex-1 items-center overflow-hidden whitespace-nowrap"
    />
  );
}

/**
 * A tool call's row as the `ToolUse` mod site: a rewritten `input` / `output` changes
 * the drawing only, never the stored call or what the model reads. Bodies read the
 * rewrite again from `ModToolUseRewriteContext`.
 */
export function ModToolUseSite({
  part,
  drawEngine,
  as = "div",
}: {
  part: ModToolUsePart;
  drawEngine: (rewrite?: ModUiToolUseRewrite) => React.ReactNode;
  as?: "div" | "li";
}) {
  const { hooked } = useModUi();
  if (!isSiteHooked(hooked, "ToolUse", part.toolCallId)) return <>{drawEngine()}</>;
  return (
    <ModEngineSiteBody
      component="ToolUse"
      requestId={part.toolCallId}
      props={modToolUseProps(part)}
      drawEngine={(rewrite) => {
        const toolRewrite = toolUseRewriteOf(rewrite);
        return (
          <ModToolUseRewriteContext.Provider value={toolRewrite}>
            {drawEngine(toolRewrite)}
          </ModToolUseRewriteContext.Provider>
        );
      }}
      slot="mod-tool-use"
      className="min-w-0 max-w-full"
      as={as}
    />
  );
}

/** The props of a lone card's result block, as the page knows them
 *  `output` the result the card draws — the loaded payload for a
 *  tool whose payload lives in the detail sidecar, after any `ToolUse`
 *  rewrite. */
export type ModToolResultProps = {
  tool_use_id: string;
  tool: string;
  output: unknown;
  isErrored: boolean;
};

/** Velloc's bound on a result it raises `ToolResult` for, as JSON: a longer
 *  one is drawn by the engine and not raised (F-25). The same
 *  bound as a rewrite's (`modRenderRewrites.TOOL_USE_REWRITE_MAX_CHARS`). */
export const MOD_TOOL_RESULT_MAX_CHARS = 100_000;

/** Whether a result is raised: one JSON carries within the bound. */
export function isRaisableToolResult(output: unknown): boolean {
  if (output === undefined) return false;
  try {
    const json = JSON.stringify(output);
    return json !== undefined && json.length <= MOD_TOOL_RESULT_MAX_CHARS;
  } catch {
    return false;
  }
}

/** An `output` rewrite alone: what a `ToolResult` block draws with. */
function toolResultRewriteOf(rewrite: ModUiEngineRewrite | undefined): { output: unknown } | undefined {
  return rewrite && "output" in rewrite ? { output: rewrite.output } : undefined;
}

function ModToolResultSiteBody({
  props,
  drawEngine,
}: {
  props: ModToolResultProps;
  drawEngine: (rewrite?: { output: unknown }) => React.ReactNode;
}) {
  const raisable = React.useMemo(() => isRaisableToolResult(props.output), [props.output]);
  if (!raisable) return <>{drawEngine()}</>;
  return (
    <ModEngineSiteBody
      component="ToolResult"
      requestId={props.tool_use_id}
      props={props}
      drawEngine={(rewrite) => drawEngine(toolResultRewriteOf(rewrite))}
      slot="mod-tool-result"
      className="min-w-0 max-w-full"
    />
  );
}

/**
 * The result block under a lone tool card, drawn through `ui.render` when
 * some loaded hook selects `ToolResult`: "the result block drawn under a
 * standalone tool row … the stored result is untouched". A plan row is a
 * group's row and raises none. Unhooked, or with no result yet, or one
 * longer than the bound, it is the engine's block and asks for nothing.
 */
export function ModToolResultSite({
  props,
  drawEngine,
}: {
  props: ModToolResultProps;
  drawEngine: (rewrite?: { output: unknown }) => React.ReactNode;
}) {
  const { hooked } = useModUi();
  if (!isSiteHooked(hooked, "ToolResult", props.tool_use_id)) return <>{drawEngine()}</>;
  return <ModToolResultSiteBody props={props} drawEngine={drawEngine} />;
}

/** The props of a run's plan card, as the page knows them: its
 *  tool calls as `ToolUse` props, in the order the model made them;
 *  `isActive` the card's; `isExpanded` whether its rows are shown. */
export type ModToolGroupProps = {
  calls: ModToolUseProps[];
  isActive: boolean;
  isExpanded: boolean;
};

/** An `isExpanded` rewrite alone: what a `ToolGroup` card draws with. */
function toolGroupRewriteOf(rewrite: ModUiEngineRewrite | undefined): { isExpanded: boolean } | undefined {
  return rewrite && "isExpanded" in rewrite ? { isExpanded: rewrite.isExpanded } : undefined;
}

function ModToolGroupSiteBody({
  requestId,
  calls,
  isActive,
  isExpanded,
  drawEngine,
}: {
  requestId: string;
  calls: readonly ModToolUsePart[];
  isActive: boolean;
  isExpanded: boolean;
  drawEngine: (rewrite?: { isExpanded: boolean }) => React.ReactNode;
}) {
  const props = React.useMemo<ModToolGroupProps>(
    () => ({ calls: calls.map(modToolUseProps), isActive, isExpanded }),
    [calls, isActive, isExpanded],
  );
  return (
    <ModEngineSiteBody
      component="ToolGroup"
      requestId={requestId}
      props={props}
      drawEngine={(rewrite) => drawEngine(toolGroupRewriteOf(rewrite))}
      slot="mod-tool-group"
      className="w-full min-w-0"
    />
  );
}

/**
 * A run of tool calls as the `ToolGroup` mod site; `requestId` is the run's first
 * call's id, and a run with no call yet is not raised. An `isExpanded` rewrite holds
 * the card open or shut over the person's own toggle.
 */
export function ModToolGroupSite({
  requestId,
  calls,
  isActive,
  isExpanded,
  drawEngine,
}: {
  requestId: string | undefined;
  calls: readonly ModToolUsePart[];
  isActive: boolean;
  isExpanded: boolean;
  drawEngine: (rewrite?: { isExpanded: boolean }) => React.ReactNode;
}) {
  const { hooked } = useModUi();
  if (requestId === undefined || calls.length === 0 || !isSiteHooked(hooked, "ToolGroup", requestId)) {
    return <>{drawEngine()}</>;
  }
  return (
    <ModToolGroupSiteBody
      requestId={requestId}
      calls={calls}
      isActive={isActive}
      isExpanded={isExpanded}
      drawEngine={drawEngine}
    />
  );
}

/** A row a plugin placed in the transcript (`$.ui.place`): empty until a
 *  hook draws it, then the tree in the plugin's frame. */
export function ModPlacedSite({ plugin, id, requestId }: { plugin: string; id: string; requestId: string }) {
  const ref = React.useRef<HTMLDivElement | null>(null);
  const viewport = useCellViewport(ref);
  const props = React.useMemo(() => ({ id, plugin }), [id, plugin]);
  const drawn = useModRender("Placed", requestId, props, viewport);
  const isDrawn = drawn?.kind === "tree";
  return (
    <div
      ref={ref}
      data-slot="mod-placed"
      data-testid={`mod-placed-${plugin}-${id}`}
      data-mod-request-id={requestId}
      data-mod-drawn={drawn?.kind ?? "pending"}
      className="mx-auto w-full max-w-(--thread-max-width)"
    >
      {isDrawn ? (
        <ModPluginFrame slot="mod-placed-body" plugins={[drawn.plugin ?? plugin]}>
          <ModRenderTree tree={drawn.tree} site={{ component: "Placed", requestId, plugin: drawn.plugin ?? plugin }} />
        </ModPluginFrame>
      ) : null}
    </div>
  );
}
