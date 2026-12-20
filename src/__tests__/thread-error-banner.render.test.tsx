// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { ThreadErrorBanner } from '../browser/webview/ThreadErrorBanner'
import { THREAD_MAX_WIDTH } from '../components/assistant-ui/thread'

vi.mock('../browser/webview/i18n', () => ({
  useT: () => (key: string) => key,
}))

afterEach(() => cleanup())

describe('ThreadErrorBanner', () => {
  it('sits in the conversation column width', () => {
    const { getByRole } = render(
      <ThreadErrorBanner errorKey="runtime:a" message="boom" detail={null} />,
    )
    expect((getByRole('alert').parentElement as HTMLElement).style.maxWidth).toBe(THREAD_MAX_WIDTH)
  })

  it('hides on dismiss and shows again for a different error', () => {
    const { queryByRole, getByTestId, rerender } = render(
      <ThreadErrorBanner errorKey="runtime:a" message="boom" detail={null} />,
    )
    expect(getByTestId('thread-error-dismiss').getAttribute('aria-label')).toBe('thread.errorBanner.dismiss')
    fireEvent.click(getByTestId('thread-error-dismiss'))
    expect(queryByRole('alert')).toBeNull()
    rerender(<ThreadErrorBanner errorKey="runtime:a" message="boom" detail={null} />)
    expect(queryByRole('alert')).toBeNull()
    rerender(<ThreadErrorBanner errorKey="runtime:b" message="other" detail={null} />)
    expect(queryByRole('alert')?.textContent).toContain('other')
  })
})
