/**
 * The flash guard of a theme shader (F-25). The page samples the drawn
 * picture into a coarse grid of cells on every frame it draws and feeds each
 * cell's color here. A cell flashes when its lightness, or its color, swings
 * back and forth more than three times a second; the shader is too much when
 * the flashing cells inside any 340 by 256 point window add up to a patch of
 * about 100 points a side (less in a window smaller than 1512 by 945 points).
 * Pure: time comes in with each sample.
 */

/** A swing this large in relative luminance (0 to 1) counts. Relative
 *  luminance grows faster than the color values toward white, so a light
 *  scene reaches it with a smaller change of color than a dark one. */
export const FLASH_LUMA_STEP = 0.1
/** A swing this large on either color-opponent axis (0 to 1) counts. */
export const FLASH_CHROMA_STEP = 0.2
/** Flashes a second a cell may hold; one more is flashing. */
export const FLASH_MAX_PER_SECOND = 3
/** The window flashing area is summed over, in points. */
export const FLASH_WINDOW_POINTS = { width: 340, height: 256 } as const
/** The flashing area that is too much in a full-size window, in square points. */
export const FLASH_MAX_AREA = 100 * 100
/** The window size the full area holds for, in points. */
export const FLASH_FULL_WINDOW = { width: 1512, height: 945 } as const

/** How far a swing back must go before it counts: kept per cell and signal. */
type Track = { extreme: number; direction: number; swings: number[] }

function relativeLuminance(r: number, g: number, b: number): number {
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

export class FlashGuard {
  private readonly tracks: Track[][]
  private readonly cellArea: number
  private readonly maxArea: number
  private readonly span: { cols: number; rows: number }

  /**
   * A grid of `cols` by `rows` cells over a window of `width` by `height`
   * points.
   */
  constructor(
    readonly cols: number,
    readonly rows: number,
    width: number,
    height: number,
  ) {
    const cells = cols * rows
    this.tracks = Array.from({ length: 3 }, () => Array.from({ length: cells }, () => ({ extreme: Number.NaN, direction: 0, swings: [] })))
    const cellWidth = width / cols
    const cellHeight = height / rows
    this.cellArea = cellWidth * cellHeight
    const fullArea = FLASH_FULL_WINDOW.width * FLASH_FULL_WINDOW.height
    this.maxArea = FLASH_MAX_AREA * Math.min(1, (width * height) / fullArea)
    this.span = {
      cols: Math.max(1, Math.min(cols, Math.round(FLASH_WINDOW_POINTS.width / cellWidth))),
      rows: Math.max(1, Math.min(rows, Math.round(FLASH_WINDOW_POINTS.height / cellHeight))),
    }
  }

  /** One sample at `seconds`: `rgba` holds `cols * rows` cells of four bytes,
   *  the colors as the person sees them. True when the shader flashes too much. */
  feed(rgba: Uint8Array | Uint8ClampedArray, seconds: number): boolean {
    const cells = this.cols * this.rows
    const flashing = new Uint8Array(cells)
    for (let i = 0; i < cells; i++) {
      const r = rgba[i * 4]! / 255
      const g = rgba[i * 4 + 1]! / 255
      const b = rgba[i * 4 + 2]! / 255
      const signals = [relativeLuminance(r, g, b), r - g + 0.5, b - (r + g) / 2 + 0.5]
      for (let s = 0; s < 3; s++) {
        if (this.swing(this.tracks[s]![i]!, signals[s]!, s === 0 ? FLASH_LUMA_STEP : FLASH_CHROMA_STEP, seconds)) flashing[i] = 1
      }
    }
    return this.isTooMuch(flashing)
  }

  /** Follows one signal; true when it swung more often than allowed in the last second. */
  private swing(track: Track, value: number, step: number, seconds: number): boolean {
    if (Number.isNaN(track.extreme)) {
      track.extreme = value
      return false
    }
    const turned =
      track.direction === 0
        ? Math.abs(value - track.extreme) >= step
        : track.direction > 0
          ? track.extreme - value >= step
          : value - track.extreme >= step
    if (turned) {
      track.direction = value > track.extreme ? 1 : -1
      track.extreme = value
      track.swings.push(seconds)
    } else if ((track.direction > 0 && value > track.extreme) || (track.direction < 0 && value < track.extreme)) {
      track.extreme = value
    }
    while (track.swings.length > 0 && seconds - track.swings[0]! > 1) track.swings.shift()
    // Two swings, one each way, make one flash.
    return track.swings.length > FLASH_MAX_PER_SECOND * 2
  }

  /** Whether flashing cells inside any window add up past the area allowed. */
  private isTooMuch(flashing: Uint8Array): boolean {
    const { cols, rows } = this
    const sum = new Uint32Array((cols + 1) * (rows + 1))
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        sum[(y + 1) * (cols + 1) + x + 1] = flashing[y * cols + x]! + sum[y * (cols + 1) + x + 1]! + sum[(y + 1) * (cols + 1) + x]! - sum[y * (cols + 1) + x]!
      }
    }
    const { cols: w, rows: h } = this.span
    for (let y = 0; y + h <= rows; y++) {
      for (let x = 0; x + w <= cols; x++) {
        const count = sum[(y + h) * (cols + 1) + x + w]! - sum[y * (cols + 1) + x + w]! - sum[(y + h) * (cols + 1) + x]! + sum[y * (cols + 1) + x]!
        if (count * this.cellArea >= this.maxArea) return true
      }
    }
    return false
  }
}
