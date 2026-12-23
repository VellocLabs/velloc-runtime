/**
 * The recognition language button and its list (F-24): beside the dictation
 * microphone while dictating, and in the call view during a voice
 * conversation.
 */
import { CheckIcon, SettingsIcon } from "lucide-react";
import { type FC, type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useT } from "@/browser/webview/i18n";
import {
  DICTATION_LANGUAGES,
  dictationLanguageName,
  dictationLanguageShortName,
} from "@/browser/webview/remote/speechDictation";
import { createTypeAheadBuffer, typeAheadMatch } from "@/lib/typeAhead";
import { cn } from "@/lib/utils";

const ROW_SELECTOR = '[role="menuitemradio"], [role="menuitem"]';

/**
 * The language list's keys: the up and down arrows, Home and End move
 * through the rows, and typed letters move to the next row whose name starts
 * with them.
 */
function moveThroughRows(event: KeyboardEvent<HTMLElement>, typed: (key: string) => string) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(ROW_SELECTOR));
  const at = rows.indexOf(document.activeElement as HTMLElement);
  if (event.key.length === 1 && event.key !== " ") {
    event.preventDefault();
    const names = rows.map((row) => row.textContent?.trim() ?? "");
    const to = typeAheadMatch(names, at, typed(event.key));
    if (to >= 0) rows[to]?.focus();
    return;
  }
  if (event.shiftKey) return;
  const to =
    event.key === "ArrowDown"
      ? (at + 1) % rows.length
      : event.key === "ArrowUp"
        ? (at <= 0 ? rows.length : at) - 1
        : event.key === "Home"
          ? 0
          : event.key === "End"
            ? rows.length - 1
            : -1;
  if (to < 0) return;
  event.preventDefault();
  rows[to]?.focus();
}

/**
 * The language button and its list, which ends with the voice settings.
 * `choice` is the chosen tag, or null for automatic; `language` is the tag
 * being recognised either way. The button shows the tag, or with `named` the
 * language's name where its container is wide enough.
 */
export const DictationLanguageMenu: FC<{
  choice: string | null;
  language: string;
  automatic: string;
  disabled: boolean;
  named?: boolean;
  onPick: (tag: string | null) => void;
  onOpenSettings: () => void;
}> = ({ choice, language, automatic, disabled, named = false, onPick, onOpenSettings }) => {
  const t = useT();
  const [open, setOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const typed = useMemo(() => createTypeAheadBuffer(), []);
  // A list hidden because the button went inert stays closed when it is live again.
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  const label = t("remote.dictation.language");
  const rows: Array<{ tag: string | null; name: string }> = [
    { tag: null, name: t("remote.dictation.languageAuto", { language: dictationLanguageName(automatic) }) },
    ...DICTATION_LANGUAGES,
  ];
  return (
    <Popover open={open && !disabled} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              data-testid="composer-dictation-language"
              data-language={language}
              aria-label={label}
              disabled={disabled}
              className="aui-composer-dictation-language h-8 min-w-8 rounded-full px-1.5 text-[11px] font-semibold text-muted-foreground"
            >
              {named && (
                <span className="hidden text-xs font-normal @md:inline">{dictationLanguageShortName(language)}</span>
              )}
              <span className={cn("uppercase", named && "@md:hidden")}>{language}</span>
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {label}
          <span className="block text-tooltip-muted-foreground">{dictationLanguageName(language)}</span>
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        side="top"
        align="end"
        role="menu"
        aria-label={label}
        data-testid="composer-dictation-languages"
        className="max-h-72 w-60 overflow-y-auto p-1"
        ref={listRef}
        // The list opens on the row in use, not its first.
        onOpenAutoFocus={(event) => {
          const checked = listRef.current?.querySelector<HTMLElement>('[aria-checked="true"]');
          if (!checked) return;
          event.preventDefault();
          checked.focus();
        }}
        onKeyDown={(event) => moveThroughRows(event, typed)}
      >
        {rows.map((row) => {
          const picked = row.tag === choice;
          return (
            <button
              key={row.tag ?? "auto"}
              type="button"
              role="menuitemradio"
              aria-checked={picked}
              data-testid="composer-dictation-language-option"
              data-tag={row.tag ?? "auto"}
              className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-control-hover focus-visible:focus-ring"
              onClick={() => {
                setOpen(false);
                onPick(row.tag);
              }}
            >
              <span className="min-w-0 flex-1 truncate">{row.name}</span>
              {picked && <CheckIcon aria-hidden className="size-3.5 shrink-0" />}
            </button>
          );
        })}
        <div role="separator" className="my-1 h-px bg-border" />
        <button
          type="button"
          role="menuitem"
          data-testid="composer-voice-settings"
          className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-control-hover focus-visible:focus-ring"
          onClick={() => {
            setOpen(false);
            onOpenSettings();
          }}
        >
          <SettingsIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{t("remote.voiceSettings.open")}</span>
        </button>
      </PopoverContent>
    </Popover>
  );
};
