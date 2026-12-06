import {describe, expect, it} from 'vitest'

import {isToolAllowedInPlanMode} from '../permissions/planMode'

const plan = {cwd: 'C:\\proj', path: 'C:\\proj\\.velloc\\plans\\s1.md'}
const scratch = 'C:\\temp\\velloc\\s\\123456789012\\scratchpad'
const write = {name: 'Write', readsOnly: () => false}
const edit = {name: 'Edit', readsOnly: () => false}
const shell = {name: 'Bash', readsOnly: () => false}

describe('plan mode and the session scratchpad', () => {
  it('admits Write and Edit inside the scratchpad', () => {
    expect(isToolAllowedInPlanMode(write, {file_path: `${scratch}\\a.txt`}, plan, scratch)).toBe(true)
    expect(isToolAllowedInPlanMode(edit, {file_path: `${scratch}\\sub\\a.txt`}, plan, scratch)).toBe(true)
    expect(isToolAllowedInPlanMode(edit, {file_path: 'C:/temp/velloc/s/123456789012/scratchpad/a.txt'}, plan, scratch)).toBe(true)
  })

  it('still refuses a write outside the plan file and the scratchpad', () => {
    expect(isToolAllowedInPlanMode(write, {file_path: 'C:\\proj\\src\\a.ts'}, plan, scratch)).toBe(false)
    expect(isToolAllowedInPlanMode(write, {file_path: 'C:\\temp\\velloc\\s\\123456789013\\scratchpad\\a.txt'}, plan, scratch)).toBe(false)
    expect(isToolAllowedInPlanMode(write, {file_path: `${scratch}\\..\\..\\evil.txt`}, plan, scratch)).toBe(false)
  })

  it('keeps the plan file carve-out and refuses shell commands', () => {
    expect(isToolAllowedInPlanMode(write, {file_path: plan.path}, plan, scratch)).toBe(true)
    expect(isToolAllowedInPlanMode(shell, {command: 'echo hi'}, plan, scratch)).toBe(false)
  })

  it('without a resolved scratchpad nothing widens', () => {
    expect(isToolAllowedInPlanMode(write, {file_path: `${scratch}\\a.txt`}, plan)).toBe(false)
  })
})
