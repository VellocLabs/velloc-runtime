/**
 * A background agent's row in the Background tasks card, as a mod draws it
 * (F-25 `ui.render` for `AgentRow`). The runtime fills the row's props from
 * the session's agent list; the page asks with the agent's id. A hook's tree
 * stands for the row's words as one line (a Link drawn as its text, a Button
 * and anything else that takes input left out); `label` rewrites the words,
 * `body` stands for them, and `isHidden` (or a `body` of `""`) leaves the row
 * out. Opening and stopping the agent stay the card's.
 */
import * as React from "react";
import { useModRender } from "./mod-render";
import { textStyle } from "./mod-node-style";
import { isSiteHooked, useModUi, type ModUiAgentRowRewrite, type ModUiRenderResult } from "./mod-ui-context";

type TreeNode = string | { type: string; props?: Record<string, unknown>; children?: TreeNode[]; ref?: number };

type WordRun = { text: string; style: React.CSSProperties } | { engine: true };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The tree's words in order: strings with their Texts' styles, a Link's text,
 *  the row's own words where `next` answered; every other element left out. */
function wordRunsOf(node: TreeNode, inherited: Record<string, unknown>, into: WordRun[]): void {
  if (typeof node === "string") {
    into.push({ text: node.replace(/\r\n|[\r\n]/g, " "), style: textStyle(inherited) });
    return;
  }
  if (node.type === "engine") {
    into.push({ engine: true });
    return;
  }
  if (node.type === "Link") {
    const children = Array.isArray(node.children) ? node.children : [];
    if (children.length === 0) {
      const label = node.props?.label;
      into.push({ text: typeof label === "string" ? label : String(node.props?.href ?? ""), style: textStyle(inherited) });
      return;
    }
    for (const child of children) wordRunsOf(child, inherited, into);
    return;
  }
  if (node.type !== "Box" && node.type !== "Text") return;
  const props = node.type === "Text" ? { ...inherited, ...(node.props ?? {}) } : inherited;
  for (const child of Array.isArray(node.children) ? node.children : []) wordRunsOf(child, props, into);
}

/** The props the chain's last `next` passed, as the row reads them. */
export function agentRowRewriteOf(drawn: ModUiRenderResult | undefined): ModUiAgentRowRewrite | undefined {
  const rewrite: unknown = drawn?.rewrite;
  if (!isRecord(rewrite)) return undefined;
  const out: ModUiAgentRowRewrite = {};
  if (typeof rewrite.label === "string") out.label = rewrite.label;
  if (typeof rewrite.body === "string") out.body = rewrite.body;
  if (typeof rewrite.isHidden === "boolean") out.isHidden = rewrite.isHidden;
  return out;
}

/** How a mod draws one agent's row: `hidden`, or the words standing for the
 *  row's own (`words`, with their plain text as `title`); `{drawn:false}` for
 *  a settled answer that draws nothing; undefined where no hook draws it, or
 *  before the first answer. */
export type ModAgentRowDrawing =
  | { hidden: true }
  | { hidden: false; drawn: false }
  | { hidden: false; drawn: true; words: React.ReactNode; title: string }
  | undefined;

/**
 * Asks for `agentId`'s row while some hook may draw `AgentRow`. `ownWords`
 * are the words the card draws; `changeKey` names what the card knows of
 * the agent, so a change asks again.
 */
export function useModAgentRow(agentId: string, ownWords: string, changeKey: string): ModAgentRowDrawing {
  const { hooked } = useModUi();
  const isHooked = isSiteHooked(hooked, "AgentRow", agentId);
  const props = React.useMemo(() => ({ seen: changeKey }), [changeKey]);
  const drawn = useModRender("AgentRow", agentId, props, undefined);
  if (!isHooked || drawn === undefined) return undefined;
  const rewrite = agentRowRewriteOf(drawn);
  if (rewrite?.isHidden === true || rewrite?.body === "") return { hidden: true };
  const own = rewrite?.body !== undefined ? rewrite.body.replace(/\r\n|[\r\n]/g, " ") : (rewrite?.label ?? ownWords);
  if (drawn.kind !== "tree") {
    if (rewrite?.body === undefined && rewrite?.label === undefined) return { hidden: false, drawn: false };
    return { hidden: false, drawn: true, words: own, title: own };
  }
  const runs: WordRun[] = [];
  wordRunsOf(drawn.tree as TreeNode, {}, runs);
  const title = runs.map((run) => ("engine" in run ? own : run.text)).join("");
  if (title.trim() === "") return { hidden: false, drawn: false };
  return {
    hidden: false,
    drawn: true,
    title,
    words: (
      <span data-slot="mod-agent-row" data-mod-plugin={drawn.plugin ?? drawn.plugins?.[0] ?? ""} className="whitespace-nowrap">
        {runs.map((run, index) =>
          "engine" in run ? (
            <React.Fragment key={index}>{own}</React.Fragment>
          ) : (
            <span key={index} style={{ ...run.style, whiteSpace: "pre" }}>
              {run.text}
            </span>
          ),
        )}
      </span>
    ),
  };
}
