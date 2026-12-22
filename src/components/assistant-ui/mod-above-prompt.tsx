/**
 * The mod rows above the prompt (F-25): the `AbovePrompt` band and, with it,
 * the inline panes.
 */
import * as React from "react";
import { pressModHotkey } from "./mod-hotkey";
import { FOOTER_BAR_FRAME } from "./footer-bar-frame";
import { ICON_SLOT_PX, ModPluginFrame } from "./mod-ui";
import { ModRenderTree, useCellViewport, useModRender } from "./mod-render";
import { ModPanes } from "./mod-panes";
import { useCompactThreadChrome } from "./compactThreadChrome";
import { isSiteHooked, useModUi } from "./mod-ui-context";

/** "Cells across the band: the terminal's width." The band is as wide as
 *  the composer footer. Two or more plugins' parts draw as sections, one
 *  under the other with a rule between, each with its own plugin's icon at
 *  its right (F-25). */
function ModAbovePromptBody() {
  const { openPluginSettings } = useModUi();
  const ref = React.useRef<HTMLDivElement | null>(null);
  const cellsRef = React.useRef<HTMLDivElement | null>(null);
  const viewport = useCellViewport(ref, "window", cellsRef);
  const maxRows = 8;
  const props = React.useMemo(
    () => ({
      hasSurvey: false,
      isWorking: false,
      maxRows,
      bodyColumns: viewport.columns,
      scroll: { offset: 0, bodyRows: maxRows },
      view: {},
    }),
    [viewport.columns],
  );
  const drawn = useModRender("AbovePrompt", "band", props, viewport);
  const isDrawn = drawn?.kind === "tree";
  // Framed like the status bar above it, but only once a tree is drawn: an
  // empty frame would be a blank bar. The icons are those of every plugin whose
  // hook drew some of the tree (`plugins`), handles or not; an older runtime
  // names only the one whose handles are in it.
  const plugins = isDrawn ? (drawn.plugins ?? (drawn.plugin ? [drawn.plugin] : [])) : [];
  const sections = isDrawn && drawn.sections && drawn.sections.length > 1 ? drawn.sections : undefined;
  // Every section keeps the band's own 4 px edge on both sides, so a plugin
  // sits as far from a dashed rule as from the frame.
  // The cells are measured on a sizer as wide as a drawing's box: inside the
  // frame's padding and the icon strip, or a section's when split.
  const sizerStyle = sections
    ? { marginLeft: 12, marginRight: 12 + (openPluginSettings ? ICON_SLOT_PX : 0) }
    : undefined;
  return (
    <ModPluginFrame
      slot="mod-above-prompt"
      framed={isDrawn}
      hoverGroup={!sections}
      plugins={sections ? [] : plugins}
      frameClassName={sections ? FOOTER_BAR_FRAME : undefined}
      data-plugin-sections={sections ? String(sections.length) : undefined}
    >
      <div
        ref={ref}
        tabIndex={-1}
        onKeyDown={pressModHotkey}
        data-testid="mod-band"
        data-mod-component="AbovePrompt"
        data-mod-site="band"
        className="max-h-[30vh] overflow-auto outline-none"
      >
        <div ref={cellsRef} aria-hidden="true" className="h-0" style={sizerStyle} />
        {sections
          ? sections.map((section, index) => (
              <React.Fragment key={`${index}:${section.plugin}`}>
                {index > 0 ? <div role="separator" data-testid="mod-band-divider" className="mx-3 border-t border-dashed border-border/70" /> : null}
                <ModPluginFrame
                  slot="mod-band-section"
                  frameClassName="px-3 py-1"
                  plugins={[section.plugin]}
                  data-plugin={section.plugin}
                >
                  <ModRenderTree tree={section.tree} site={{ component: "AbovePrompt", requestId: "band", plugin: section.plugin }} />
                </ModPluginFrame>
              </React.Fragment>
            ))
          : isDrawn
            ? <ModRenderTree tree={drawn.tree} site={{ component: "AbovePrompt", requestId: "band", plugin: drawn.plugin }} />
            : null}
      </div>
    </ModPluginFrame>
  );
}

/** The mod rows seated right above the prompt: inline panes, then the band.
 *  A compact (phone) thread keeps the panes and leaves out the band. */
export function ModPromptRows() {
  const compact = useCompactThreadChrome();
  return (
    <>
      <ModPanes />
      {compact ? null : <ModAbovePrompt />}
    </>
  );
}

/** The band above the prompt, when some loaded hook draws it. */
export function ModAbovePrompt() {
  const { hooked } = useModUi();
  if (!isSiteHooked(hooked, "AbovePrompt", "band")) return null;
  return <ModAbovePromptBody />;
}
