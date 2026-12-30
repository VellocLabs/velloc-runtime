import { useContext, useId } from "react";

import { Button } from "@/components/ui/button";

import { useT } from "../../../i18n";
import { SharingSwitch } from "../../../modelSharing/SharingSwitch";
import { ModelSharingContext, useModelSharing, useSharingLinkUp, type ModelSharingSource } from "../../../modelSharing/useModelSharing";
import { SettingsRow, SettingsSection } from "../../SettingsSubpageLayout";

/**
 * Model sharing on the Models page (F-47): the switch and, while it is on, the
 * way to the sharing screen. Turning it on leaves Settings for the screen. Renders nothing off the beta
 * channel, for a remote client, or without the grant.
 */
export function ModelSharingGroup() {
  const source = useContext(ModelSharingContext);
  return source ? <Group source={source} /> : null;
}

function Group({ source }: { source: ModelSharingSource }) {
  const t = useT();
  const state = useModelSharing(source.conn);
  const linkUp = useSharingLinkUp(source.conn);
  const helpId = useId();
  if (!state) return null;
  return (
    <SettingsSection title={t("settings.models.sharing.title")} testId="models-sharing">
      <SettingsRow
        label={t("settings.models.sharing.toggle")}
        description={<span id={helpId}>{t(state.on ? "settings.models.sharing.helpOn" : "settings.models.sharing.helpOff")}</span>}
        control={
          <div className="flex items-center gap-3">
            {state.on ? (
              <Button
                variant="outline"
                size="sm"
                disabled={!linkUp}
                title={linkUp ? undefined : t("settings.models.sharing.unavailable")}
                onClick={source.open}
                data-testid="models-sharing-open"
              >
                {t("settings.models.sharing.open")}
              </Button>
            ) : null}
            <SharingSwitch
              state={state}
              conn={source.conn}
              label={t("settings.models.sharing.toggle")}
              describedBy={helpId}
              testId="models-sharing-switch"
              onTurnedOn={source.open}
            />
          </div>
        }
      />
    </SettingsSection>
  );
}
