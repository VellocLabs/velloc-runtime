/**
 * What a voice conversation (F-24) hears while it reads a reply aloud, told
 * by its words: the reading coming back through the microphone, or the person.
 * The second line behind the browser's echo cancellation.
 */

// The share of what was heard found in what was being read that makes it an echo.
const ECHO_OVERLAP = 0.6

// How many words in a row that are not the reading's, inside its echo, are
// the person's: fewer may be the echo misheard. A character counts as a word
// in a script written without spaces.
const OWN_WORDS_RUN = 2
const OWN_CHARACTERS_RUN = 3
// A word this long inside one of the reading's is the reading's: the
// recognizer splits joined names (`voiceCall` is heard as "voice call").
const PART_WORD = 3

// More words than this made of the reading's are its echo even just after it
// ended; fewer may be the person's answer in its words ("the blue one"). Two
// characters count as a word in a script written without spaces.
const ANSWER_WORDS = 3

// Letters and digits only, lower case: what echo matching compares.
export function bare(text: string): string {
  return text.toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
}

/**
 * Whether `heard` is the reading coming back through the microphone: most of
 * its letter pairs are in what was being read.
 */
export function isReadingEcho(heard: string, read: string): boolean {
  const said = bare(heard)
  const source = bare(read)
  if (!said || !source) return false
  if (said.length === 1) return source.includes(said)
  let found = 0
  for (let i = 0; i + 1 < said.length; i += 1) {
    if (source.includes(said.slice(i, i + 2))) found += 1
  }
  return found / (said.length - 1) >= ECHO_OVERLAP
}

// A character of a script written without spaces, or a whole word of any other.
const HEARD_UNIT =
  /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]|[^\P{L}\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]+|\p{N}+/gu
const UNSPACED_UNIT = /^[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]$/

/**
 * How many of the words in `heard` are the person's own, said over the
 * reading `read` and recognised together with its echo: those in runs of
 * words the reading does not have. 0 when it is all echo.
 */
export function wordsOverReading(heard: string, read: string): number {
  const units = heard.toLocaleLowerCase().match(HEARD_UNIT) ?? []
  const source = read.toLocaleLowerCase().match(HEARD_UNIT) ?? []
  const words = new Set<string>(source)
  const isRead = (word: string) =>
    words.has(word) || (word.length >= PART_WORD && source.some(other => other.includes(word)))
  const pairs = new Set(source.slice(1).map((unit, i) => `${source[i]} ${unit}`))
  const paired = (i: number) => i >= 0 && i + 1 < units.length && pairs.has(`${units[i]} ${units[i + 1]}`)
  let own = 0
  let run = 0
  let characters = 0
  const closeRun = () => {
    if (run >= (characters === run ? OWN_CHARACTERS_RUN : OWN_WORDS_RUN)) own += run
    run = 0
    characters = 0
  }
  units.forEach((unit, i) => {
    const unspaced = UNSPACED_UNIT.test(unit)
    // One character is in too many words to tell: a neighbour must match too.
    if (unspaced ? paired(i - 1) || paired(i) : isRead(unit)) {
      closeRun()
      return
    }
    run += 1
    if (unspaced) characters += 1
  })
  closeRun()
  return own
}

/**
 * Whether `heard` is the reading `read` misheard: a phrase in a script written
 * without spaces with no word of the person's, and longer than one of theirs.
 */
export function isMisheardReading(heard: string, read: string): boolean {
  const units = heard.match(HEARD_UNIT) ?? []
  return (
    units.length > OWN_CHARACTERS_RUN &&
    units.every(unit => UNSPACED_UNIT.test(unit)) &&
    wordsOverReading(heard, read) === 0
  )
}

/** Whether `heard` is longer than an answer given in the reading's own words. */
export function longerThanAnswer(heard: string): boolean {
  const units = heard.match(HEARD_UNIT) ?? []
  return units.reduce((words, unit) => words + (UNSPACED_UNIT.test(unit) ? 0.5 : 1), 0) > ANSWER_WORDS
}
