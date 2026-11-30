/**
 * Contract: what a command typed at a shell prompt has printed so far (F-31),
 * read from a terminal screen. `startLine` is the buffer line the prompt sat
 * on when the command was typed and `prompt` that logical line's text up to
 * the cursor. The output is every line below the typed command (its wrapped
 * tail skipped), wrapped rows joined, trailing blank lines dropped, at most
 * `maxLines` of the last lines kept. The command is over once the text that
 * ends at the cursor is `prompt` again, read across as many rows above the
 * cursor as the prompt needs: a prompt the screen wrapped, or the console
 * broke onto new rows, still counts. Those prompt rows are not output.
 */

/** The part of an xterm buffer the capture reads. */
export type CaptureBuffer = {
  readonly baseY: number
  readonly cursorY: number
  readonly cursorX: number
  readonly length: number
  getLine(y: number):
    | {
        readonly isWrapped: boolean
        readonly length: number
        translateToString(trimRight?: boolean, start?: number, end?: number): string
        getCell(x: number): { getChars(): string; getWidth(): number } | undefined
      }
    | undefined
}

export type CommandCapture = {
  output: string
  truncated: boolean
  /** The shell printed `prompt` again: the command finished. */
  promptBack: boolean
}

/**
 * Row `y` whole, as it reads when joined to the row below: without the blank
 * edge cell left when a wide character wrapped onto that row.
 */
function rowText(buffer: CaptureBuffer, y: number): string {
  const line = buffer.getLine(y)
  if (!line) return ''
  const text = line.translateToString(false)
  const below = buffer.getLine(y + 1)
  const edge = line.getCell(line.length - 1)
  const padded =
    below?.isWrapped === true &&
    edge?.getWidth() === 1 &&
    edge.getChars() === '' &&
    below.getCell(0)?.getWidth() === 2
  return padded ? text.slice(0, -1) : text
}

/**
 * The text ending at the cursor and the row it starts on, taking whole rows
 * above the cursor's row while `more(text, y)` holds and `y` is above 0.
 */
function textToCursor(
  buffer: CaptureBuffer,
  more: (text: string, y: number) => boolean,
): { text: string; y: number } {
  let y = buffer.baseY + buffer.cursorY
  let text = buffer.getLine(y)?.translateToString(false, 0, buffer.cursorX) ?? ''
  while (y > 0 && more(text, y)) {
    y -= 1
    text = rowText(buffer, y) + text
  }
  return { text, y }
}

/** The cursor's logical line up to the cursor, its wrapped rows joined: what a prompt check compares. */
export function promptAtCursor(buffer: CaptureBuffer): string {
  return textToCursor(buffer, (_, y) => buffer.getLine(y)?.isWrapped === true).text
}

/**
 * The first row of `prompt` when the text ending at the cursor, taken over
 * whole rows no higher than `top`, is exactly `prompt`; otherwise -1.
 */
function promptRow(buffer: CaptureBuffer, prompt: string, top: number): number {
  const { text, y } = textToCursor(buffer, (text, y) => text.length < prompt.length && y > top)
  return text === prompt ? y : -1
}

export function captureCommandOutput(
  buffer: CaptureBuffer,
  startLine: number,
  prompt: string,
  maxLines: number,
): CommandCapture {
  const cursorLine = buffer.baseY + buffer.cursorY
  let first = startLine + 1
  while (first <= cursorLine && buffer.getLine(first)?.isWrapped) first += 1
  const promptTop = prompt.trim().length > 0 && cursorLine >= first ? promptRow(buffer, prompt, first) : -1
  const promptBack = promptTop >= 0
  const last = Math.min(promptBack ? promptTop - 1 : cursorLine, buffer.length - 1)

  const lines: string[] = []
  for (let y = first; y <= last; y += 1) {
    const line = buffer.getLine(y)
    if (!line) continue
    // A row continued on the next one keeps its trailing spaces: they are text, not padding.
    const continued = buffer.getLine(y + 1)?.isWrapped === true
    const text = continued ? line.translateToString(false) : line.translateToString(true).trimEnd()
    if (line.isWrapped && lines.length > 0) lines[lines.length - 1] += text
    else lines.push(text)
  }
  while (lines.length > 0 && lines[lines.length - 1]!.trim() === '') lines.pop()
  const truncated = lines.length > maxLines
  const kept = truncated ? lines.slice(lines.length - maxLines) : lines
  return { output: kept.join('\n'), truncated, promptBack }
}
