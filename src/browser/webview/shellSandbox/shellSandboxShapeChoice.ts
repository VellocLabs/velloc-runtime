/**
 * The state and handlers of the Debug override of the sandbox's shape and
 * options (F-44 R39a, R39b, R39e), shared by the desktop Debug page and the
 * phone sheet. `null` for a host that lists no shapes: no override is shown.
 */
import { useState } from 'react'

import type { BridgeConfinementOption, BridgeConfinementShape } from '@/browser/bridge/protocol/confinement'

import type { MessageKey } from '../i18n/messages/en'
import type { ShellSandboxContextValue } from './shellSandboxView'

export const SHAPE_LABEL_KEYS: Record<BridgeConfinementShape, MessageKey> = {
  fence: 'shellSandbox.shape.fence',
  relaxed: 'shellSandbox.shape.relaxed',
  strict: 'shellSandbox.shape.strict',
}

const DENY_LOCAL_LOW: BridgeConfinementOption = 'deny-local-low'

export type ShellSandboxShapeChoice = {
  shapes: BridgeConfinementShape[]
  shape: BridgeConfinementShape
  /** The host takes the LocalLow option. */
  offersDenyLocalLow: boolean
  denyLocalLow: boolean
  /** The LocalLow option goes with the fence shape only. */
  denyLocalLowUsable: boolean
  /** No actions, or a save in flight. */
  disabled: boolean
  saveFailed: boolean
  pickShape(value: string): void
  setDenyLocalLow(on: boolean): void
}

export function useShellSandboxShapeChoice(sandbox: ShellSandboxContextValue): ShellSandboxShapeChoice | null {
  const [saving, setSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const { state, actions } = sandbox
  const shapes = (state.backend?.shapes ?? []).filter((shape): shape is BridgeConfinementShape => Object.hasOwn(SHAPE_LABEL_KEYS, shape))
  if (shapes.length === 0) return null
  // The select shows what calls run under, not the saved choice the host may not list.
  const { shape, options } = {
    ...state.confinement,
    shape: state.confinement.effectiveShape ?? state.confinement.shape,
  }
  const save = (next: { shape: BridgeConfinementShape; options: BridgeConfinementOption[] }) => {
    if (!actions) return
    setSaving(true)
    setSaveFailed(false)
    actions.setConfinement(next).then(
      () => setSaving(false),
      () => {
        setSaving(false)
        setSaveFailed(true)
      },
    )
  }
  const others = options.filter(option => option !== DENY_LOCAL_LOW)
  return {
    shapes,
    shape,
    offersDenyLocalLow: state.backend?.options?.includes(DENY_LOCAL_LOW) === true,
    denyLocalLow: options.includes(DENY_LOCAL_LOW),
    denyLocalLowUsable: shape === 'fence',
    disabled: !actions || saving,
    saveFailed,
    pickShape: value => {
      if (!Object.hasOwn(SHAPE_LABEL_KEYS, value) || value === shape) return
      save({ shape: value as BridgeConfinementShape, options: [...options] })
    },
    setDenyLocalLow: on => save({ shape, options: on ? [...others, DENY_LOCAL_LOW] : others }),
  }
}
