import * as React from "react";
import { XIcon } from "lucide-react";

import { Button } from "@/components/ui/button";

import { useT } from "../i18n";

/** Closes Settings as a whole. Provided by `SettingsScreen` only, so a settings page hosted elsewhere has no close button. */
export const SettingsCloseContext = React.createContext<(() => void) | null>(null);

/** The close button at the right end of a settings page's title row; nothing outside Settings. */
export function SettingsCloseButton() {
  const t = useT();
  const close = React.useContext(SettingsCloseContext);
  if (!close) return null;
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      // The negative margin keeps the button from making the title row taller.
      className="-my-1"
      onClick={close}
      aria-label={t("settings.close")}
      title={t("settings.close")}
      data-testid="settings-page-close"
    >
      <XIcon className="size-4" />
    </Button>
  );
}
