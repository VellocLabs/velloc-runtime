import { expect, it } from 'vitest'

import { firstName } from '../../../browser/webview/modelSharing/proposedName'

it.each<[Array<string | null | undefined>, string]>([
  [['Ada', 'Ada Lovelace'], 'Ada'],
  [[' ', null, undefined, ' ada77 '], 'ada77'],
  [['\u202Eada', 'Ada'], 'Ada'],
  [['x'.repeat(50)], 'x'.repeat(40)],
  [[], ''],
])('proposes the first name that can be shown: %j', (names, name) => {
  expect(firstName(names)).toBe(name)
})
