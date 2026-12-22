/**
 * The `ui.render` sites in the desktop's own controls (F-25): a command's label in
 * the slash picker (`CommandRow`), the example line in a new session's empty prompt
 * box (`Placeholder`) and the rows plugins add to the transcript's context menu
 * (`ContextMenu`). Each draws the surface's own until a hook answers, and whenever
 * the answer is the engine's.
 */
import { PuzzleIcon } from "lucide-react";
import * as React from "react";
import { useT } from "@/browser/webview/i18n";
import { useModRender } from "./mod-render";
import { colorOf, textStyle } from "./mod-node-style";
import { isSiteHooked, useModUi, type ModUiRenderResult } from "./mod-ui-context";

/** The context menu's one instance (`mods/modSurfaceSites.ts`). */
export const MOD_CONTEXT_MENU_ID = "menu";
const COMMAND_ROW_PREFIX = "site:command-row:";
const PLACEHOLDER_ID = "placeholder";
/** The most rows the context menu shows of the plugins' answers. */
export const MOD_CONTEXT_MENU_MAX_ROWS = 10;

type TreeNode = string | { type: string; props?: Record<string, unknown>; press?: { plugin: string; handle: number }; children?: TreeNode[]; ref?: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function childrenOf(node: TreeNode): TreeNode[] {
  return typeof node === "string" ? [] : Array.isArray(node.children) ? node.children : [];
}

// ── Placeholder ──

/**
 * The example line of a new session's empty prompt box: `builtIn` while no hook
 * names `Placeholder`; once one does, undefined (a bare box) until the first
 * answer, then the line a hook passed on (empty: a bare box) or `builtIn`.
 * Asked once for the session and kept.
 */
export function useModPlaceholder(sessionId: string, builtIn: string): string | undefined {
  const { hooked, render } = useModUi();
  const props = React.useMemo(() => ({ text: null, sessionId, file: null }), [sessionId]);
  const drawn = useModRender("Placeholder", PLACEHOLDER_ID, props, undefined);
  if (!render || !isSiteHooked(hooked, "Placeholder", PLACEHOLDER_ID)) return builtIn;
  if (drawn === undefined) return undefined;
  if (drawn.kind === "engine" && drawn.rewrite && "text" in drawn.rewrite) return drawn.rewrite.text;
  return builtIn;
}

// ── CommandRow ──

/** `CommandInfo` as the picker knows a command. */
export type ModCommandRowProps = {
  name: string;
  description: string;
  source: "builtin" | "plugin" | "user" | "mcp";
};

/** Whether a color has an alpha channel. */
function hasAlpha(color: string): boolean {
  return /^#([0-9a-fA-F]{4}|[0-9a-fA-F]{8})$/.test(color) || /^(rgba|hsla)\(/.test(color);
}

type LabelRun = { text: string; style: React.CSSProperties; isMarked: boolean } | { engine: true };

/** The label's runs in order: each Text's own strings with its styles, the
 *  engine's node where `next` answered it. Text with an alpha color, or a color
 *  that is its own background, is left out. */
function labelRunsOf(node: TreeNode, inherited: Record<string, unknown>, into: LabelRun[]): void {
  if (typeof node === "string") {
    const color = typeof inherited.color === "string" ? inherited.color : undefined;
    const background = typeof inherited.backgroundColor === "string" ? inherited.backgroundColor : undefined;
    if (color !== undefined && (hasAlpha(color) || color === background)) return;
    const style = textStyle(inherited);
    if (inherited.inverse === true) {
      style.color = colorOf(background) ?? "var(--background)";
      style.backgroundColor = colorOf(color) ?? "var(--foreground)";
    }
    into.push({ text: node, style, isMarked: background !== undefined || inherited.inverse === true });
    return;
  }
  if (node.type === "engine") {
    into.push({ engine: true });
    return;
  }
  const props = node.type === "Text" ? { ...inherited, ...(node.props ?? {}) } : inherited;
  for (const child of childrenOf(node)) labelRunsOf(child, props, into);
}

/**
 * A command's label in the slash picker: `drawEngine()` until a hook names the
 * row, and whenever the answer is the engine's. A hook's label is one line,
 * marked as the plugin's, and followed by the command's name unless it spells the
 * name in plain ink. Taking the row runs the same command.
 */
export function ModCommandRowLabel({
  command,
  drawEngine,
}: {
  command: ModCommandRowProps;
  drawEngine: () => React.ReactNode;
}) {
  const t = useT();
  const { hooked } = useModUi();
  const requestId = `${COMMAND_ROW_PREFIX}${command.name}`;
  const props = React.useMemo(
    () => ({ name: command.name, description: command.description, source: command.source }),
    [command.name, command.description, command.source],
  );
  const drawn = useModRender("CommandRow", requestId, props, undefined);
  if (!isSiteHooked(hooked, "CommandRow", requestId) || drawn?.kind !== "tree") return <>{drawEngine()}</>;
  const runs: LabelRun[] = [];
  labelRunsOf(drawn.tree as TreeNode, {}, runs);
  const text = runs.map((run) => ("engine" in run ? command.name : run.text)).join("");
  if (text.trim() === "") return <>{drawEngine()}</>;
  const isMarked = runs.some((run) => !("engine" in run) && run.isMarked);
  const spellsName = !isMarked && text.replace(/^\//, "") === command.name;
  const plugin = drawn.plugin ?? drawn.plugins?.[0] ?? "";
  return (
    <span data-slot="mod-command-row" data-mod-plugin={plugin} className="inline-flex min-w-0 items-center gap-1.5">
      <PuzzleIcon
        aria-label={t("mods.commandRow.byPlugin", { plugin })}
        className="size-3 shrink-0 text-muted-foreground"
      />
      <span data-slot="mod-command-row-label" className="truncate whitespace-nowrap">
        {runs.map((run, index) =>
          "engine" in run ? (
            <React.Fragment key={index}>{drawEngine()}</React.Fragment>
          ) : (
            <span key={index} style={{ ...run.style, whiteSpace: "pre" }}>
              {run.text}
            </span>
          ),
        )}
      </span>
      {spellsName ? null : <span className="shrink-0 text-muted-foreground">{command.name}</span>}
    </span>
  );
}

// ── ContextMenu ──

/** What the pointer was on when the menu opened. */
export type ModContextMenuProps = {
  row?: { component: "UserMessage" | "AssistantMessage"; requestId: string };
  link?: { href: string; text?: string };
  selection?: { text: string; requestId?: string };
  code?: { text: string; isBlock: boolean };
};

/** What the pointer was on, read from the page as the menu opens on a
 *  transcript row: the row by its `ui.render` id (an assistant row's text block
 *  only where its site draws one), the link, the selection within the
 *  transcript and the code. */
export function modContextMenuPropsOf(
  target: EventTarget | null,
  row: Element,
  messageId: string,
  role: "user" | "assistant",
  selection: { kind: string; text?: string },
  code: { scope: string; body: string } | null,
): ModContextMenuProps {
  const props: ModContextMenuProps = {};
  const element = target instanceof Element ? target : null;
  if (role === "user") {
    props.row = { component: "UserMessage", requestId: messageId };
  } else {
    const block = element?.closest('[data-slot="mod-assistant-message"][data-mod-request-id]');
    const requestId = block && row.contains(block) ? block.getAttribute("data-mod-request-id") : null;
    if (requestId) props.row = { component: "AssistantMessage", requestId };
  }
  const anchor = element?.closest("a[href]");
  if (anchor instanceof HTMLAnchorElement && row.contains(anchor)) {
    const text = anchor.textContent ?? "";
    props.link = { href: anchor.href, ...(text ? { text } : {}) };
  }
  if (selection.kind === "inside" && selection.text) {
    const ranges = row.ownerDocument.getSelection();
    const within = ranges !== null && ranges.rangeCount > 0 && row.contains(ranges.getRangeAt(0).commonAncestorContainer);
    const rowId = props.row?.requestId;
    props.selection = { text: selection.text, ...(within && rowId !== undefined ? { requestId: rowId } : {}) };
  }
  if (code && code.scope !== "path") props.code = { text: code.body, isBlock: code.scope === "code-block" };
  return props;
}

/** One row a plugin added: a press reaching its Button's handler, or an
 *  `https:` link the computer opens. */
export type ModContextMenuRow =
  | { kind: "press"; key: string; label: string; detail?: string; plugin: string; handle: number }
  | { kind: "link"; key: string; label: string; href: string; plugin: string };

function textOf(node: TreeNode, skipDim: boolean): string {
  if (typeof node === "string") return node;
  if (skipDim && node.type === "Text" && node.props?.dimColor === true) return "";
  return childrenOf(node).map((child) => textOf(child, skipDim)).join("");
}

function dimTextOf(node: TreeNode): string | undefined {
  if (typeof node === "string") return undefined;
  if (node.type === "Text" && node.props?.dimColor === true) return textOf(node, false);
  for (const child of childrenOf(node)) {
    const found = dimTextOf(child);
    if (found !== undefined) return found;
  }
  return undefined;
}

function collectRows(node: TreeNode, plugin: string, into: ModContextMenuRow[]): void {
  if (typeof node === "string") return;
  if (node.type === "Button" && node.press) {
    const props = node.props ?? {};
    const label = typeof props.label === "string" ? props.label : textOf(node, true).trim();
    if (label === "") return;
    const detail = dimTextOf(node)?.trim();
    into.push({
      kind: "press",
      key: String(props.key ?? ""),
      label,
      ...(detail ? { detail } : {}),
      plugin: node.press.plugin,
      handle: node.press.handle,
    });
    return;
  }
  if (node.type === "Link") {
    const href = typeof node.props?.href === "string" ? node.props.href : "";
    if (!href.startsWith("https:")) return;
    const label = textOf(node, false).trim() || (typeof node.props?.label === "string" ? node.props.label : href);
    into.push({ kind: "link", key: `link:${into.length}:${href}`, label, href, plugin });
    return;
  }
  if (node.type === "Box" || node.type === "Text") {
    for (const child of childrenOf(node)) collectRows(child, plugin, into);
  }
}

/** The rows of a `ContextMenu` answer, each plugin's in its own order: its
 *  Buttons and `https:` Links; the rest of its tree is left out. */
export function contextMenuRowsOf(result: ModUiRenderResult | undefined): ModContextMenuRow[] {
  if (result?.kind !== "tree") return [];
  const sections = result.sections ?? [{ plugin: result.plugin ?? "", tree: result.tree }];
  const rows: ModContextMenuRow[] = [];
  for (const section of sections) {
    if (isRecord(section.tree)) collectRows(section.tree as TreeNode, section.plugin, rows);
  }
  // A row's key names it within its plugin: a later row repeating one is left out.
  const seen = new Set<string>();
  const unique = rows.filter((row) => {
    const id = `${row.plugin}:${row.key}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return unique.slice(0, MOD_CONTEXT_MENU_MAX_ROWS);
}

/** Asks the plugins for their rows of a menu just opened, and presses one.
 *  `ask` resolves to no rows when nothing hooks the site or the ask fails. */
export function useModContextMenu(): {
  ask: (props: ModContextMenuProps) => Promise<ModContextMenuRow[]>;
  press: (row: ModContextMenuRow & { kind: "press" }) => void;
} {
  const { hooked, render, uiInput } = useModUi();
  const ref = React.useRef({ hooked, render, uiInput });
  ref.current = { hooked, render, uiInput };
  return React.useMemo(
    () => ({
      ask: async (props) => {
        const { hooked, render } = ref.current;
        if (!render || !isSiteHooked(hooked, "ContextMenu", MOD_CONTEXT_MENU_ID)) return [];
        try {
          const drawn = await render({ component: "ContextMenu", requestId: MOD_CONTEXT_MENU_ID, props });
          return contextMenuRowsOf(drawn);
        } catch {
          return [];
        }
      },
      press: (row) => {
        void ref.current.uiInput?.({
          kind: "press",
          plugin: row.plugin,
          element: row.key,
          component: "ContextMenu",
          requestId: MOD_CONTEXT_MENU_ID,
          handle: row.handle,
        });
      },
    }),
    [],
  );
}
