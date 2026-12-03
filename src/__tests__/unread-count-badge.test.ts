import { describe, expect, it } from 'vitest'
import { BADGE_MIN_CONTRAST, contrastRatio, redStandsOut } from '../browser/webview/unreadCountBadge'

// The unread count keeps the theme's red only where it stands out from the
// row's ground; else it takes the sidebar's text colour. (F-17)

const WHITE = [255, 255, 255] as const
const BLACK = [0, 0, 0] as const
const LIGHT_RED = [179, 38, 30] as const
const DARK_RED = [242, 184, 181] as const
const DARK_GROUND = [31, 31, 31] as const

describe('contrastRatio', () => {
  it('spans 1 to 21 and is symmetric', () => {
    expect(contrastRatio(WHITE, BLACK)).toBeCloseTo(21, 5)
    expect(contrastRatio(WHITE, WHITE)).toBeCloseTo(1, 5)
    expect(contrastRatio(LIGHT_RED, WHITE)).toBeCloseTo(contrastRatio(WHITE, LIGHT_RED), 9)
  })
})

describe('redStandsOut', () => {
  it('keeps the light and dark theme reds on their own grounds', () => {
    expect(redStandsOut(LIGHT_RED, [WHITE, [240, 240, 240]])).toBe(true)
    expect(redStandsOut(DARK_RED, [DARK_GROUND, [45, 45, 45]])).toBe(true)
  })

  it('gives up the red on a ground close to it', () => {
    expect(redStandsOut(LIGHT_RED, [[200, 40, 35]])).toBe(false)
    // Fine on the sidebar, lost on the hovered row: still given up.
    expect(redStandsOut(LIGHT_RED, [WHITE, [170, 40, 30]])).toBe(false)
  })

  it('uses the non-text contrast minimum', () => {
    expect(BADGE_MIN_CONTRAST).toBe(3)
  })
})
