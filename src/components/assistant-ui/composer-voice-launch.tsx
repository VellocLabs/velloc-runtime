/**
 * Voice from the desktop's own composer (F-24). The desktop window has no
 * speech service, so its two buttons (talk, dictate) open this session in a
 * window of an installed browser that has one. The first press asks which
 * browser and says that remote access is switched on for this computer alone;
 * later ones open the browser chosen before at once. Offered only where the
 * host can open such a window and this page may switch remote access, and
 * never on a remote page, which has the buttons themselves.
 */
import { type FC, useContext, useEffect, useRef, useState } from "react";
import { AudioLinesIcon, ExternalLinkIcon, MicIcon } from "lucide-react";

import type { AppWindowBrowser } from "@/browser/bridge/protocol/appWindow";
import { useT } from "@/browser/webview/i18n";
import { AppBrowserIcon } from "@/browser/webview/remote/AppBrowserIcon";
import { useRemoteAccessView } from "@/browser/webview/remote/remoteAccessView";
import {
  APP_BROWSER_NAMES,
  openVoiceWindow,
  rememberedVoiceBrowser,
  voiceBrowsers,
} from "@/browser/webview/remote/voiceBrowser";
import type { VoiceLaunchMode } from "@/browser/webview/remote/voiceLaunch";
import { RuntimeCapabilitiesContext } from "@/browser/webview/useCan";
import { TooltipIconButton } from "@/components/assistant-ui/tooltip-icon-button";
import { Button } from "@/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";

import { ComposerVoiceSlotContext } from "./composer-voice-context";
import { RemoteClientPageContext, useSessionRail } from "./session-rail-context";

// How long "look for the window" stays after one was opened.
const OPENED_SAID_MS = 6000;

type Phase = { kind: "choose" | "opening" | "opened" | "failed" | "accessFailed"; browser?: AppWindowBrowser };

const NEEDED_ACTIONS = ["pairList", "getAccess", "setAccess", "appBrowsers", "openShareLinkApp"] as const;

const LaunchButtons: FC<{ disabled: boolean; isForeground: boolean; sessionId: string }> = ({
  disabled,
  isForeground,
  sessionId,
}) => {
  const t = useT();
  const { view, connection } = useRemoteAccessView(useSessionRail()?.runtimeConnection);
  const [browsers, setBrowsers] = useState<AppWindowBrowser[]>([]);
  const [open, setOpen] = useState<VoiceLaunchMode | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "choose" });
  // The newest press; an answer to an older one changes nothing.
  const press = useRef(0);
  const supported = view?.access.supported === true;

  useEffect(() => {
    if (!connection || !supported) return;
    let live = true;
    void voiceBrowsers(connection).then((found) => {
      if (live) setBrowsers(found);
    });
    return () => {
      live = false;
    };
  }, [connection, supported]);

  const shown = open !== null && isForeground && !disabled;
  useEffect(() => {
    if (open !== null && !shown) setOpen(null);
  }, [open, shown]);
  useEffect(() => {
    if (!shown || phase.kind !== "opened") return;
    const timer = setTimeout(() => setOpen(null), OPENED_SAID_MS);
    return () => clearTimeout(timer);
  }, [shown, phase]);

  if (!view || !connection || browsers.length === 0) return null;
  const enabled = view.access.enabled;

  const launch = (browser: AppWindowBrowser, mode: VoiceLaunchMode) => {
    const mine = ++press.current;
    setPhase({ kind: "opening", browser });
    void openVoiceWindow(connection, enabled, browser, { sessionId, mode }).then((result) => {
      if (press.current !== mine) return;
      setPhase({ kind: result === "opened" ? "opened" : result === "access" ? "accessFailed" : "failed", browser });
    });
  };
  const onPress = (mode: VoiceLaunchMode) => {
    // The window on its way is the one asked for first.
    if (shown && phase.kind === "opening") return;
    if (open === mode) {
      setOpen(null);
      return;
    }
    setOpen(mode);
    if (phase.kind === "opening") return;
    const known = rememberedVoiceBrowser();
    // Switching remote access on is always the person's own choice here.
    if (enabled && known && browsers.includes(known)) launch(known, mode);
    else setPhase({ kind: "choose" });
  };
  const name = phase.browser ? APP_BROWSER_NAMES[phase.browser] : "";

  return (
    <Popover open={shown} onOpenChange={(next) => !next && setOpen(null)}>
      <PopoverAnchor asChild>
        <div className="flex items-center gap-1">
          <TooltipIconButton
            data-testid="composer-voice-launch-talk"
            tooltip={t("remote.voiceLaunch.talk")}
            side="bottom"
            type="button"
            className="size-8 rounded-full"
            aria-haspopup="dialog"
            aria-expanded={shown && open === "talk"}
            disabled={disabled}
            onClick={() => onPress("talk")}
          >
            <AudioLinesIcon className="size-4" />
          </TooltipIconButton>
          <TooltipIconButton
            data-testid="composer-voice-launch-dictate"
            tooltip={t("remote.dictation.start")}
            side="bottom"
            type="button"
            className="size-8 rounded-full"
            aria-haspopup="dialog"
            aria-expanded={shown && open === "dictate"}
            disabled={disabled}
            onClick={() => onPress("dictate")}
          >
            <MicIcon className="size-4" />
          </TooltipIconButton>
        </div>
      </PopoverAnchor>
      <PopoverContent
        side="top"
        align="end"
        className="w-max max-w-[var(--radix-popover-content-available-width)] p-1"
        data-testid="voice-launch-popover"
        aria-label={t(open === "dictate" ? "remote.dictation.start" : "remote.voiceLaunch.talk")}
        // A press on the buttons themselves is theirs to answer.
        onInteractOutside={(event) => {
          const target = event.target as HTMLElement | null;
          if (target?.closest?.('[data-testid^="composer-voice-launch-"]')) event.preventDefault();
        }}
      >
        <div className="flex flex-col">
          <div className="flex h-9 items-center gap-1 pl-2">
            <ExternalLinkIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="mr-2 ml-1 min-w-0 flex-1 truncate text-sm">{t("topbar.remoteConnect.openApp")}</span>
            {browsers.map((browser, index) => {
              const label = t("topbar.remoteConnect.openIn", { browser: APP_BROWSER_NAMES[browser] });
              const recommended = index === 0 && browsers.length > 1 ? t("remote.voiceLaunch.recommended") : null;
              return (
                <Button
                  key={browser}
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="shrink-0 gap-1.5 px-2"
                  data-testid={`voice-launch-${browser}`}
                  aria-label={recommended ? `${label} (${recommended})` : label}
                  title={label}
                  disabled={phase.kind === "opening"}
                  onClick={() => open && launch(browser, open)}
                >
                  <AppBrowserIcon browser={browser} className="size-5" />
                  {recommended && <span className="text-xs font-normal text-muted-foreground">{recommended}</span>}
                </Button>
              );
            })}
          </div>
          {!enabled && (
            <p data-testid="voice-launch-access-note" className="w-0 min-w-full px-2 pb-1.5 text-xs text-muted-foreground">
              {t("remote.voiceLaunch.accessNote")}
            </p>
          )}
          <p
            role="status"
            data-testid="voice-launch-status"
            data-phase={phase.kind}
            className={`w-0 min-w-full px-2 pb-1.5 text-xs empty:hidden ${phase.kind === "failed" || phase.kind === "accessFailed" ? "text-destructive" : "text-muted-foreground"}`}
          >
            {phase.kind === "opening"
              ? t("remote.voiceLaunch.opening", { browser: name })
              : phase.kind === "opened"
                ? t("remote.voiceLaunch.opened", { browser: name })
                : phase.kind === "failed"
                  ? t("remote.voiceLaunch.failed", { browser: name })
                  : phase.kind === "accessFailed"
                    ? t("remote.voiceLaunch.accessFailed")
                    : null}
          </p>
        </div>
      </PopoverContent>
    </Popover>
  );
};

export const ComposerVoiceLaunchButtons: FC<{ disabled?: boolean; isForeground?: boolean }> = ({
  disabled = false,
  isForeground = true,
}) => {
  const remotePage = useContext(RemoteClientPageContext);
  const capabilities = useContext(RuntimeCapabilitiesContext);
  const sessionId = useContext(ComposerVoiceSlotContext)?.sessionId;
  if (remotePage || !sessionId || capabilities.pending) return null;
  if (!NEEDED_ACTIONS.every((action) => capabilities.can("remote", action))) return null;
  // The thread's id until its first snapshot names no session to open.
  return <LaunchButtons disabled={disabled || sessionId === "pending"} isForeground={isForeground} sessionId={sessionId} />;
};
