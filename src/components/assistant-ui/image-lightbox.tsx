/**
 * The picture lightbox (F-22): a picture of the conversation shown at its own
 * size over the darkened window. Any part opens it with `openImageLightbox`;
 * one `ImageLightboxLayer` at the page root draws it, so it stays open when
 * the row that opened it re-renders or unmounts.
 */
import * as React from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { XIcon } from "lucide-react";

import { useT } from "@/browser/webview/i18n";
import { useUnsavedEditsGate } from "@/glic/unsavedEditsGate";
import { cn } from "@/lib/utils";

export type LightboxPicture = { src: string; alt: string };

let shown: LightboxPicture | null = null;
let opener: Element | null = null;
const listeners = new Set<() => void>();

function show(next: LightboxPicture | null): void {
  shown = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function openImageLightbox(picture: LightboxPicture): void {
  opener = document.activeElement;
  show(picture);
}

/** Opens the drawn picture of `img`; a picture that did not load opens nothing. */
function openDrawnImage(img: HTMLImageElement | null): void {
  const src = img?.currentSrc || img?.src;
  if (!img || !src || (img.complete && img.naturalWidth === 0)) return;
  openImageLightbox({ src, alt: img.alt });
}

/** A button around one `<img>`: pressing it opens that picture. */
export function LightboxTrigger({
  className,
  label,
  children,
  ...props
}: Omit<React.ComponentProps<"button">, "onClick" | "type" | "aria-label"> & {
  /** What is in the picture, when it has a name; the action's own label otherwise. */
  label?: string;
}) {
  const t = useT();
  return (
    <button
      type="button"
      aria-label={label || t("image.open")}
      className={cn("cursor-zoom-in outline-none focus-visible:focus-ring", className)}
      onClick={(event) => openDrawnImage(event.currentTarget.querySelector("img"))}
      {...props}
    >
      {children}
    </button>
  );
}

/** True inside a link, whose picture follows the link instead of opening. */
export const InsideLinkContext = React.createContext(false);

/**
 * A markdown picture. It is the control itself, with no wrapper, so it keeps
 * its place in the line. `lazy` and `async` keep off-screen pictures undecoded.
 */
export function MarkdownImage({
  loading,
  decoding,
  className,
  ...props
}: React.ComponentPropsWithoutRef<"img">) {
  const t = useT();
  const insideLink = React.useContext(InsideLinkContext);
  const shared = { loading: loading ?? "lazy", decoding: decoding ?? "async", ...props } as const;
  // eslint-disable-next-line jsx-a11y/alt-text -- alt comes from the markdown source via props
  if (insideLink || !props.src) return <img className={className} {...shared} />;
  return (
    // eslint-disable-next-line jsx-a11y/alt-text -- alt comes from the markdown source via props
    <img
      {...shared}
      role="button"
      tabIndex={0}
      aria-label={props.alt || t("image.open")}
      className={cn("cursor-zoom-in outline-none focus-visible:focus-ring", className)}
      onClick={(event) => openDrawnImage(event.currentTarget)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        openDrawnImage(event.currentTarget);
      }}
    />
  );
}

/** An open picture is page state a reload would lose, so it holds the updater's reload. */
function OpenHold() {
  useUnsavedEditsGate(true);
  return null;
}

/**
 * Draws the open picture. The close button sits below the window's top bar:
 * the host takes presses on the bar as window drags.
 */
export function ImageLightboxLayer() {
  const t = useT();
  const picture = React.useSyncExternalStore(subscribe, () => shown);
  // Kept while the closing fade runs.
  const lastRef = React.useRef<LightboxPicture | null>(null);
  if (picture) lastRef.current = picture;
  const drawn = picture ?? lastRef.current;
  const close = () => show(null);
  return (
    <DialogPrimitive.Root open={picture !== null} onOpenChange={(open) => { if (!open) close(); }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          data-testid="image-lightbox-overlay"
          className="fixed inset-0 z-50 bg-black/80 data-[state=closed]:animate-out data-[state=open]:animate-in data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0"
        />
        <DialogPrimitive.Content
          data-testid="image-lightbox"
          aria-describedby={undefined}
          className="fixed inset-0 z-50 grid place-items-center outline-none data-[state=closed]:animate-out data-[state=open]:animate-in data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0"
          onClick={(event) => {
            if (event.target === event.currentTarget) close();
          }}
          // Escape and presses act on the picture alone, never on a surface under it.
          onEscapeKeyDown={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
            opener = null;
          }}
        >
          <OpenHold />
          <DialogPrimitive.Title className="sr-only">
            {drawn?.alt || t("image.preview")}
          </DialogPrimitive.Title>
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 top-0 h-24 bg-linear-to-b from-black/80 from-70% to-transparent"
          />
          {drawn && (
            <img
              src={drawn.src}
              alt={drawn.alt}
              data-testid="image-lightbox-picture"
              className="block max-h-[calc(100dvh-12rem)] max-w-[calc(100vw-3rem)] rounded bg-background"
            />
          )}
          <DialogPrimitive.Close
            data-testid="image-lightbox-close"
            aria-label={t("image.close")}
            className="absolute top-14 right-3 flex size-7 items-center justify-center rounded-lg text-white/90 outline-none hover:bg-white/10 hover:text-white focus:focus-ring"
          >
            <XIcon className="size-5" strokeWidth={1.75} />
          </DialogPrimitive.Close>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
