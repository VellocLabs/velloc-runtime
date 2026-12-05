/**
 * A `Shader` in a theme's backdrop (F-25): its Svg, always drawn, and over
 * it a canvas that plays the checked form the runtime sent with the tree.
 * The Svg shows alone for a person who asks for less motion, where the file
 * was refused, where WebGL2 is missing, and once the shader fails, loses its
 * context, runs too slowly or flashes. `data-mod-shader` says which.
 */
import * as React from "react";
import { isShaderProgramForm, type ShaderProgramForm } from "@/mods/shader/shaderForm";
import { backdropClickPlace, overBareBackdrop } from "./mod-backdrop-pointer";
import { ShaderPlayer, type ShaderStop } from "./mod-shader-player";
import { ModSvgStillContext, stillSvgOf, svgImageUrl } from "./mod-svg-image";

/** What the backdrop knows that its Shader plays by: the form sent with
 *  the tree, and whether the person asks for less motion. */
export type ModShaderPlay = { program: unknown; isReducedMotion: boolean };
export const ModShaderPlayContext = React.createContext<ModShaderPlay | null>(null);

type ShaderNode = { props?: Record<string, unknown>; children?: unknown[] };

/** Why the Svg shows alone, or null while the shader plays. */
export type ShaderShown = "refused" | "reduced-motion" | ShaderStop | null;

const formKeys = new WeakMap<object, string>();
/** One key per form's content: a redraw that sends the same file keeps playing. */
function keyOf(form: ShaderProgramForm): string {
  let key = formKeys.get(form);
  if (key === undefined) {
    key = JSON.stringify(form);
    formKeys.set(form, key);
  }
  return key;
}

function valuesOf(props: Record<string, unknown> | undefined): Record<string, number> | undefined {
  const values = props?.values;
  return values && typeof values === "object" && !Array.isArray(values) ? (values as Record<string, number>) : undefined;
}

export function ModShader({ node, renderChild }: { node: ShaderNode; renderChild: (child: unknown) => React.ReactNode }) {
  const play = React.useContext(ModShaderPlayContext);
  const form = isShaderProgramForm(play?.program) ? play.program : undefined;
  const key = form ? keyOf(form) : "";
  const [stopped, setStopped] = React.useState<{ key: string; reason: ShaderStop } | null>(null);
  const svg = node.children?.[0];
  const shown: ShaderShown = !form ? "refused" : play?.isReducedMotion ? "reduced-motion" : stopped?.key === key ? stopped.reason : null;
  const source = svg && typeof svg === "object" ? String((svg as ShaderNode).props?.source ?? "") : "";
  return (
    <div
      data-testid="mod-shader"
      data-mod-shader={shown === null ? "playing" : "svg"}
      data-mod-shader-reason={shown ?? undefined}
      className="relative h-full w-full"
    >
      {svg ? renderChild(svg) : null}
      {form && shown === null ? (
        <ShaderCanvas key={key} form={form} values={valuesOf(node.props)} source={source} onStop={(reason) => setStopped({ key, reason })} />
      ) : null}
    </div>
  );
}

/** The scene drawn as the page shows it (`object-cover`) at `width` by `height`. */
function rasterize(image: HTMLImageElement, width: number, height: number): HTMLCanvasElement | null {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context || !(image.naturalWidth > 0) || !(image.naturalHeight > 0)) return null;
  const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
  const w = image.naturalWidth * scale;
  const h = image.naturalHeight * scale;
  context.drawImage(image, (width - w) / 2, (height - h) / 2, w, h);
  return canvas;
}

function ShaderCanvas({
  form,
  values,
  source,
  onStop,
}: {
  form: ShaderProgramForm;
  values: Record<string, number> | undefined;
  source: string;
  onStop: (reason: ShaderStop) => void;
}) {
  // The form this canvas plays for its whole life: the canvas is keyed by the
  // form's content, and a redraw sends an equal form as a new object.
  const [played] = React.useState(form);
  const isStill = React.useContext(ModSvgStillContext);
  const ref = React.useRef<HTMLCanvasElement | null>(null);
  const player = React.useRef<ShaderPlayer | null>(null);
  const stopRef = React.useRef(onStop);
  stopRef.current = onStop;
  const [size, setSize] = React.useState<{ width: number; height: number } | null>(null);

  React.useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const made = ShaderPlayer.create(canvas, played, { onStop: (reason) => stopRef.current(reason) });
    if (typeof made === "string") {
      stopRef.current(made);
      return;
    }
    player.current = made;
    return () => {
      made.dispose();
      player.current = null;
    };
  }, [played]);

  React.useEffect(() => {
    player.current?.setValues(values);
  }, [values]);

  React.useEffect(() => {
    player.current?.setStill(isStill);
  }, [isStill]);

  // The size, and the prompt box's place within it.
  React.useEffect(() => {
    const canvas = ref.current;
    const box = canvas?.parentElement;
    if (!canvas || !box) return;
    const backdrop = box.closest<HTMLElement>('[data-slot="mod-backdrop"]') ?? box;
    const measure = () => {
      const rect = backdrop.getBoundingClientRect();
      if (!(rect.width > 0) || !(rect.height > 0)) return;
      setSize((was) => (was && was.width === Math.round(rect.width) && was.height === Math.round(rect.height) ? was : { width: Math.round(rect.width), height: Math.round(rect.height) }));
      player.current?.setSize(rect.width, rect.height, window.devicePixelRatio || 1);
      const composer = backdrop.parentElement?.querySelector<HTMLElement>(".aui-composer-root");
      const c = composer?.getBoundingClientRect();
      if (c && c.width > 0) {
        player.current?.setComposer(
          (c.left - rect.left) / rect.width,
          1 - (c.bottom - rect.top) / rect.height,
          (c.right - rect.left) / rect.width,
          1 - (c.top - rect.top) / rect.height,
        );
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(backdrop);
    const composer = backdrop.parentElement?.querySelector<HTMLElement>(".aui-composer-root");
    if (composer) observer.observe(composer);
    return () => observer.disconnect();
  }, [played]);

  // The scene under the shader, drawn again at each size.
  React.useEffect(() => {
    if (!size || source === "") return;
    const image = new Image();
    let live = true;
    image.onload = () => {
      if (!live) return;
      const scale = Math.min(1, window.devicePixelRatio || 1);
      const drawn = rasterize(image, Math.max(1, Math.round(size.width * scale)), Math.max(1, Math.round(size.height * scale)));
      player.current?.setScene(drawn);
    };
    image.src = svgImageUrl(stillSvgOf(source));
    return () => {
      live = false;
    };
  }, [size, source]);

  // The pointers: read off what carries the backdrop, never taken from it.
  React.useEffect(() => {
    const canvas = ref.current;
    const backdrop = canvas?.closest<HTMLElement>('[data-slot="mod-backdrop"]');
    const carrier = backdrop?.parentElement;
    if (!backdrop || !carrier) return;
    const placeOf = (event: PointerEvent) => {
      const rect = backdrop.getBoundingClientRect();
      if (!(rect.width > 0) || !(rect.height > 0)) return null;
      return { x: (event.clientX - rect.left) / rect.width, y: 1 - (event.clientY - rect.top) / rect.height };
    };
    const seconds = () => performance.now() / 1000;
    const onMove = (event: PointerEvent) => {
      const place = placeOf(event);
      if (place) player.current?.pointers.move(`p${event.pointerId}`, place.x, place.y, !overBareBackdrop(event.target, carrier), seconds());
    };
    const onDown = (event: PointerEvent) => {
      const place = placeOf(event);
      if (!place) return;
      const bare = backdropClickPlace(event, backdrop, carrier) !== undefined;
      player.current?.pointers.press(`p${event.pointerId}`, place.x, place.y, !bare, seconds());
      player.current?.poke();
    };
    const onUp = (event: PointerEvent) => player.current?.pointers.lift(`p${event.pointerId}`, seconds());
    const onLeave = (event: PointerEvent) => player.current?.pointers.leave(`p${event.pointerId}`, seconds());
    carrier.addEventListener("pointermove", onMove, { passive: true });
    carrier.addEventListener("pointerdown", onDown, { passive: true });
    carrier.addEventListener("pointerup", onUp, { passive: true });
    carrier.addEventListener("pointercancel", onUp, { passive: true });
    carrier.addEventListener("pointerleave", onLeave, { passive: true });
    return () => {
      carrier.removeEventListener("pointermove", onMove);
      carrier.removeEventListener("pointerdown", onDown);
      carrier.removeEventListener("pointerup", onUp);
      carrier.removeEventListener("pointercancel", onUp);
      carrier.removeEventListener("pointerleave", onLeave);
    };
  }, [played]);

  return <canvas ref={ref} data-testid="mod-shader-canvas" aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" />;
}
