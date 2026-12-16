import { describe, expect, it, vi } from 'vitest'
import { ComposerHintBoard, HINT_MAX_REST_TURNS, HINT_REST_AFTER_UNUSED } from '../composerHint/hintBoard'

// The composer hint board (F-46): one shown hint per session, change
// notices, and the rest a session takes after hints nobody used.

describe('composer hint board', () => {
  it('shows one hint per session and tells listeners once per change', () => {
    const board = new ComposerHintBoard()
    const seen = vi.fn()
    board.onChange(seen)
    expect(board.read('s1')).toBeNull()
    board.show('s1', 'run the tests')
    board.show('s1', 'run the tests')
    board.show('s2', 'commit it')
    expect(board.read('s1')).toBe('run the tests')
    expect(board.read('s2')).toBe('commit it')
    expect(seen.mock.calls).toEqual([['s1'], ['s2']])
    board.clear('s1')
    board.clear('s1')
    board.clear('never-seen')
    expect(board.read('s1')).toBeNull()
    expect(seen).toHaveBeenCalledTimes(3)
  })

  it('a removed listener hears nothing more', () => {
    const board = new ComposerHintBoard()
    const seen = vi.fn()
    const off = board.onChange(seen)
    off()
    board.show('s1', 'run the tests')
    expect(seen).not.toHaveBeenCalled()
  })

  it('takes the hint down when the person writes, used or not', () => {
    const board = new ComposerHintBoard()
    board.show('s1', 'run the tests')
    board.personWrote('s1', 'run the tests and show the log')
    expect(board.read('s1')).toBeNull()
    board.show('s1', 'commit it')
    board.personWrote('s1', 'something else')
    expect(board.read('s1')).toBeNull()
    expect(board.takeTurn('s1')).toBe(true)
  })

  it('rests after three unused hints in a row, longer each time, up to the cap', () => {
    const board = new ComposerHintBoard()
    const ignore = () => {
      board.show('s1', 'run the tests')
      board.personWrote('s1', 'no')
    }
    const restTurns = () => {
      let turns = 0
      while (!board.takeTurn('s1')) turns += 1
      return turns
    }
    for (let i = 0; i < HINT_REST_AFTER_UNUSED - 1; i += 1) ignore()
    expect(restTurns()).toBe(0)
    ignore()
    expect(restTurns()).toBe(2)
    ignore()
    expect(restTurns()).toBe(4)
    ignore()
    expect(restTurns()).toBe(8)
    ignore()
    expect(restTurns()).toBe(HINT_MAX_REST_TURNS)
  })

  it('a used hint ends the run of unused ones', () => {
    const board = new ComposerHintBoard()
    for (let i = 0; i < HINT_REST_AFTER_UNUSED - 1; i += 1) {
      board.show('s1', 'run the tests')
      board.personWrote('s1', 'no')
    }
    board.show('s1', 'commit it')
    board.personWrote('s1', 'commit it')
    board.show('s1', 'push it')
    board.personWrote('s1', { not: 'text' })
    expect(board.takeTurn('s1')).toBe(true)
  })

  it('a message with no hint shown counts for nothing', () => {
    const board = new ComposerHintBoard()
    for (let i = 0; i < 10; i += 1) board.personWrote('s1', 'hello')
    expect(board.takeTurn('s1')).toBe(true)
  })

  it('forgets a session without a notice', () => {
    const board = new ComposerHintBoard()
    board.show('s1', 'run the tests')
    const seen = vi.fn()
    board.onChange(seen)
    board.forget('s1')
    expect(board.read('s1')).toBeNull()
    expect(seen).not.toHaveBeenCalled()
  })
})
