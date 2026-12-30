/**
 * Contract: what this person is probably called, to start a name field with
 * (F-47): their Full name in the profile, else what they like to be called,
 * else the account they are signed in to this computer with. Only a proposal:
 * nothing is sent before the person sees the field and presses the button
 * beside it.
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

/** The computer's account at once, then the profile's name when there is one. */
export function useProposedName(): string {
  const bridge = useSettingsBridge()
  const [name, setName] = useState(() => firstName([userNameFromHomeDir(hostFacts().home)]))
  useEffect(() => {
    if (!bridge) return
    let live = true
    profileSnapshot(bridge).then(({ values }) => {
      const inProfile = firstName([values.fullName, values.callName])
      if (live && inProfile !== '') setName(inProfile)
    }, () => {})
    return () => { live = false }
  }, [bridge])
  return name
}

/** The name the person told the app to call them; empty until it is read, and when they told none. */
export function usePreferredName(): string {
  const bridge = useSettingsBridge()
  const [name, setName] = useState('')
  useEffect(() => {
    if (!bridge) return
    let live = true
    profileSnapshot(bridge).then(({ values }) => { if (live) setName(firstName([values.callName])) }, () => {})
    return () => { live = false }
  }, [bridge])
  return name
}

/**
 * A name field that starts with `given`, else with the proposal, and is then
 * the person's own. The last of the three is for when the field is left: an
 * empty one gets the proposal again.
 */
export function useNameDraft(given = ''): [string, (name: string) => void, () => void] {
  const proposed = useProposedName()
  const [draft, setDraft] = useState<string | null>(given === '' ? null : given)
  return [draft ?? proposed, setDraft, () => { if (draft?.trim() === '') setDraft(null) }]
}
