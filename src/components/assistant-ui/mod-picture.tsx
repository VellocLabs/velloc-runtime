/**
 * An `Image` node of a mod's tree (F-25): a still picture fitted, whole and
 * centred, in its box of cells. A source the page cannot draw, or one the
 * browser fails to decode, shows the node's `alt` instead.
 */
import * as React from "react";
import { drawablePicture } from "@/mods/modPicture";

function pixelsOf(base64: string, width: number, height: number): ImageData | null {
  try {
    const text = atob(base64);
    const bytes = new Uint8ClampedArray(text.length);
    for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i);
    return new ImageData(bytes, width, height);
  } catch {
    return null;
  }
}

function PixelCanvas({ base64, width, height, alt, onFail }: { base64: string; width: number; height: number; alt: string; onFail: () => void }) {
  const ref = React.useRef<HTMLCanvasElement | null>(null);
  const failRef = React.useRef(onFail);
  failRef.current = onFail;
  React.useLayoutEffect(() => {
    const context = ref.current?.getContext("2d");
    const pixels = context ? pixelsOf(base64, width, height) : null;
    if (context && pixels) context.putImageData(pixels, 0, 0);
    else failRef.current();
  }, [base64, width, height]);
  return <canvas ref={ref} width={width} height={height} role="img" aria-label={alt} className="size-full object-contain" />;
}

export function ModPicture({ props }: { props: Record<string, unknown> }) {
  const picture = React.useMemo(() => drawablePicture(props.source), [props.source]);
  const content = picture?.base64;
  // The bytes that failed to draw: other bytes get their own try.
  const [failed, setFailed] = React.useState<string | null>(null);
  const alt = String(props.alt ?? "");
  const box: React.CSSProperties = {
    width: `${Number(props.columns)}ch`,
    height: `calc(${Number(props.rows)} * 1.5em)`,
    maxWidth: "100%",
    flexShrink: 0,
    overflow: "hidden",
  };
  if (!picture || failed === content) {
    return (
      <div style={{ ...box, overflowWrap: "anywhere" }} title={alt === "" ? undefined : alt} data-mod-picture="alt">
        {alt}
      </div>
    );
  }
  return (
    <div style={box} data-mod-picture={picture.kind}>
      {picture.kind === "png" ? (
        <img
          src={`data:image/png;base64,${picture.base64}`}
          alt={alt}
          className="size-full object-contain"
          onError={() => setFailed(picture.base64)}
        />
      ) : (
        <PixelCanvas {...picture} alt={alt} onFail={() => setFailed(picture.base64)} />
      )}
    </div>
  );
}
