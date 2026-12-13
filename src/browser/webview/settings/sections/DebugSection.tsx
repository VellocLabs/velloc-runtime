import { useT } from "../../i18n";
import { ShellSandboxSwitch } from "../../shellSandbox/ShellSandboxSwitch";
import { SettingsSubpageLayout } from "../SettingsSubpageLayout";

/**
 * Debug page: switches a person changes to diagnose a problem, each on its
 * default otherwise. Holds the shell sandbox switch (F-44).
 */
export function DebugSection() {
  const t = useT();
  return (
    <SettingsSubpageLayout
      title={t("settings.debug.title")}
      description={t("settings.debug.description")}
      testId="settings-debug"
    >
      <ShellSandboxSwitch />
    </SettingsSubpageLayout>
  );
}
