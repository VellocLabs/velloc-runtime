import * as React from "react";
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui";
import { CopyIcon, ExternalLinkIcon, MoreHorizontalIcon } from "lucide-react";
import { useT } from "@/browser/webview/i18n";
import { writeClipboard } from "@/utils/clipboard";
import type { RuntimeConnection } from "@/browser/runtimeClient/RuntimeConnection";
import type { RemoteAccessState } from "@/browser/runtimeHub/remoteAccessDriver";
import { preferredShareLink, readCurrentPairing } from "@/browser/webview/remote/shareLink";

const loadQrCodeSvg = () => import("@/browser/webview/remote/QrCodeSvg");
const QrCodeSvg = React.lazy(async () => ({ default: (await loadQrCodeSvg()).QrCodeSvg }));

const ITEM_CLASS =
  "flex h-8 cursor-default select-none items-center gap-2 rounded-lg px-2 text-[13px] outline-none data-[highlighted]:bg-highlight data-[disabled]:opacity-50";

/** The share link while the menu is open; null while loading or when there is none. */
function useShareLink(open: boolean, access: RemoteAccessState, connection: Pick<RuntimeConnection, "request">) {
  const [url, setUrl] = React.useState<string | null>(null);
  const listening = access.state === "listening" && access.addresses.length > 0;
  React.useEffect(() => {
    if (!open || !listening) return;
    let live = true;
    void readCurrentPairing(connection).then((pairing) => {
      if (live) setUrl(pairing ? preferredShareLink(access, pairing.fragment) : null);
    });
    return () => {
      live = false;
      setUrl(null);
    };
  }, [open, listening, access, connection]);
  return url;
}

/** The default browser's name, asked once per menu open; null when unknown. */
function useDefaultBrowser(open: boolean, connection: Pick<RuntimeConnection, "request">) {
  const [name, setName] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!open) return;
    let live = true;
    void connection
      .request<{ name: string | null }>("remote.defaultBrowser", {})
      .then((r) => {
        if (live) setName(typeof r?.name === "string" && r.name ? r.name : null);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [open, connection]);
  return name;
}

/**
 * The Remote Control row's "…" menu (F-24): the share link as a QR code to
 * scan, opening it in the desktop's default browser (the runtime launches it,
 * so it never lands in Velloc's own windows), and copying it.
 * Security: the link carries the pairing secret; it is read only while the
 * menu is open and is only drawn as a QR code or copied.
 */
export function RemoteLinkMenu({
  access,
  connection,
}: {
  access: RemoteAccessState;
  connection: Pick<RuntimeConnection, "request">;
}) {
  const t = useT();
  const [open, setOpen] = React.useState(false);
  const [openFailed, setOpenFailed] = React.useState(false);
  const url = useShareLink(open, access, connection);
  const browser = useDefaultBrowser(open, connection);

  React.useEffect(() => {
    if (open) void loadQrCodeSvg();
    setOpenFailed(false);
  }, [open]);

  return (
    <DropdownMenuPrimitive.Root open={open} onOpenChange={setOpen} modal={false}>
      <DropdownMenuPrimitive.Trigger asChild>
        <button
          type="button"
          data-testid="session-env-remote-menu"
          aria-label={t("sessionRail.env.remoteMenu")}
          title={t("sessionRail.env.remoteMenu")}
          className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-highlight hover:text-foreground focus-visible:focus-ring data-[state=open]:bg-highlight"
        >
          <MoreHorizontalIcon aria-hidden strokeWidth={1.75} className="size-4" />
        </button>
      </DropdownMenuPrimitive.Trigger>
      <DropdownMenuPrimitive.Portal>
        <DropdownMenuPrimitive.Content
          align="end"
          sideOffset={4}
          data-testid="session-env-remote-menu-content"
          className="z-50 w-[15rem] rounded-xl border bg-popover p-1 text-popover-foreground shadow-md"
        >
          <div className="flex flex-col items-center gap-1 px-2 pb-1 pt-2">
            {url ? (
              <React.Suspense fallback={<div aria-hidden className="size-40" />}>
                <QrCodeSvg
                  text={url}
                  label={t("topbar.remoteConnect.qrLabel")}
                  testId="session-env-remote-qr"
                  className="size-40 rounded-sm"
                />
              </React.Suspense>
            ) : (
              <div aria-hidden className="size-40 rounded-sm bg-muted" />
            )}
            <p className="text-center text-[12px] text-muted-foreground">{t("topbar.remoteConnect.hint")}</p>
          </div>
          <DropdownMenuPrimitive.Separator className="my-1 h-px bg-border" />
          <DropdownMenuPrimitive.Item
            data-testid="session-env-remote-open"
            disabled={!url}
            onSelect={(event) => {
              // The menu stays open until the runtime says the browser started,
              // so a failure can be shown in place.
              event.preventDefault();
              setOpenFailed(false);
              void connection.request("remote.openShareLink", {}).then(
                (answer) => {
                  if ((answer as { opened?: unknown } | null)?.opened === true) setOpen(false);
                  else setOpenFailed(true);
                },
                () => setOpenFailed(true),
              );
            }}
            className={ITEM_CLASS}
          >
            <ExternalLinkIcon aria-hidden strokeWidth={1.75} className="size-4 text-muted-foreground" />
            {browser
              ? t("sessionRail.env.remoteOpenIn", { browser })
              : t("sessionRail.env.remoteOpenInBrowser")}
          </DropdownMenuPrimitive.Item>
          <DropdownMenuPrimitive.Item
            data-testid="session-env-remote-copy"
            disabled={!url}
            onSelect={() => {
              if (url) void writeClipboard(url).catch(() => {});
            }}
            className={ITEM_CLASS}
          >
            <CopyIcon aria-hidden strokeWidth={1.75} className="size-4 text-muted-foreground" />
            {t("topbar.remoteConnect.copyLink")}
          </DropdownMenuPrimitive.Item>
          {openFailed ? (
            <p role="status" data-testid="session-env-remote-open-failed" className="px-2 pb-1 pt-0.5 text-[12px] text-destructive">
              {t("sessionRail.env.remoteOpenFailed")}
            </p>
          ) : null}
        </DropdownMenuPrimitive.Content>
      </DropdownMenuPrimitive.Portal>
    </DropdownMenuPrimitive.Root>
  );
}
