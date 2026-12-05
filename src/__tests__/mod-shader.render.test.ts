// @vitest-environment happy-dom
/**
 * A theme's `Shader` on the page (F-25): its Svg always drawn; a canvas
 * over it only while the shader plays. The Svg shows alone for a person
 * who asks for less motion, for a refused file, when the shader fails to
 * compile or loses its context, and once the flash guard stops a shader
 * that keeps flashing. The pointer model feeds each press as a new pointer.
 */
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { ModShader, ModShaderPlayContext } from '../components/assistant-ui/mod-shader'
import { ShaderPlayer, type ShaderStop } from '../components/assistant-ui/mod-shader-player'
import { FLASH_MAX_AREA, FlashGuard } from '../components/assistant-ui/mod-shader-flash'
import { POINTER_LINGER_SECONDS, ShaderPointers } from '../components/assistant-ui/mod-shader-pointers'
import { SHADER_FORM_VERSION, type ShaderProgramForm } from '../mods/shader/shaderForm'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>'
const FORM: ShaderProgramForm = {
  version: SHADER_FORM_VERSION,
  fps: 30,
  values: [{ name: 'x', low: 0, high: 1 }],
  buffers: [],
  passes: [{ kind: 'picture' }],
  picture: '#version 300 es\nvoid main() {}',
  readsScene: false,
  moves: true,
}
const NODE = { props: { module: './sky.ts', values: { x: 0.5 } }, children: [{ type: 'Svg', props: { source: SVG, alt: 'a sky' } }] }

/**
 * A stand-in for a WebGL2 context: every call succeeds and does nothing,
 * but `compiles` decides whether shaders compile, and `readPixels` fills
 * the flash guard's grid with what `pixels` gives for each sample.
 */
function fakeGl(options: { compiles?: boolean; pixels?: (sample: number) => number; calls?: Record<string, unknown> } = {}) {
  let samples = 0
  const constants = new Map<string, number>()
  const constant = (name: string) => {
    if (!constants.has(name)) constants.set(name, constants.size + 1)
    return constants.get(name) as number
  }
  const overrides: Record<string, unknown> = {
    getShaderParameter: () => options.compiles !== false,
    getProgramParameter: (_program: unknown, name: number) => (name === constant('ACTIVE_UNIFORMS') ? 0 : true),
    checkFramebufferStatus: () => constant('FRAMEBUFFER_COMPLETE'),
    isContextLost: () => false,
    getExtension: () => ({ loseContext() {} }),
    readPixels: (_x: number, _y: number, _w: number, _h: number, _f: number, _t: number, out: Uint8Array) => {
      out.fill(options.pixels ? options.pixels(samples++) : 0)
    },
    ...options.calls,
  }
  return new Proxy(
    {},
    {
      get(_target, name) {
        if (typeof name !== 'string') return undefined
        if (name in overrides) return overrides[name]
        if (/^[A-Z0-9_]+$/.test(name)) return constant(name)
        return () => ({})
      },
    },
  ) as unknown as WebGL2RenderingContext
}

function shown(play: { program: unknown; isReducedMotion: boolean }) {
  return render(
    createElement(
      ModShaderPlayContext.Provider,
      { value: play },
      createElement(ModShader, {
        node: NODE,
        renderChild: (child: unknown) => createElement('img', { alt: String((child as { props: { alt: string } }).props.alt) }),
      }),
    ),
  )
}

describe('the Shader on the page', () => {
  it('a person who asks for less motion sees the scene at rest: the Svg alone', () => {
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    shown({ program: FORM, isReducedMotion: true })
    const shader = screen.getByTestId('mod-shader')
    expect(shader.dataset.modShader).toBe('svg')
    expect(shader.dataset.modShaderReason).toBe('reduced-motion')
    expect(screen.getByAltText('a sky')).toBeTruthy()
    expect(screen.queryByTestId('mod-shader-canvas')).toBeNull()
    expect(getContext).not.toHaveBeenCalled()
  })

  it('a refused file, or none sent, leaves the Svg', () => {
    shown({ program: undefined, isReducedMotion: false })
    expect(screen.getByTestId('mod-shader').dataset.modShaderReason).toBe('refused')
    expect(screen.getByAltText('a sky')).toBeTruthy()
  })

  it('a shader that fails to compile falls back to the Svg', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => fakeGl({ compiles: false }) as never)
    shown({ program: FORM, isReducedMotion: false })
    await waitFor(() => expect(screen.getByTestId('mod-shader').dataset.modShaderReason).toBe('compile'))
    expect(screen.queryByTestId('mod-shader-canvas')).toBeNull()
    expect(screen.getByAltText('a sky')).toBeTruthy()
  })

  it('where WebGL2 is missing the Svg shows', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => null)
    shown({ program: FORM, isReducedMotion: false })
    await waitFor(() => expect(screen.getByTestId('mod-shader').dataset.modShaderReason).toBe('unsupported'))
  })

  it('a redraw that sends the same file as a new object keeps the same player playing', () => {
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => fakeGl() as never)
    const view = shown({ program: FORM, isReducedMotion: false })
    view.rerender(
      createElement(
        ModShaderPlayContext.Provider,
        { value: { program: structuredClone(FORM), isReducedMotion: false } },
        createElement(ModShader, { node: { ...NODE, props: { module: './sky.ts', values: { x: 0.9 } } }, renderChild: () => null }),
      ),
    )
    expect(screen.getByTestId('mod-shader').dataset.modShader).toBe('playing')
    expect(getContext.mock.calls.filter(([kind]) => kind === 'webgl2')).toHaveLength(1)
  })

  it('a shader that will not compile uses no context: the one it took is released', async () => {
    const loseContext = vi.fn()
    const gl = fakeGl({ compiles: false, calls: { getExtension: () => ({ loseContext }) } })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => gl as never)
    shown({ program: FORM, isReducedMotion: false })
    await waitFor(() => expect(screen.getByTestId('mod-shader').dataset.modShaderReason).toBe('compile'))
    await waitFor(() => expect(loseContext).toHaveBeenCalledTimes(1))
  })

  it('plays over the Svg while it compiles', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => fakeGl() as never)
    shown({ program: FORM, isReducedMotion: false })
    expect(screen.getByTestId('mod-shader').dataset.modShader).toBe('playing')
    expect(screen.getByTestId('mod-shader-canvas')).toBeTruthy()
    expect(screen.getByAltText('a sky')).toBeTruthy()
  })
})

/** A player on a fake context, its frames driven by hand. */
function driven(gl: WebGL2RenderingContext, form: ShaderProgramForm = FORM) {
  const canvas = document.createElement('canvas')
  vi.spyOn(canvas, 'getContext').mockImplementation(() => gl as never)
  const frames: Array<(ms: number) => void> = []
  const stops: ShaderStop[] = []
  const player = ShaderPlayer.create(canvas, form, {
    onStop: reason => stops.push(reason),
    requestFrame: draw => frames.push(draw),
    cancelFrame: () => frames.splice(0),
  })
  if (typeof player === 'string') throw new Error(player)
  player.setSize(800, 500, 1)
  player.setStill(false)
  let ms = 1000
  const run = (count: number, step = 1000 / 30) => {
    for (let i = 0; i < count; i++) {
      const next = frames.shift()
      if (!next) return
      ms += step
      next(ms)
    }
  }
  return { player, stops, frames, run, canvas }
}

describe('the player', () => {
  it('a shader that keeps flashing freezes, then stops, and its Svg shows', () => {
    vi.useFakeTimers()
    // Black and white in turn, about 15 times a second, over the whole window.
    const { player, stops, frames, run } = driven(fakeGl({ pixels: sample => (sample % 2 === 0 ? 0 : 255) }))
    run(90)
    expect(frames).toHaveLength(0)
    expect(stops).toEqual([])
    vi.advanceTimersByTime(600)
    expect(stops).toEqual(['flash'])
    expect(player.isStopped).toBe(true)
  })

  it('a shader that flips with every drawn frame is stopped, not hidden from the sampler', () => {
    vi.useFakeTimers()
    // The colour follows the drawn frame, not the sample: at 30 fps two frames
    // of one colour, and a sampler slower than the frame rate keeps phase with
    // it and sees one colour all along.
    let pictureViewports = 0
    const gl = fakeGl({
      calls: {
        viewport: (_x: number, _y: number, width: number) => {
          if (width === 800) pictureViewports += 1
        },
        readPixels: (_x: number, _y: number, _w: number, _h: number, _f: number, _t: number, out: Uint8Array) => {
          out.fill(Math.floor(pictureViewports / 2) % 2 === 0 ? 0 : 255)
        },
      },
    })
    const { stops, frames, run } = driven(gl)
    // 34 ms steps: a 15 Hz sampler then lands on every second drawn frame.
    run(90, 34)
    expect(frames).toHaveLength(0)
    vi.advanceTimersByTime(600)
    expect(stops).toEqual(['flash'])
  })

  it('a float buffer the GPU cannot draw into releases the context it took', () => {
    const loseContext = vi.fn()
    const gl = fakeGl({
      calls: { getExtension: (name: string) => (name === 'WEBGL_lose_context' ? { loseContext } : null) },
    })
    const canvas = document.createElement('canvas')
    vi.spyOn(canvas, 'getContext').mockImplementation(() => gl as never)
    const form: ShaderProgramForm = {
      ...FORM,
      buffers: [{ id: 0, name: '', float: 16, filter: 'linear', wrap: 'clamp', repeat: 1, once: false }],
    }
    expect(ShaderPlayer.create(canvas, form, { onStop: () => {} })).toBe('unsupported')
    expect(loseContext).toHaveBeenCalledTimes(1)
  })

  it('a shader that changes slowly keeps playing', () => {
    vi.useFakeTimers()
    const { stops, frames, run } = driven(fakeGl({ pixels: sample => Math.floor(sample / 30) % 2 === 0 ? 0 : 255 }))
    run(150)
    vi.advanceTimersByTime(600)
    expect(stops).toEqual([])
    expect(frames).toHaveLength(1)
  })

  it('draws no frame while the scene stands still, and a still form only on a change', () => {
    const { player, frames, run } = driven(fakeGl(), { ...FORM, moves: false })
    run(1)
    expect(frames).toHaveLength(0)
    player.setValues({ x: 0.7 })
    expect(frames).toHaveLength(1)
    run(20)
    player.setStill(true)
    player.setValues({ x: 0.1 })
    expect(frames).toHaveLength(0)
  })

  it('a still form flashing through its values is stopped too', () => {
    vi.useFakeTimers()
    const { player, stops, run } = driven(fakeGl({ pixels: sample => (sample % 2 === 0 ? 0 : 255) }), { ...FORM, moves: false })
    run(1)
    for (let i = 0; i < 40 && stops.length === 0; i++) {
      player.setValues({ x: i % 2 })
      run(2)
    }
    vi.advanceTimersByTime(600)
    expect(stops).toEqual(['flash'])
  })

  it('a once buffer keeps what it wrote through many changes of values', () => {
    let clears = 0
    const once = { id: 0, name: 'table', filter: 'linear' as const, wrap: 'clamp' as const, repeat: 1, once: true, fragment: '#version 300 es\nvoid main() {}' }
    const form: ShaderProgramForm = { ...FORM, moves: false, buffers: [once], passes: [{ kind: 'buffer', buffer: 0 }, { kind: 'picture' }] }
    const { player, run } = driven(fakeGl({ calls: { clear: () => (clears += 1) } }), form)
    run(1)
    clears = 0
    for (let i = 0; i < 70; i++) {
      player.setValues({ x: (i % 10) / 10 })
      run(1)
    }
    expect(clears).toBe(0)
  })

  it('a lost context stops it', () => {
    const { canvas, stops } = driven(fakeGl())
    canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }))
    expect(stops).toEqual(['lost'])
  })
})

describe('the flash guard', () => {
  const cells = 48 * 30
  const grid = (value: number) => new Uint8Array(cells * 4).fill(value)

  it('more than three flashes a second over a large patch is too much; two is not', () => {
    const fast = new FlashGuard(48, 30, 1512, 945)
    let flagged = false
    for (let i = 0; i < 15; i++) flagged ||= fast.feed(grid(i % 2 === 0 ? 0 : 255), i / 15)
    expect(flagged).toBe(true)
    const slow = new FlashGuard(48, 30, 1512, 945)
    flagged = false
    // A swing every four samples: under two flashes a second.
    for (let i = 0; i < 30; i++) flagged ||= slow.feed(grid(Math.floor(i / 4) % 2 === 0 ? 0 : 255), i / 15)
    expect(flagged).toBe(false)
  })

  it('a small flashing spot is not too much', () => {
    const guard = new FlashGuard(48, 30, 1512, 945)
    const cellArea = (1512 / 48) * (945 / 30)
    const spot = Math.floor(FLASH_MAX_AREA / cellArea / 2)
    let flagged = false
    for (let i = 0; i < 15; i++) {
      const frame = grid(0)
      for (let c = 0; c < spot; c++) frame.fill(i % 2 === 0 ? 0 : 255, c * 4, c * 4 + 3)
      flagged ||= guard.feed(frame, i / 15)
    }
    expect(flagged).toBe(false)
  })

  it('a swing between two colors of one lightness counts', () => {
    const guard = new FlashGuard(48, 30, 1512, 945)
    const red = new Uint8Array(cells * 4)
    const green = new Uint8Array(cells * 4)
    for (let c = 0; c < cells; c++) {
      red.set([200, 0, 0, 255], c * 4)
      green.set([0, 90, 0, 255], c * 4)
    }
    let flagged = false
    for (let i = 0; i < 15; i++) flagged ||= guard.feed(i % 2 === 0 ? red : green, i / 15)
    expect(flagged).toBe(true)
  })
})

describe('the pointers', () => {
  it('a press comes as a new pointer after the hover, age 0 on its first frame, and lingers a second once lifted', () => {
    const pointers = new ShaderPointers()
    pointers.move('p1', 0.2, 0.3, false, 0)
    pointers.press('p1', 0.5, 0.5, false, 0.1)
    let feed = pointers.frame(0.2)
    expect(feed.count).toBe(2)
    expect(Array.from(feed.info.slice(4, 8))).toEqual([0, 1, 0, 0])
    expect(Array.from(feed.info.slice(0, 4))).toEqual([0, 0, 0, 0])
    pointers.lift('p1', 0.3)
    feed = pointers.frame(0.5)
    expect(feed.info[5]).toBe(1)
    expect(feed.info[7]).toBeCloseTo(0.2, 5)
    feed = pointers.frame(0.3 + POINTER_LINGER_SECONDS + 0.01)
    expect(feed.count).toBe(1)
  })

  it('keeps four at most, the lifted ones going first', () => {
    const pointers = new ShaderPointers()
    for (let i = 0; i < 6; i++) {
      pointers.press(`p${i}`, i / 10, 0, true, i)
      if (i < 3) pointers.lift(`p${i}`, i + 0.1)
    }
    // p0 and p1 went to make room; p2, lifted, still lingers beside the three held down.
    const feed = pointers.frame(2.5)
    expect(feed.count).toBe(4)
    expect(feed.info[3]).toBeGreaterThan(0)
    expect(Array.from(feed.where.slice(0, 4).map(v => Math.round(v * 10)))).toEqual([2, 0, 2, 0])
    expect([5, 9, 13].map(i => feed.info[i])).toEqual([1, 1, 1])
  })
})
