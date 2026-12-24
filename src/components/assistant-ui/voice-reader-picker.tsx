/**
 * The reader of a voice conversation (F-24): a button with the short name of
 * the voice that reads replies, and a list of the browser's voices of the recognition
 * language to choose another. The choice is the voice settings' own.
 */
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { type FC, useEffect, useState } from "react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useT } from "@/browser/webview/i18n";
import { browserSpeechSynthesis } from "@/browser/webview/remote/voiceCall";
import {
  defaultVoiceFor,
  shortVoiceName,
  updateVoiceSettings,
  voicesFor,
  type VoiceChoice,
} from "@/browser/webview/remote/voiceSettings";

import { useVoiceSettings } from "./use-voice-send";

export type ReaderVoices = {
  /** The browser's voices of the language, online ones first. */
  voices: VoiceChoice[];
  /** The voice that reads when none is chosen, or null when the browser has none. */
  defaultVoice: VoiceChoice | null;
};

/** The browser's voices for `language`, following the list as the browser fills it in. */
export function useReaderVoices(language: string): ReaderVoices {
  const [found, setFound] = useState<ReaderVoices>({ voices: [], defaultVoice: null });
  useEffect(() => {
    const synthesis = browserSpeechSynthesis(globalThis);
    if (!synthesis) return;
    const read = () => {
      const all = synthesis.synth.getVoices();
      const offered = voicesFor(all, language);
      const uri = defaultVoiceFor(all, language)?.voiceURI;
      setFound({ voices: offered, defaultVoice: offered.find((voice) => voice.uri === uri) ?? null });
    };
    read();
    synthesis.synth.addEventListener?.("voiceschanged", read);
    return () => synthesis.synth.removeEventListener?.("voiceschanged", read);
  }, [language]);
  return found;
}

/**
 * The reader button and its list, for the recognition `language`. `reading` is
 * the voice the call last read in: the button names it, so a system voice
 * standing in for an online one that failed is seen.
 */
export const VoiceReaderPicker: FC<{ language: string; reading?: string | null }> = ({ language, reading = null }) => {
  const t = useT();
  const settings = useVoiceSettings();
  const { voices, defaultVoice } = useReaderVoices(language);
  const [open, setOpen] = useState(false);
  const chosen = voices.find((voice) => voice.uri === settings.voice) ?? null;
  const picked = chosen ?? defaultVoice;
  const standIn = voices.find((voice) => voice.uri === reading);
  const shown = picked?.online && standIn && !standIn.online ? standIn : picked;
  const defaultLabel = t("remote.voiceSettings.voiceDefault");
  const shownName = shown?.name ?? defaultLabel;
  const label = t("remote.voiceReader.label");
  const rows: Array<{ uri: string | null; name: string }> = [
    {
      uri: null,
      name: defaultVoice ? t("remote.voiceReader.defaultNamed", { name: defaultVoice.name }) : defaultLabel,
    },
    ...voices.map((voice) => ({
      uri: voice.uri,
      name: voice.online ? t("remote.voiceSettings.voiceOnline", { name: voice.name }) : voice.name,
    })),
  ];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="voice-reader"
          aria-label={t("remote.voiceReader.choose", { name: shownName })}
          title={label}
          className="flex h-7 min-w-0 items-center gap-1 rounded-full px-2 text-xs text-muted-foreground outline-none hover:bg-foreground/[0.06] hover:text-foreground/90 focus-visible:focus-ring"
        >
          <span className="min-w-0 truncate">{shortVoiceName(shownName)}</span>
          <ChevronDownIcon aria-hidden className="size-3 shrink-0" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="end"
        role="menu"
        aria-label={label}
        data-testid="voice-reader-list"
        className="max-h-72 w-max min-w-64 max-w-[var(--radix-popover-content-available-width)] overflow-y-auto p-1"
      >
        {rows.map((row) => {
          const checked = row.uri === (chosen?.uri ?? null);
          return (
            <button
              key={row.uri ?? "default"}
              type="button"
              role="menuitemradio"
              aria-checked={checked}
              data-testid="voice-reader-option"
              data-uri={row.uri ?? "default"}
              className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-control-hover focus-visible:focus-ring"
              onClick={() => {
                setOpen(false);
                updateVoiceSettings({ voice: row.uri });
              }}
            >
              <span className="min-w-0 flex-1 truncate">{row.name}</span>
              {checked && <CheckIcon aria-hidden className="size-3.5 shrink-0" />}
            </button>
          );
        })}
      </PopoverContent>
    </Popover>
  );
};
