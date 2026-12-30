import { type FC, useEffect, useState } from "react";
import { useSettingsBridge } from "@/browser/webview/nexusSettingsBridge";
import { profileSnapshot } from "@/browser/webview/settings/clients";
import { mayIssue, useCapabilities } from "@/browser/webview/useCan";
import { useT } from "@/browser/webview/i18n";
import { cn } from "@/lib/utils";

/** The name the greeting uses: the preferred name, else the full name, else none. */
export function greetingName(values: { callName?: string; fullName?: string } | null | undefined): string {
  return values?.callName?.trim() || values?.fullName?.trim() || "";
}

// The last name read, so a later new session greets at once.
let lastName: string | null = null;

/** Takes the profile just saved, so the next new session greets with the new name at once. */
export function noteGreetingProfile(values: { callName?: string; fullName?: string }): void {
  lastName = greetingName(values);
}

/** The name the next new session starts with; null before any read. */
export function rememberedGreetingName(): string | null {
  return lastName;
}

/** Test seam: forget the remembered name. */
export function resetGreetingNameForTest(): void {
  lastName = null;
}

/**
 * The greeting above a new session's centered composer (F-17). It waits for
 * the profile read the first time, so the line never changes from the plain
 * form to the named one in front of the user. `isSmall`: more than the composer
 * stands under it. The phone layout, which has no settings to read, has none.
 */
export const NewSessionGreeting: FC<{ isSmall?: boolean }> = ({ isSmall = false }) => {
  const t = useT();
  const bridge = useSettingsBridge();
  const capabilities = useCapabilities();
  const mayRead = mayIssue(capabilities, "profile", "snapshot");
  // Unknown (blank) until the grant and the bridge are known; plain only when the read is refused.
  const refused = !capabilities.pending && !mayRead;
  const [name, setName] = useState<string | null>(refused ? "" : lastName);

  useEffect(() => {
    if (refused) {
      setName("");
      return;
    }
    if (!mayRead || !bridge) return;
    let live = true;
    profileSnapshot(bridge).then(
      (snap) => {
        lastName = greetingName(snap.values);
        if (live) setName(lastName);
      },
      () => {
        if (live) setName((current) => current ?? "");
      },
    );
    return () => {
      live = false;
    };
  }, [refused, mayRead, bridge]);

  if (!bridge && !refused) return null;
  return (
    <h1
      data-testid="new-session-greeting"
      className={cn(
        "aui-new-session-greeting pointer-events-none truncate px-4 text-center font-serif text-foreground",
        isSmall ? "mb-3.5 text-[34px] leading-[42px]" : "mb-[18px] text-4xl",
      )}
    >
      {name === null ? " " : name ? t("thread.greetingNamed", { name }) : t("thread.greeting")}
    </h1>
  );
};
