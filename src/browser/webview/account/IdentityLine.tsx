/** Contract: how the person signed in, on one line (F-48): the provider's mark and the address or login; the tooltip says it in full. */
import type { AccountIdentity } from '../../account/accountState'
import { useT } from '../i18n'
import { providerName, signedInText } from './accountTexts'
import { ProviderMark } from './ProviderMark'

export function IdentityLine({ identity, mark = true }: { identity: AccountIdentity; mark?: boolean }) {
  const t = useT()
  const { provider, email, login } = identity
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs" title={signedInText(identity, t)} data-testid="account-identity">
      {mark ? <><ProviderMark provider={provider} className="size-3 shrink-0" /><span className="sr-only">{providerName(provider, t)}</span></> : null}
      <span className="truncate">{email ?? (login ? `@${login}` : providerName(provider, t))}</span>
    </span>
  )
}
