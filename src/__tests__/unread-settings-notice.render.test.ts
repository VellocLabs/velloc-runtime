// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { UnreadSettingsProvider } from '../components/assistant-ui/thread-contexts'
import { UnreadSettingsNotice } from '../components/assistant-ui/unread-settings-notice'

// The lines above the composer of a session that started with a settings
// file it could not read: the file, what is wrong, and what follows.

afterEach(() => cleanup())

describe('unread settings notice', () => {
  it('names each file with its cause and says what the session does about it', () => {
    render(
      createElement(
        UnreadSettingsProvider,
        {
          value: [
            { path: '/home/u/.velloc/settings.json', reason: 'malformed' },
            { path: '/work/app/.velloc/settings.json', reason: 'access' },
          ],
        },
        createElement(UnreadSettingsNotice),
      ),
    )

    const notice = screen.getByTestId('unread-settings-notice')
    expect(notice.getAttribute('role')).toBe('status')
    expect(notice.textContent).toContain('/home/u/.velloc/settings.json is not valid JSON.')
    expect(notice.textContent).toContain('/work/app/.velloc/settings.json could not be read: access was denied.')
    expect(notice.textContent?.split('the “Bypass permissions” mode is off').length).toBe(3)
    expect(notice.textContent?.split('every action that is not read-only asks first').length).toBe(3)
  })

  it('says a guarded shell command still runs unasked only when the user file is not among them', () => {
    const show = (files: Array<{ path: string; reason: 'malformed'; user?: true }>) => {
      cleanup()
      render(createElement(UnreadSettingsProvider, { value: files }, createElement(UnreadSettingsNotice)))
      return screen.getByTestId('unread-settings-notice').querySelectorAll('[data-slot="unread-settings-guard"]')
    }
    const lines = show([{ path: '/work/app/.velloc/settings.json', reason: 'malformed' }])
    expect(lines.length).toBe(1)
    expect(lines[0]!.textContent).toContain('runs under the write guard does not ask first')
    expect(show([{ path: '/home/u/.velloc/settings.json', reason: 'malformed', user: true }]).length).toBe(0)
  })

  it('has words for every cause', () => {
    for (const reason of ['access', 'io', 'malformed', 'version', 'unavailable'] as const) {
      render(
        createElement(
          UnreadSettingsProvider,
          { value: [{ path: '/f.json', reason }] },
          createElement(UnreadSettingsNotice),
        ),
      )
      const text = screen.getByTestId('unread-settings-notice').textContent ?? ''
      expect(text).toContain('/f.json')
      expect(text).not.toContain('composer.settingsUnread')
      cleanup()
    }
  })

  it('a cause this page does not know reads as a file that could not be read', () => {
    render(
      createElement(
        UnreadSettingsProvider,
        { value: [{ path: '/f.json', reason: 'locked' as never }] },
        createElement(UnreadSettingsNotice),
      ),
    )
    expect(screen.getByTestId('unread-settings-notice').textContent).toContain('/f.json could not be read')
  })

  it('shows nothing for a session whose settings all read', () => {
    render(createElement(UnreadSettingsProvider, { value: [] }, createElement(UnreadSettingsNotice)))
    expect(screen.queryByTestId('unread-settings-notice')).toBeNull()
  })
})
