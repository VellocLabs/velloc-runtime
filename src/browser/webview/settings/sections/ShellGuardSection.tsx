import * as React from "react";
import { Trash2Icon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";

import type {
  ShellGuardFieldPatch,
  ShellGuardValues,
} from "../../../bridge/protocol/shellGuard";
import { isGuardEcosystem, type GuardEcosystem } from "../../../../shellGuard/guardDefaults";
import { guardFolderKey, isGuardRuleForm } from "../../../../shellGuard/guardRuleForm";
import { useT } from "../../i18n";
import type { MessageKey } from "../../i18n/messages/en";
import { useSettingsBridge } from "../../nexusSettingsBridge";
import { shellGuardSetField, shellGuardSnapshot } from "../clients";
import {
  SettingsCard,
  SettingsNotice,
  SettingsRow,
  SettingsSection,
  SettingsSubpageLayout,
} from "../SettingsSubpageLayout";

/**
 * Write guard — the user layer's `shellGuard` section via the worker
 * `shellGuard` bridge (F-45 G21, G22, G31): the switch, the user's own allowed
 * folders, and the generated default folders read-only by ecosystem with one
 * switch each. Security: both actions are `full` and the page is desktop-only.
 */

const ECOSYSTEM_LABEL: Record<GuardEcosystem, MessageKey> = {
  temp: "shellGuard.ecosystem.temp",
  generic: "shellGuard.ecosystem.generic",
  node: "shellGuard.ecosystem.node",
  python: "shellGuard.ecosystem.python",
  jvm: "shellGuard.ecosystem.jvm",
  android: "shellGuard.ecosystem.android",
  flutter: "shellGuard.ecosystem.flutter",
  dotnet: "shellGuard.ecosystem.dotnet",
  rust: "shellGuard.ecosystem.rust",
  go: "shellGuard.ecosystem.go",
  ruby: "shellGuard.ecosystem.ruby",
  php: "shellGuard.ecosystem.php",
  functional: "shellGuard.ecosystem.functional",
  cpp: "shellGuard.ecosystem.cpp",
  buildSystems: "shellGuard.ecosystem.buildSystems",
  otherLanguages: "shellGuard.ecosystem.otherLanguages",
  toolManagers: "shellGuard.ecosystem.toolManagers",
  localAi: "shellGuard.ecosystem.localAi",
  shellsVcs: "shellGuard.ecosystem.shellsVcs",
  cloud: "shellGuard.ecosystem.cloud",
  typescript: "shellGuard.ecosystem.typescript",
};

/** A folder the add field refuses before it reaches the bridge. */
type DraftProblem = "invalid" | "duplicate";

export function ShellGuardSection() {
  const t = useT();
  const bridge = useSettingsBridge();
  const [values, setValues] = React.useState<ShellGuardValues | null>(null);
  const [loadFailed, setLoadFailed] = React.useState(false);
  const [saveFailed, setSaveFailed] = React.useState(false);
  // Each write sends a whole list built from the page's state, so only the
  // newest write's answer may replace that state: an older answer, or a
  // broadcast while a write is out, would bring back a folder just removed.
  const lastWrite = React.useRef(0);
  const writesOut = React.useRef(0);
  const [draft, setDraft] = React.useState("");
  const [draftProblem, setDraftProblem] = React.useState<DraftProblem | null>(null);

  React.useEffect(() => {
    if (!bridge) return;
    let cancelled = false;
    void (async () => {
      try {
        const snap = await shellGuardSnapshot(bridge);
        if (!cancelled) setValues(snap.values);
      } catch {
        if (!cancelled) setLoadFailed(true);
      }
    })();
    // Another window's write lands here too.
    const unsubscribe = bridge.subscribeEvents((envelope) => {
      const route = envelope.route as { capability?: string; action?: string };
      if (route?.capability !== "shellGuard" || route?.action !== "changed") return;
      const payload = envelope.payload as { values?: ShellGuardValues };
      if (payload.values && writesOut.current === 0) setValues(payload.values);
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [bridge]);

  // The optimistic update happens at the call site; this writes through and
  // falls back to the file's state on failure.
  const persist = React.useCallback(
    async (patch: ShellGuardFieldPatch) => {
      if (!bridge) return;
      const write = ++lastWrite.current;
      writesOut.current += 1;
      try {
        const result = await shellGuardSetField(bridge, patch);
        if (write === lastWrite.current) {
          setValues(result.values);
          setSaveFailed(false);
        }
      } catch {
        if (write === lastWrite.current) {
          setSaveFailed(true);
          const snap = await shellGuardSnapshot(bridge).catch(() => null);
          if (snap && write === lastWrite.current) setValues(snap.values);
        }
      } finally {
        writesOut.current -= 1;
      }
    },
    [bridge],
  );

  if (!bridge || !values) {
    return (
      <SettingsSubpageLayout title={t("shellGuard.settings.title")}>
        <p className="text-muted-foreground text-sm">
          {t(
            !bridge
              ? "settings.bridgeUnavailable"
              : loadFailed
                ? "shellGuard.settings.loadFailed"
                : "settings.loading",
          )}
        </p>
      </SettingsSubpageLayout>
    );
  }

  const setEnabled = (next: boolean) => {
    setValues((prev) => (prev ? { ...prev, enabled: next } : prev));
    void persist({ enabled: next });
  };

  const setAllowWrite = (next: string[]) => {
    setValues((prev) => (prev ? { ...prev, allowWrite: next } : prev));
    void persist({ allowWrite: next });
  };

  const addFolder = () => {
    const folder = draft.trim();
    if (!isGuardRuleForm(folder)) {
      setDraftProblem("invalid");
      return;
    }
    if (values.allowWrite.some((entry) => guardFolderKey(entry) === guardFolderKey(folder))) {
      setDraftProblem("duplicate");
      return;
    }
    setDraft("");
    setDraftProblem(null);
    setAllowWrite([...values.allowWrite, folder]);
  };

  const setDefaultOn = (ecosystem: string, on: boolean) => {
    setValues((prev) =>
      prev
        ? {
            ...prev,
            defaults: prev.defaults.map((group) =>
              group.ecosystem === ecosystem ? { ...group, on } : group,
            ),
          }
        : prev,
    );
    void persist({ defaults: { [ecosystem]: on } });
  };

  return (
    <SettingsSubpageLayout
      title={t("shellGuard.settings.title")}
      description={t("shellGuard.settings.description")}
      testId="settings-shell-guard"
    >
      {saveFailed ? (
        <SettingsNotice tone="warning" testId="shell-guard-save-failed">
          {t("shellGuard.settings.saveFailed")}
        </SettingsNotice>
      ) : null}

      <SettingsCard>
        <SettingsRow
          bare
          stacked
          label={t("shellGuard.settings.enable")}
          description={t("shellGuard.settings.enableDescription")}
          control={
            <Switch
              checked={values.enabled}
              onCheckedChange={setEnabled}
              aria-label={t("shellGuard.settings.enable")}
              data-testid="shell-guard-enabled"
            />
          }
        />
      </SettingsCard>

      <SettingsSection
        title={t("shellGuard.settings.allowWrite.title")}
        description={t("shellGuard.settings.allowWrite.description")}
        testId="shell-guard-allow-write"
      >
        <SettingsCard>
          {values.allowWrite.length === 0 ? (
            <p className="px-4 py-3 text-[13px] text-muted-foreground">
              {t("shellGuard.settings.allowWrite.empty")}
            </p>
          ) : (
            values.allowWrite.map((folder, index) => (
              <div
                key={`${index}:${folder}`}
                className="flex items-center justify-between gap-3 px-4 py-2"
                data-testid="shell-guard-allow-write-row"
              >
                <code className="min-w-0 break-all text-[13px]">{folder}</code>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  title={t("shellGuard.settings.allowWrite.remove")}
                  aria-label={t("shellGuard.settings.allowWrite.removeAria", { path: folder })}
                  onClick={() =>
                    setAllowWrite(values.allowWrite.filter((_, i) => i !== index))
                  }
                >
                  <Trash2Icon className="size-4" />
                </Button>
              </div>
            ))
          )}
          <form
            className="flex flex-col gap-1.5 px-4 py-3"
            onSubmit={(event) => {
              event.preventDefault();
              addFolder();
            }}
          >
            <div className="flex items-center gap-2">
              <Input
                value={draft}
                onChange={(event) => {
                  setDraft(event.target.value);
                  setDraftProblem(null);
                }}
                placeholder={t("shellGuard.settings.allowWrite.placeholder")}
                aria-label={t("shellGuard.settings.allowWrite.inputAria")}
                aria-invalid={draftProblem !== null || undefined}
                spellCheck={false}
                autoComplete="off"
                data-testid="shell-guard-allow-write-input"
              />
              <Button
                type="submit"
                variant="outline"
                disabled={draft.trim() === ""}
                data-testid="shell-guard-allow-write-add"
              >
                {t("shellGuard.settings.allowWrite.add")}
              </Button>
            </div>
            {draftProblem ? (
              <p className="text-[13px] text-destructive" role="alert">
                {t(
                  draftProblem === "invalid"
                    ? "shellGuard.settings.allowWrite.invalid"
                    : "shellGuard.settings.allowWrite.duplicate",
                )}
              </p>
            ) : null}
          </form>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title={t("shellGuard.settings.defaults.title")}
        description={t("shellGuard.settings.defaults.description")}
        testId="shell-guard-defaults"
      >
        <SettingsCard>
          {values.defaults.map((group) => {
            // A newer runtime's ecosystem this page has no name for is left out.
            if (!isGuardEcosystem(group.ecosystem)) return null;
            const label = t(ECOSYSTEM_LABEL[group.ecosystem]);
            return (
              <SettingsRow
                key={group.ecosystem}
                bare
                stacked
                label={label}
                control={
                  <Switch
                    checked={group.on}
                    onCheckedChange={(on) => setDefaultOn(group.ecosystem, on)}
                    aria-label={t("shellGuard.settings.defaults.toggleAria", { group: label })}
                    data-testid={`shell-guard-default-${group.ecosystem}`}
                  />
                }
              >
                {group.folders.length === 0 ? (
                  <p className="text-[13px] text-muted-foreground">
                    {t("shellGuard.settings.defaults.none")}
                  </p>
                ) : (
                  <ul
                    className={
                      group.on
                        ? "flex flex-col gap-0.5"
                        : "flex flex-col gap-0.5 opacity-60"
                    }
                  >
                    {group.folders.map((folder) => (
                      <li key={folder}>
                        <code className="break-all text-[12px] text-muted-foreground">
                          {folder}
                        </code>
                      </li>
                    ))}
                  </ul>
                )}
              </SettingsRow>
            );
          })}
        </SettingsCard>
      </SettingsSection>
    </SettingsSubpageLayout>
  );
}
