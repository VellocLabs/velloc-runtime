/**
 * Contract: the confinement shape and options the runtime asks the host for
 * (F-44 R39a, R39b). The runtime chooses; the host validates and refuses an
 * id it does not know. Nothing here is sent to a host whose backend lists no
 * `shapes`: such a host uses its own default and refuses the unknown field.
 */
import type { BridgeConfinementOption, BridgeConfinementShape } from '../browser/bridge/protocol/confinement'
import type { ConfinementBackend } from '../permissions/confinementBackend'

export const CONFINEMENT_SHAPES: readonly BridgeConfinementShape[] = ['fence', 'relaxed', 'strict']
export const CONFINEMENT_OPTIONS: readonly BridgeConfinementOption[] = ['deny-local-low']

/** The runtime's shape when the settings name none. */
export const DEFAULT_CONFINEMENT_SHAPE: BridgeConfinementShape = 'fence'

/** The shapes each option may be asked with. */
const OPTION_SHAPES: Readonly<Record<BridgeConfinementOption, readonly BridgeConfinementShape[]>> = {
  'deny-local-low': ['fence'],
}

/** The configured shape and options, as the user settings file holds them. */
export type ConfinementChoice = {
  shape: BridgeConfinementShape
  options: readonly BridgeConfinementOption[]
}

/** The runtime's options when the settings name none: `fence` keeps fenced commands out of AppData\LocalLow (F-44 W2b). */
export const DEFAULT_CONFINEMENT_OPTIONS: readonly BridgeConfinementOption[] = ['deny-local-low']

export const DEFAULT_CONFINEMENT_CHOICE: ConfinementChoice = {
  shape: DEFAULT_CONFINEMENT_SHAPE,
  options: DEFAULT_CONFINEMENT_OPTIONS,
}

export function isConfinementShape(value: unknown): value is BridgeConfinementShape {
  return typeof value === 'string' && (CONFINEMENT_SHAPES as readonly string[]).includes(value)
}

export function isConfinementOption(value: unknown): value is BridgeConfinementOption {
  return typeof value === 'string' && (CONFINEMENT_OPTIONS as readonly string[]).includes(value)
}

/** What a call, a prepare and a readiness ask of the host; empty for a host that lists no shapes. */
export type ConfinementRequest = {
  shape?: BridgeConfinementShape
  options?: BridgeConfinementOption[]
}

/**
 * The shape and options to send to a host with `backend`. A shape the host
 * does not list is replaced by the host's `defaultShape`; an option the host
 * does not list, or that the shape does not take, is left out.
 */
export function confinementRequestFor(
  backend: ConfinementBackend | undefined,
  choice: ConfinementChoice,
): ConfinementRequest {
  const shapes = backend?.shapes
  if (!shapes || shapes.length === 0) return {}
  const fallback = backend.defaultShape && shapes.includes(backend.defaultShape) ? backend.defaultShape : shapes[0]
  const shape = shapes.includes(choice.shape) ? choice.shape : fallback
  const offered = backend.options ?? []
  const options = optionsTakenBy(shape, choice.options).filter(option => offered.includes(option))
  return { shape, options: [...new Set(options)] }
}

/** The backend as a call under `shape` meets it: that shape's `gaps` and `modelNotes` where the host lists them. */
export function backendForShape(
  backend: ConfinementBackend,
  shape: BridgeConfinementShape | undefined,
): ConfinementBackend {
  if (!shape) return backend
  const gaps = backend.gapsByShape?.[shape]
  const modelNotes = backend.modelNotesByShape?.[shape]
  if (!gaps && !modelNotes) return backend
  return { ...backend, ...(gaps ? { gaps } : {}), ...(modelNotes ? { modelNotes } : {}) }
}

/** The options of `options` that `shape` takes. */
export function optionsTakenBy(shape: BridgeConfinementShape, options: readonly string[]): BridgeConfinementOption[] {
  return options.filter(
    (option): option is BridgeConfinementOption => isConfinementOption(option) && OPTION_SHAPES[option].includes(shape),
  )
}

/** Whether two option lists name the same options. */
export function sameOptions(a: readonly string[], b: readonly string[]): boolean {
  const left = new Set(a)
  const right = new Set(b)
  return left.size === right.size && [...left].every(option => right.has(option))
}
