import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

// The client's SQLite is built without these, while the SQLite that unit tests run on has them all: a query that uses one
// passes its own test and is refused in the app.
const MISSING: Array<{ feature: string; pattern: RegExp; example: string }> = [
  { feature: 'window function', pattern: /\bOVER\s*\(|\bWINDOW\s+\w+\s+AS\b/i, example: 'SELECT COUNT(*) OVER () AS n FROM t' },
  { feature: 'FILTER on an aggregate', pattern: /\bFILTER\s*\(\s*WHERE\b/i, example: 'SELECT SUM(a) FILTER (WHERE b) FROM t' },
  { feature: 'upsert', pattern: /\bON\s+CONFLICT\b[^;]*?\bDO\s+(UPDATE|NOTHING)\b/i, example: 'INSERT INTO t VALUES (?) ON CONFLICT (a) DO UPDATE SET b = 1' },
  { feature: 'JSON function or operator', pattern: /\bjsonb?(_\w+)?\s*\(|->>?/i, example: 'SELECT json_extract(a, ?) FROM t' },
  {
    feature: 'math function',
    pattern: /\b(a?(cos|sin|tan)h?|atan2|ceil(ing)?|degrees|exp|floor|ln|log(2|10)?|mod|pi|pow(er)?|radians|sqrt|trunc)\s*\(/i,
    example: 'SELECT floor(a) FROM t',
  },
  { feature: 'virtual table module', pattern: /\bUSING\s+(fts\d|rtree\w*|geopoly|dbstat)\b/i, example: 'CREATE VIRTUAL TABLE t USING fts5(a)' },
  { feature: 'EXPLAIN, ANALYZE or REINDEX', pattern: /^\s*(EXPLAIN|ANALYZE|REINDEX)\b/i, example: 'ANALYZE' },
  { feature: 'introspection pragma', pattern: /\bPRAGMA\s+(function|module|pragma)_list\b|\bcompile_options\b/i, example: 'PRAGMA function_list' },
]

const SQL = /\b(SELECT\s[\s\S]*\sFROM|INSERT\s+(OR\s+\w+\s+)?INTO|DELETE\s+FROM|CREATE\s+(VIRTUAL\s+)?TABLE|CREATE\s+(UNIQUE\s+)?INDEX|ALTER\s+TABLE|PRAGMA\s+\w+)\b/

const SRC = resolve(__dirname, '..')

/** Every string and template of a source file, each substitution as a space. */
function textsOf(path: string, source: string): string[] {
  const texts: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node)) texts.push(node.text)
    else if (ts.isTemplateExpression(node)) texts.push([node.head.text, ...node.templateSpans.map(span => span.literal.text)].join(' '))
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile(path, source, ts.ScriptTarget.Latest, false, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS))
  return texts
}

const missingIn = (text: string): string[] => MISSING.filter(({ pattern }) => pattern.test(text)).map(({ feature }) => feature)

describe('SQL sent to the client', () => {
  it('uses nothing the client\u2019s SQLite is built without', () => {
    const withSql: string[] = []
    const found: string[] = []
    for (const entry of readdirSync(SRC, { recursive: true, encoding: 'utf8' })) {
      const name = entry.replace(/\\/g, '/')
      if (!/\.tsx?$/.test(name) || name.includes('__tests__/')) continue
      const source = readFileSync(join(SRC, entry), 'utf8')
      if (!SQL.test(source)) continue
      const texts = textsOf(name, source)
      if (!texts.some(text => SQL.test(text))) continue
      withSql.push(name)
      for (const text of texts) for (const feature of missingIn(text)) found.push(`${name}: ${feature}: ${text.trim().slice(0, 120)}`)
    }
    expect(found).toEqual([])
    // The files that hold SQL are found by what they hold; these are among them.
    expect(withSql).toEqual(expect.arrayContaining([
      'browser/storage/SqliteSessionMetaStore.ts',
      'browser/uiState/uiStateStore.ts',
      'models/usage/requestLogInsights.ts',
      'models/usage/requestLogSchema.ts',
      'sessions/fileSnapshots/snapshotStore.ts',
    ]))
  })

  it('is told apart from SQL the client refuses, also when only a part of a query is in one text', () => {
    for (const { feature, example } of MISSING) expect(missingIn(example), example).toEqual([feature])
    expect(textsOf('a.ts', 'const q = `TOTAL(g.s${i}) OVER () AS t${i}`').flatMap(missingIn)).toEqual(['window function'])
    expect(missingIn('SELECT COUNT(*) AS over_all, json FROM t WHERE a = ? ORDER BY b')).toEqual([])
  })
})
