/**
 * Contract: what this person is probably called, to start a name field with
 * (F-47): their name in the profile, else the account they are signed in to
 * this computer with. Only a proposal: nothing is sent before the person sees
 * the field and presses the button beside it.
 */
import { useEffect, useState } from 'react'

import { hostFacts } from '../../bridge/hostFacts'
import { isDisplayText } from '../../modelShare/invite/inviteBody'
import { SHARE_NAME_MAX } from '../../modelShare/wire'
import { useSettingsBridge } from '../nexusSettingsBridge'
import { userNameFromHomeDir } from '../remote/hostIdentity'
import { profileSnapshot } from '../settings/clients'

/** The first of `names` that can be shown, cut to the longest a name may be; empty when none can. */
export function firstName(names: ReadonlyArray<string | null | undefined>): string {
  for (const name of names) {
    const cut = Array.from(name?.trim() ?? '').slice(0, SHARE_NAME_MAX).join('').trim()
    if (isDisplayText(cut, SHARE_NAME_MAX)) return cut
  }
  return ''
}

/** Empty until it is known. */
export function useProposedName(): string {
  const bridge = useSettingsBridge()
  const [name, setName] = useState('')
  useEffect(() => {
    let live = true
    const propose = (...profile: Array<string | null>): void => {
      if (live) setName(firstName([...profile, userNameFromHomeDir(hostFacts().home)]))
    }
    if (bridge) profileSnapshot(bridge).then(({ values }) => propose(values.callName, values.fullName), () => propose())
    else propose()
    return () => { live = false }
  }, [bridge])
  return name
}

/** A name field that starts with `given`, else with the proposal, and is then the person's own. */
export function useNameDraft(given = ''): [string, (name: string) => void] {
  const proposed = useProposedName()
  const [draft, setDraft] = useState<string | null>(given === '' ? null : given)
  return [draft ?? proposed, setDraft]
}
