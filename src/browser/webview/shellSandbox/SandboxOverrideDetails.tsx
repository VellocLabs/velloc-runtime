import { useT } from '../i18n'
import type { SandboxOverrideDetails as Details } from './shellSandboxView'

/**
 * The part of an escalation ask that sets it apart (F-44 R24, R43): that the
 * command runs without the sandbox, the line the sandbox stopped earlier, and
 * the model's reason, marked as the model's words. Security: the denied line
 * and the reason come from the command's output and the model's call; they
 * are rendered as text only.
 */
export function SandboxOverrideDetails({ details }: { details: Details }) {
  const t = useT()
  return (
    <div data-slot="sandbox-override" className="flex flex-col gap-1 text-xs">
      <div data-slot="sandbox-override-effect" className="font-medium text-warning-emphasis">
        {t('shellSandbox.ask.effect')}
      </div>
      {details.deniedLine ? (
        <div className="flex flex-col gap-0.5">
          <span className="text-muted-foreground">{t('shellSandbox.ask.deniedLabel')}</span>
          <code
            data-slot="sandbox-override-denied"
            className="whitespace-pre-wrap break-words rounded bg-background/70 px-2 py-1 font-mono"
          >
            {details.deniedLine}
          </code>
          {details.insideWorkspace ? (
            <span data-slot="sandbox-override-moved-in" className="text-muted-foreground">
              {t('shellSandbox.ask.movedIn')}
            </span>
          ) : null}
        </div>
      ) : null}
      {details.detailsWithheld ? null : (
      <div className="flex flex-col gap-0.5">
        <span className="text-muted-foreground">{t('shellSandbox.ask.reasonLabel')}</span>
        <blockquote
          data-slot="sandbox-override-reason"
          className="whitespace-pre-wrap break-words border-warning/40 border-l-2 pl-2 italic"
        >
          {details.unconfinedReason || t('shellSandbox.ask.noReason')}
        </blockquote>
      </div>
      )}
    </div>
  )
}
