/**
 * The `sound` attribute of `$.theme.set` (F-25): an ambience and short cues,
 * given as numbers a surface makes the sound from, never a recording. Pure
 * checks: a value out of range is refused naming the key and its range.
 * Security: shape and range only; nothing here plays.
 */

import { fail, isNumberIn, isRecord, onlyKeys } from './modThemeGround'

export const THEME_TONE_WAVES = ['sine', 'triangle', 'square', 'saw', 'bell'] as const
export const THEME_NOISE_WAVES = ['white', 'pink', 'brown', 'crackle'] as const
/** The moments a surface plays a cue at by itself. */
export const THEME_CUES = ['send', 'tool', 'compact', 'done', 'ask', 'error', 'click'] as const

export type ThemeSoundLayer = Record<string, unknown> & { wave: string }
export type ThemeSoundPart = { layers: ThemeSoundLayer[]; reverb?: number }
export type ThemeSound = {
  ambience?: ThemeSoundPart
  cues?: Partial<Record<(typeof THEME_CUES)[number], ThemeSoundPart>>
}

const LAYERS_MAX = 8
const NOTES_MAX = 16
const PITCH_LOW = 20
const PITCH_HIGH = 10_000
const NOTE_NAME = /^([A-G])([#b]?)(\d)$/
const SEMITONE_OF: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }

/** A note name's pitch in hertz, A4 at 440; undefined for no note name. */
export function noteHertz(name: string): number | undefined {
  const parts = NOTE_NAME.exec(name)
  if (!parts) return undefined
  const semitone = SEMITONE_OF[parts[1]!]! + (parts[2] === '#' ? 1 : parts[2] === 'b' ? -1 : 0)
  const midi = (Number(parts[3]) + 1) * 12 + semitone
  return 440 * 2 ** ((midi - 69) / 12)
}

function isPitch(value: unknown): boolean {
  if (typeof value === 'number') return value === 0 || isNumberIn(value, PITCH_LOW, PITCH_HIGH)
  if (typeof value !== 'string') return false
  const hertz = noteHertz(value)
  return hertz !== undefined && hertz >= PITCH_LOW && hertz <= PITCH_HIGH
}

function rangeOf(layer: Record<string, unknown>, key: string, low: number, high: number, where: string): void {
  if (layer[key] !== undefined && !isNumberIn(layer[key], low, high)) fail(`${where}.${key} must be from ${low} to ${high}`)
}

const MIX_KEYS = ['gain', 'pan', 'filter', 'tremolo']
const ENVELOPE_KEYS = ['attack', 'release']
const FILTER_TYPES = ['lowpass', 'highpass', 'bandpass']

function mixOf(layer: Record<string, unknown>, where: string): void {
  rangeOf(layer, 'gain', 0, 1, where)
  rangeOf(layer, 'pan', -1, 1, where)
  if (layer.filter !== undefined) {
    const filter = layer.filter
    if (!isRecord(filter)) fail(`${where}.filter must be { type, hz, to? }`)
    onlyKeys(filter, ['type', 'hz', 'to'], `${where}.filter`)
    if (!FILTER_TYPES.includes(filter.type as string)) fail(`${where}.filter.type must be "lowpass", "highpass" or "bandpass"`)
    if (!isNumberIn(filter.hz, PITCH_LOW, PITCH_HIGH)) fail(`${where}.filter.hz must be from ${PITCH_LOW} to ${PITCH_HIGH}`)
    rangeOf(filter, 'to', PITCH_LOW, PITCH_HIGH, `${where}.filter`)
  }
  if (layer.tremolo !== undefined) {
    const tremolo = layer.tremolo
    if (!isRecord(tremolo)) fail(`${where}.tremolo must be { hz, depth }`)
    onlyKeys(tremolo, ['hz', 'depth'], `${where}.tremolo`)
    if (!isNumberIn(tremolo.hz, 0.05, 30)) fail(`${where}.tremolo.hz must be from 0.05 to 30`)
    if (!isNumberIn(tremolo.depth, 0, 1)) fail(`${where}.tremolo.depth must be from 0 to 1`)
  }
}

/**
 * One layer at `where`. `kind`: an ambience's layer is a drone or a scatter;
 * a cue's is neither, and the `click` cue's takes no `step`.
 */
function layerOf(value: unknown, where: string, kind: 'ambience' | 'cue' | 'click'): ThemeSoundLayer {
  if (!isRecord(value)) fail(`${where} must be an object`)
  const wave = value.wave
  const isTone = (THEME_TONE_WAVES as readonly unknown[]).includes(wave)
  if (!isTone && !(THEME_NOISE_WAVES as readonly unknown[]).includes(wave)) {
    fail(`${where}.wave must be one of ${[...THEME_TONE_WAVES, ...THEME_NOISE_WAVES].join(', ')}`)
  }
  const isDrone = value.drone !== undefined
  const isScatter = value.scatter !== undefined
  if (kind === 'ambience') {
    if (isDrone === isScatter) fail(`${where} must be a drone (drone: true) or a scatter (scatter: hits a second), one of the two`)
  } else if (isDrone || isScatter) {
    fail(`${where} takes no "${isDrone ? 'drone' : 'scatter'}": a cue's layer plays once and ends`)
  }
  if (isDrone && value.drone !== true) fail(`${where}.drone must be true`)
  const keys = [
    'wave',
    ...MIX_KEYS,
    ...(isTone ? ['notes'] : []),
    ...(isDrone ? ['drone'] : ENVELOPE_KEYS),
    ...(isTone && !isDrone ? ['glide', ...(kind === 'click' ? [] : ['step'])] : []),
    ...(isScatter ? ['scatter'] : []),
  ]
  onlyKeys(value, keys, where)
  mixOf(value, where)
  if (isTone) {
    const notes = value.notes
    if (!Array.isArray(notes) || notes.length < 1 || notes.length > NOTES_MAX) fail(`${where}.notes must hold 1 to ${NOTES_MAX} notes`)
    notes.forEach((note: unknown, index: number) => {
      if (!isPitch(note)) {
        fail(`${where}.notes[${index}] must be a note name such as "C5" or "F#3", hertz from ${PITCH_LOW} to ${PITCH_HIGH}, or 0 for a rest`)
      }
    })
  }
  rangeOf(value, 'attack', 0.002, 2, where)
  rangeOf(value, 'release', 0.01, 4, where)
  rangeOf(value, 'step', 0, 2, where)
  rangeOf(value, 'glide', -24, 24, where)
  rangeOf(value, 'scatter', 0.02, 10, where)
  return value as ThemeSoundLayer
}

function partOf(value: unknown, where: string, kind: 'ambience' | 'cue' | 'click'): ThemeSoundPart {
  if (!isRecord(value)) fail(`${where} must be { layers, reverb? }`)
  onlyKeys(value, ['layers', 'reverb'], where)
  const layers = value.layers
  if (!Array.isArray(layers) || layers.length < 1 || layers.length > LAYERS_MAX) fail(`${where}.layers must hold 1 to ${LAYERS_MAX} layers`)
  const part: ThemeSoundPart = { layers: layers.map((layer: unknown, index: number) => layerOf(layer, `${where}.layers[${index}]`, kind)) }
  if (value.reverb !== undefined) {
    if (!isNumberIn(value.reverb, 0, 1)) fail(`${where}.reverb must be from 0 to 1`)
    part.reverb = value.reverb
  }
  return part
}

/** `sound` checked: an ambience of drones and scatters, and a cue per moment. */
export function themeSoundOf(value: unknown): ThemeSound {
  if (!isRecord(value)) fail('sound must be { ambience?, cues? }')
  onlyKeys(value, ['ambience', 'cues'], 'sound')
  const sound: ThemeSound = {}
  if (value.ambience !== undefined) sound.ambience = partOf(value.ambience, 'sound.ambience', 'ambience')
  if (value.cues !== undefined) {
    const cues = value.cues
    if (!isRecord(cues)) fail(`sound.cues must be an object of ${THEME_CUES.join(', ')}`)
    onlyKeys(cues, THEME_CUES, 'sound.cues')
    sound.cues = {}
    for (const name of THEME_CUES) {
      if (cues[name] !== undefined) sound.cues[name] = partOf(cues[name], `sound.cues.${name}`, name === 'click' ? 'click' : 'cue')
    }
  }
  return sound
}
