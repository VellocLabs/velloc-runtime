/**
 * Contract: how many input tokens a document in a shared request is taken for
 * before the provider has counted (F-47). Text counts by its size. Providers
 * read a PDF page by page, as text and as a picture, so one counts for the
 * pages found in it, and for no less than a small part of its size, which is
 * mostly pictures and fonts. One that shows no page has them packed into a
 * stream, where little can stand for much, and counts for more of its size.
 *
 * Security: the document is another person's. Looking for its pages takes time
 * in proportion to its size, whatever is in it.
 */
const TOKENS_MIN = 2_000
const PAGE_TOKENS = 3_000
/** Base64 characters: three bytes of text in any language, as text is counted. */
const TEXT_CHARACTERS_PER_TOKEN = 4
const PDF_CHARACTERS_PER_TOKEN = 16
const PACKED_PDF_CHARACTERS_PER_TOKEN = 8
/** How far from its name the count of a page tree is looked for, and in how many trees. */
const TREE_REACH = 2_000
const TREES_MAX = 500

/** The PDF's own bytes as Latin-1 text; empty when it is none. */
function decoded(data: string): string {
  try {
    return atob(data)
  } catch {
    return ''
  }
}

/** The pages that can be seen: those named one by one, or as many as a page tree says it has. */
function pagesOf(pdf: string): number {
  let named = 0
  let trees = 0
  let counted = 0
  for (const { 0: text, 1: plural, index } of pdf.matchAll(/\/Type\s*\/Page(s?)(?![A-Za-z])/g)) {
    if (!plural) named += 1
    else if ((trees += 1) <= TREES_MAX) {
      const end = index + text.length
      const before = pdf.slice(Math.max(0, index - TREE_REACH), index)
      const after = pdf.slice(end, end + TREE_REACH)
      // Of the same dictionary only.
      const around = `${before.slice(before.lastIndexOf('>') + 1)} ${after.split('>', 1)[0]}`
      for (const [, count] of around.matchAll(/\/Count\s+(\d{1,6})/g)) counted = Math.max(counted, Number(count))
    }
  }
  return Math.max(named, counted)
}

export function documentTokens(data: string, mimeType: string): number {
  const bySize = (perToken: number): number => Math.max(TOKENS_MIN, Math.ceil(data.length / perToken))
  if (mimeType !== 'application/pdf') return bySize(TEXT_CHARACTERS_PER_TOKEN)
  const pages = pagesOf(decoded(data))
  return pages > 0 ? Math.max(pages * PAGE_TOKENS, bySize(PDF_CHARACTERS_PER_TOKEN)) : bySize(PACKED_PDF_CHARACTERS_PER_TOKEN)
}
