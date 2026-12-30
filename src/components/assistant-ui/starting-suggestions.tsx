import type { FC } from "react";
import { useComposerRuntime } from "@assistant-ui/react";

import { useLocale, useT } from "@/browser/webview/i18n";
import { pluginWelcome, useModContributions } from "@/browser/webview/mods/modContributionsView";
import { isPluginTemplateId } from "@/mods/ui/uiManifest";
import { getWelcome } from "@/prompting/templateCatalog";

/** How many of a type's suggestions a new session offers. */
const SHOWN = 4;

type Suggestion = { title: string; description?: string; prompt?: string };

/** The first suggestions of a session type, in the window's language; a plugin type's are its own. */
export function useStartingSuggestions(templateType = "agent"): readonly Suggestion[] {
  const locale = useLocale();
  const contributions = useModContributions();
  const welcome = isPluginTemplateId(templateType)
    ? pluginWelcome(contributions, templateType, locale)
    : getWelcome(templateType, locale);
  return welcome?.suggestions.slice(0, SHOWN) ?? [];
}

const promptOf = ({ prompt, title }: Suggestion): string => prompt ?? title;

/**
 * Under the composer of a new session that lacks nothing, for a person who has
 * used few: ways to start (F-17). A suggestion goes into the composer, to edit
 * and send; what was typed before stays ahead of it.
 */
export const StartingSuggestions: FC<{ suggestions: readonly Suggestion[] }> = ({ suggestions }) => {
  const t = useT();
  const composer = useComposerRuntime();
  if (suggestions.length === 0) return null;
  const fill = (suggestion: Suggestion, button: HTMLElement) => {
    const { text } = composer.getState();
    const isOwn = text.trim() !== "" && !suggestions.some((other) => promptOf(other) === text);
    composer.setText(isOwn ? `${text}\n\n${promptOf(suggestion)}` : promptOf(suggestion));
    button.closest(".aui-thread-root")?.querySelector<HTMLElement>('[data-testid="composer-input"]')?.focus();
  };
  return (
    <div className="mt-[20.5px] flex flex-col gap-3.5 md:mt-[28.5px]" data-testid="starting-suggestions">
      <p className="text-center text-muted-foreground text-sm">{t("sessionSetup.ready")}</p>
      <div className="grid gap-2.5 @md:grid-cols-2">
        {suggestions.map((suggestion) => (
          <button
            key={suggestion.title}
            type="button"
            data-testid="starting-suggestion"
            onClick={(event) => fill(suggestion, event.currentTarget)}
            className="rounded-2xl border bg-background px-3.5 py-2.5 text-left text-body outline-none transition-colors hover:surface-highlight focus-visible:focus-ring"
          >
            <span className="block font-semibold text-foreground">{suggestion.title}</span>
            {suggestion.description && <span className="text-muted-foreground">{suggestion.description}</span>}
          </button>
        ))}
      </div>
    </div>
  );
};
