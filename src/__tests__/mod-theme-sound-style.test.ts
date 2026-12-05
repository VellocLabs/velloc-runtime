/**
 * `$.theme.set` (F-25): a picture ground is refused with what to give
 * instead, and `sound` and `style` are held to their shapes and ranges, each
 * refusal naming the key at fault.
 */
import { describe, expect, it } from 'vitest'
import { THEME_IMAGE_GROUND_REFUSED, themeSetArgsOf } from '../mods/modTheme'
import { noteHertz } from '../mods/modThemeSound'
import { THEME_STYLE_MAX_VALUES } from '../mods/modThemeStyle'
import { isModsUiTheme } from '../browser/runtimeProtocol'

const SOUND = {
  ambience: {
    layers: [
      { wave: 'pink', drone: true, gain: 0.3, filter: { type: 'lowpass', hz: 800, to: 1200 } },
      { wave: 'sine', notes: ['C3', 'G3'], drone: true, tremolo: { hz: 0.2, depth: 0.4 } },
      { wave: 'bell', notes: ['E5', 880, 0], scatter: 0.5, release: 2, glide: -2 },
      { wave: 'crackle', scatter: 4, attack: 0.002, pan: -0.5 },
    ],
    reverb: 0.4,
  },
  cues: {
    done: { layers: [{ wave: 'bell', notes: ['E5', 'G5', 'C6'], step: 0.1 }] },
    click: { layers: [{ wave: 'triangle', notes: ['C4', 'E4', 'G4'] }, { wave: 'white', release: 0.05 }] },
  },
}

const NOTE = { color: '#2b2416', radius: 2, padding: 16, shadow: { y: 3, blur: 8, color: '#0005' } }
const STYLE = {
  Text: { fontFamily: ['cursive'], fontSize: 17, lineHeight: 26 },
  Heading: { fontWeight: 'bold', letterSpacing: 1 },
  UserMessage: [
    { ...NOTE, backgroundColor: '#fde68a', rotate: -1.5 },
    { ...NOTE, backgroundColor: 'bg-user-message', rotate: 1 },
  ],
  AssistantMessage: {
    ...NOTE,
    backgroundColor: '#fbf6e9',
    paddingTop: 28,
    fill: {
      vector: {
        viewBox: 96,
        slice: 40,
        paths: [{ d: 'M0 8H96V84L84 96H0Z', color: '#fbf6e9' }, { d: 'M84 96V84H96Z', color: 'surface-2' }],
      },
    },
  },
  ToolUse: { color: 'text-primary', backgroundColor: '#fff8', radius: [6, 6, 0, 0], paddingX: 8, fill: { gradient: { stops: ['surface-0', 'bg-assistant-message'] } } },
}

function refusal(args: unknown): string {
  try {
    themeSetArgsOf(args)
  } catch (error) {
    return (error as Error).message
  }
  return 'accepted'
}

describe('a picture ground', () => {
  it('is refused with what to give instead, whatever else the backdrop holds', () => {
    expect(refusal({ backdrop: { image: { source: 'art/harbour.jpg' } } })).toBe(`$.theme.set: ${THEME_IMAGE_GROUND_REFUSED}`)
    expect(refusal({ backdrop: { image: { source: 'art/harbour.jpg' }, color: '#000' } })).toBe(`$.theme.set: ${THEME_IMAGE_GROUND_REFUSED}`)
    expect(THEME_IMAGE_GROUND_REFUSED).toMatch(/vector/)
    // The other grounds stand as they did.
    expect(themeSetArgsOf({ backdrop: { gradient: { stops: ['surface-0', 'surface-2'] } } })).toEqual({
      backdrop: { gradient: { stops: ['surface-0', 'surface-2'] } },
    })
    expect(refusal({ backdrop: { scene: 'a', color: '#fff' } })).toMatch(/exactly one of scene, color, gradient or vector/)
  })
})

describe('sound', () => {
  it('takes an ambience of drones and scatters and a cue for each moment, as given', () => {
    expect(themeSetArgsOf({ sound: SOUND })).toEqual({ sound: SOUND })
    expect(themeSetArgsOf({ sound: {} })).toEqual({ sound: {} })
    expect(noteHertz('A4')).toBe(440)
    expect(Math.round(noteHertz('Bb2')!)).toBe(117)
    expect(noteHertz('H2')).toBeUndefined()
  })

  it('refuses a value out of range, naming the key and the range', () => {
    const layer = (extra: Record<string, unknown>) => ({ sound: { ambience: { layers: [{ wave: 'pink', drone: true, ...extra }] } } })
    expect(refusal(layer({ gain: 2 }))).toBe('$.theme.set: sound.ambience.layers[0].gain must be from 0 to 1')
    expect(refusal(layer({ pan: -2 }))).toMatch(/layers\[0\]\.pan must be from -1 to 1/)
    expect(refusal(layer({ filter: { type: 'notch', hz: 400 } }))).toMatch(/filter\.type/)
    expect(refusal(layer({ filter: { type: 'lowpass', hz: 5 } }))).toMatch(/filter\.hz must be from 20 to 10000/)
    expect(refusal(layer({ tremolo: { hz: 40, depth: 0.5 } }))).toMatch(/tremolo\.hz must be from 0\.05 to 30/)
    expect(refusal({ sound: { ambience: { layers: [], reverb: 0 } } })).toMatch(/layers must hold 1 to 8 layers/)
    expect(refusal({ sound: { ambience: { layers: [{ wave: 'pink', drone: true }], reverb: 1.5 } } })).toMatch(/reverb must be from 0 to 1/)
    expect(refusal({ sound: { cues: { done: { layers: Array.from({ length: 9 }, () => ({ wave: 'white' })) } } } })).toMatch(/1 to 8 layers/)
    const cue = (extra: Record<string, unknown>) => ({ sound: { cues: { done: { layers: [{ wave: 'sine', notes: ['C5'], ...extra }] } } } })
    expect(refusal(cue({ attack: 3 }))).toMatch(/attack must be from 0\.002 to 2/)
    expect(refusal(cue({ release: 5 }))).toMatch(/release must be from 0\.01 to 4/)
    expect(refusal(cue({ step: 3 }))).toMatch(/step must be from 0 to 2/)
    expect(refusal(cue({ glide: 30 }))).toMatch(/glide must be from -24 to 24/)
    expect(refusal(cue({ notes: [] }))).toMatch(/notes must hold 1 to 16 notes/)
    expect(refusal(cue({ notes: ['C5', 'loud'] }))).toMatch(/notes\[1\] must be a note name/)
    expect(refusal(cue({ notes: [15] }))).toMatch(/notes\[0\]/)
    expect(refusal(cue({ notes: ['C0'] }))).toMatch(/notes\[0\]/)
  })

  it('refuses a layer of the wrong kind, a wave or a key it does not know', () => {
    expect(refusal({ sound: { ambience: { layers: [{ wave: 'pink' }] } } })).toMatch(/must be a drone \(drone: true\) or a scatter/)
    expect(refusal({ sound: { ambience: { layers: [{ wave: 'pink', drone: true, scatter: 1 }] } } })).toMatch(/one of the two/)
    expect(refusal({ sound: { ambience: { layers: [{ wave: 'sine', notes: ['C3'], drone: true, release: 1 }] } } })).toMatch(/no key named "release"/)
    expect(refusal({ sound: { ambience: { layers: [{ wave: 'sine', notes: ['C3'], scatter: 20 }] } } })).toMatch(/scatter must be from 0\.02 to 10/)
    expect(refusal({ sound: { cues: { done: { layers: [{ wave: 'pink', drone: true }] } } } })).toMatch(/takes no "drone"/)
    expect(refusal({ sound: { cues: { done: { layers: [{ wave: 'white', notes: ['C5'] }] } } } })).toMatch(/no key named "notes"/)
    expect(refusal({ sound: { cues: { click: { layers: [{ wave: 'sine', notes: ['C5'], step: 0.1 }] } } } })).toMatch(/click\.layers\[0\] takes no key named "step"/)
    expect(refusal({ sound: { cues: { done: { layers: [{ wave: 'organ', notes: ['C5'] }] } } } })).toMatch(/wave must be one of sine/)
    expect(refusal({ sound: { cues: { startup: { layers: [{ wave: 'white' }] } } } })).toMatch(/sound\.cues takes no key named "startup"/)
    expect(refusal({ sound: { file: 'chime.wav' } })).toMatch(/sound takes no key named "file"/)
    expect(refusal({ sound: 'chime.wav' })).toMatch(/sound must be/)
  })
})

describe('style', () => {
  it('takes a rule for each part, as given', () => {
    expect(themeSetArgsOf({ style: STYLE })).toEqual({ style: STYLE })
    expect(themeSetArgsOf({ style: {} })).toEqual({ style: {} })
  })

  it('refuses a value out of range, naming the key and the range', () => {
    expect(refusal({ style: { Text: { fontSize: 40 } } })).toBe('$.theme.set: style.Text.fontSize must be from 11 to 28')
    expect(refusal({ style: { Text: { fontSize: 20, lineHeight: 14 } } })).toMatch(/lineHeight is points, not a multiple/)
    expect(refusal({ style: { Text: { lineHeight: 1.5 } } })).toMatch(/lineHeight must be from 12 to 48/)
    expect(refusal({ style: { Text: { fontFamily: ['Comic Sans'] } } })).toMatch(/fontFamily must be a list of one of sans, serif, mono, code, cursive/)
    expect(refusal({ style: { Text: { fontFamily: ['serif', 'sans'] } } })).toMatch(/fontFamily/)
    expect(refusal({ style: { Heading: { fontWeight: 'black' } } })).toMatch(/fontWeight/)
    expect(refusal({ style: { Heading: { letterSpacing: 9 } } })).toMatch(/letterSpacing must be from -1 to 4/)
    expect(refusal({ style: { Text: { color: 'red' } } })).toMatch(/style\.Text\.color must be/)
    expect(refusal({ style: { UserMessage: { rotate: 10 } } })).toMatch(/rotate must be from -3 to 3/)
    expect(refusal({ style: { UserMessage: { radius: 80 } } })).toMatch(/radius must be from 0 to 64/)
    expect(refusal({ style: { UserMessage: { radius: [1, 2, 3] } } })).toMatch(/radius/)
    expect(refusal({ style: { UserMessage: { borderWidth: 9 } } })).toMatch(/borderWidth must be from 0 to 8/)
    expect(refusal({ style: { UserMessage: { paddingLeft: 60 } } })).toMatch(/paddingLeft must be from 0 to 48/)
    expect(refusal({ style: { UserMessage: { shadow: { x: 20, color: '#000' } } } })).toMatch(/shadow\.x must be from -16 to 16/)
    expect(refusal({ style: { UserMessage: { shadow: { blur: 4 } } } })).toMatch(/shadow\.color must be/)
    expect(themeSetArgsOf({ style: { UserMessage: { shadow: 'none' } } })).toEqual({ style: { UserMessage: { shadow: 'none' } } })
    expect(refusal({ style: { UserMessage: [] } })).toMatch(/takes a list of 1 to 4 rules/)
    expect(refusal({ style: { UserMessage: [{}, {}, {}, {}, {}] } })).toMatch(/1 to 4 rules/)
    expect(refusal({ style: { AssistantMessage: [{}, { rotate: 4 }] } })).toMatch(/style\.AssistantMessage\[1\]\.rotate/)
  })

  it('refuses a key its part does not take', () => {
    expect(refusal({ style: { Text: { backgroundColor: '#fff' } } })).toMatch(/style\.Text takes no key named "backgroundColor"/)
    expect(refusal({ style: { ToolUse: { fontSize: 14 } } })).toMatch(/style\.ToolUse takes no key named "fontSize"/)
    expect(refusal({ style: { ToolUse: { rotate: 1 } } })).toMatch(/no key named "rotate"/)
    expect(refusal({ style: { CodeBlock: {} } })).toMatch(/style takes no key named "CodeBlock"/)
  })

  it('holds a fill to a gradient or a drawing whose every path has a color', () => {
    const fill = (value: unknown) => refusal({ style: { UserMessage: { fill: value } } })
    expect(fill({})).toMatch(/exactly one of gradient or vector/)
    expect(fill({ gradient: { stops: ['#000'] } })).toMatch(/fill\.gradient\.stops must hold 2 to 16 colors/)
    expect(fill({ gradient: { stops: ['#000', 'crimson'] } })).toMatch(/stops\[1\] must be/)
    expect(fill({ vector: { viewBox: 24, paths: ['M0 0h4'] } })).toMatch(/paths\[0\] has no color/)
    expect(fill({ vector: { viewBox: 24, paths: [{ d: 'M0 0h4' }] } })).toMatch(/paths\[0\] has no color/)
    expect(fill({ vector: { viewBox: 24, color: '#000', paths: [{ d: 'M0 0h4', strokeWidth: 0.05 }] } })).toMatch(/strokeWidth must be from 0\.1 to 64/)
    expect(fill({ vector: { viewBox: 24, color: '#000', paths: ['M0 0h4'], slice: 60 } })).toMatch(/slice must be insets/)
    expect(fill({ vector: { viewBox: 24, color: '#000', paths: ['M0 0h4'], slice: [8, 8, 8] } })).toMatch(/slice must be one inset/)
    // `size` scales the drawing, and its insets with it.
    expect(fill({ vector: { viewBox: 24, size: [48, 48], color: '#000', paths: ['M0 0h4'], slice: 30 } })).toMatch(/slice/)
    expect(fill({ vector: { viewBox: 24, size: [48, 48], color: '#000', paths: ['M0 0h4'], slice: 24 } })).toBe('accepted')
    // A ground's drawing is never sliced.
    expect(refusal({ backdrop: { vector: { viewBox: 24, color: '#000', paths: ['M0 0h4'], slice: 4 } } })).toMatch(/no key named "slice"/)
  })

  it('refuses a style of too many values or too many characters', () => {
    const stops = Array.from({ length: 16 }, () => '#000000')
    const paths = Array.from({ length: 64 }, () => ({ d: 'M0 0h4', color: '#000000', strokeWidth: 1 }))
    const heavy = { fill: { vector: { viewBox: 24, paths } } }
    const many = { style: { UserMessage: [heavy, heavy, heavy, heavy], AssistantMessage: [heavy, heavy, heavy, heavy] } }
    expect(64 * 3 * 8).toBeGreaterThan(THEME_STYLE_MAX_VALUES)
    expect(refusal(many)).toMatch(/style holds more than 1500 values/)
    expect(refusal({ style: { UserMessage: { fill: { gradient: { stops } } } } })).toBe('accepted')
    const long = { d: `M0 0${'h1'.repeat(8_000)}`, color: '#000' }
    expect(refusal({ style: { UserMessage: { fill: { vector: { viewBox: 24, paths: [long, long, long, long, long] } } } } })).toMatch(
      /style is longer than 65536 characters/,
    )
  })
})

describe('the published theme', () => {
  it('carries sound and style as records', () => {
    expect(isModsUiTheme({ plugin: 'look', requestId: 'theme', sound: SOUND, style: STYLE })).toBe(true)
    expect(isModsUiTheme({ plugin: 'look', requestId: 'theme', sound: 'chime' })).toBe(false)
    expect(isModsUiTheme({ plugin: 'look', requestId: 'theme', style: [] })).toBe(false)
  })
})
