/**
 * A row a plugin named in its own `$.session.append` (F-25), drawn at the
 * address its name spells (`ui.render` with `{ plugin, component }`): the
 * plugin's tree, or the text's first line, dim, where no hook draws it and
 * until one has answered.
 */
import * as React from "react";
import { ModRenderTree, useCellViewport } from "./mod-render";
import { isPluginSiteHooked, staleKeyOf, useModUi, type ModUiRenderResult } from "./mod-ui-context";

/** The plugin and component a row name spells, when it spells them. */
export function namedRowParts(name: string): { plugin: string; component: string } | null {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  const component = name.slice(dot + 1);
  return /^[a-z][A-Za-z0-9]{0,63}$/.test(component) ? { plugin: name.slice(0, dot), component } : null;
}

/** The first line of a named row's text, control characters dropped. */
export function namedRowFirstLine(text: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
  return clean.split("\n", 1)[0] ?? "";
}

const subscribeToNothing = (): (() => void) => () => {};

export function ModNamedRowSite({ uuid, name, text, data }: { uuid: string; name: string; text: string; data?: unknown }) {
  const { hooked, renderRow, stale: viewStale, staleSource } = useModUi();
  const parts = namedRowParts(name);
  const requestId = `row:${uuid}`;
  const ref = React.useRef<HTMLDivElement | null>(null);
  const viewport = useCellViewport(ref);
  const subscribe = staleSource?.subscribe ?? subscribeToNothing;
  const readStale = staleSource?.read ?? (() => viewStale);
  const staleKey = staleKeyOf(parts?.component ?? "", requestId);
  const staleCount = React.useSyncExternalStore(subscribe, () => readStale().sites[staleKey] ?? 0);
  const staleAll = React.useSyncExternalStore(subscribe, () => readStale().all);
  const isHooked = parts !== null && isPluginSiteHooked(hooked, parts.plugin, parts.component);
  const dataDigest = data === undefined ? undefined : JSON.stringify(data);
  const [drawn, setDrawn] = React.useState<ModUiRenderResult | undefined>(undefined);
  const askRef = React.useRef(0);
  React.useEffect(() => {
    if (!isHooked || !renderRow) {
      setDrawn(undefined);
      return;
    }
    const ask = ++askRef.current;
    void renderRow({
      uuid,
      name,
      text,
      ...(dataDigest !== undefined ? { data: JSON.parse(dataDigest) as unknown } : {}),
      viewport,
    }).then(
      (result) => {
        if (askRef.current === ask) setDrawn(result);
      },
      () => {
        if (askRef.current === ask) setDrawn({ kind: "engine" });
      },
    );
    // `viewport.rows`: a change of height alone draws nothing again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHooked, renderRow, uuid, name, text, dataDigest, viewport.columns, staleCount, staleAll]);
  return (
    <div
      ref={ref}
      data-slot="mod-named-row"
      data-mod-request-id={requestId}
      data-mod-drawn={drawn?.kind ?? (isHooked ? "pending" : "engine")}
      className="min-w-0 max-w-full"
    >
      {drawn?.kind === "tree" && parts ? (
        <ModRenderTree tree={drawn.tree} site={{ component: parts.component, requestId, plugin: drawn.plugin }} />
      ) : (
        <div className="truncate text-muted-foreground">{namedRowFirstLine(text)}</div>
      )}
    </div>
  );
}
