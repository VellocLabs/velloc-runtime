import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { Tooltip, TooltipTrigger } from '@/components/ui/tooltip'

import type { ScopeMode } from '../browser/runtimeProtocol'
import { NexusTopBar, type NexusTopBarProps } from '../browser/webview/topbar/NexusTopBar'
import { RuntimeCapabilitiesContext } from '../browser/webview/useCan'
import { advertsForScope, queryFor } from './_helpers/capabilityQuery'

// NexusTopBar mounts outside the <TooltipProvider> inside AssistantUiThread, so it wraps its own. This renders it
// with no provider ancestor via react-dom/server and asserts it does not throw.
const BASE: NexusTopBarProps = {
  catalog: null,
  selection: null,
  onSelectModel: () => {},
  onOpenSettings: () => {},
}

function markup(props: Partial<NexusTopBarProps> = {}): string {
  return renderToStaticMarkup(createElement(NexusTopBar, { ...BASE, ...props }))
}

/** The opening tag of the control with `testId`, or '' when it is not rendered. */
function tag(html: string, testId: string): string {
  return new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`).exec(html)?.[0] ?? ''
}

describe('NexusTopBar render', () => {
  // Proves the harness genuinely DETECTS the missing-provider crash, so the
  // topbar test below is not a vacuous pass: a bare <Tooltip> with no
  // TooltipProvider ancestor must throw under renderToStaticMarkup. This is
  // exactly the failure mode the topbar had before its self-provider fix.
  it('a bare <Tooltip> with no provider throws (the crash this guards against)', () => {
    expect(() =>
      renderToStaticMarkup(
        createElement(Tooltip, null, createElement(TooltipTrigger, null, 'x')),
      ),
    ).toThrow(/TooltipProvider/)
  })

  it('a pane toggle carries the attention mark only for the kinds named (F-36)', () => {
    const html = markup({ onTogglePane: () => {}, paneAttention: new Set(['diff']) })
    expect(html).toContain('data-testid="topbar-pane-diff-attention"')
    expect(html).not.toContain('data-testid="topbar-pane-files-attention"')
    expect(html).not.toContain('data-testid="topbar-more-panes-attention"')
    expect(markup({ onTogglePane: () => {} })).not.toContain('-attention"')
  })

  // The Side chats pane has no toggle of its own in the bar: it is a row of
  // the More menu, so its attention mark sits on the More button (F-36).
  it('the Side chats pane is reached from the More menu, whose button carries its attention mark', () => {
    const html = markup({ onTogglePane: () => {}, paneAttention: new Set(['sidechat']) })
    expect(html).not.toContain('topbar-pane-sidechat')
    expect(html).toContain('data-testid="topbar-more-panes-attention"')
    expect(markup({ onTogglePane: () => {} })).not.toContain('topbar-pane-sidechat')
    // A session that does not offer the pane has nothing to mark.
    expect(
      markup({ onTogglePane: () => {}, paneKinds: ['diff'], paneAttention: new Set(['sidechat']) }),
    ).not.toContain('topbar-more-panes-attention')
  })

  it('renders standalone (no TooltipProvider ancestor) without throwing', () => {
    expect(() =>
      markup({ sidebarCollapsed: false, onToggleSidebar: () => {}, onTogglePane: () => {} }),
    ).not.toThrow()
  })

  // A teammate keeps the model its lead spawned it on: a pick made on its tab
  // moved four teammates of one run onto the lead's model (and could move a
  // trusted child onto an untrusted relay). The picker is read-only there,
  // and says why.
  it('the model picker is read-only on a teammate tab, and says why', () => {
    const teammate = tag(markup({ activeSessionId: 'teammate-lead-1-worker-a-1789000000000' }), 'nexus-model-picker-trigger')
    expect(teammate).toContain('disabled=""')
    expect(teammate).toContain('title="A teammate keeps the model it was started with.')

    const lead = tag(markup({ activeSessionId: 'lead-1' }), 'nexus-model-picker-trigger')
    expect(lead).not.toContain('disabled=""')
    expect(lead).not.toContain('title=')
  })

  it('the Settings button shows a gear, not the kebab of the More menu', () => {
    const html = markup({ onTogglePane: () => {} })
    const button = (testId: string) =>
      new RegExp(`<button[^>]*data-testid="${testId}"[\\s\\S]*?</button>`).exec(html)?.[0] ?? ''
    expect(button('topbar-settings')).toContain('lucide-settings')
    expect(button('topbar-settings')).not.toContain('lucide-ellipsis-vertical')
    expect(button('topbar-more-panes')).toContain('lucide-ellipsis-vertical')
  })

  it('the sidebar toggle sits in the left group, right after the model picker', () => {
    const html = markup({ sidebarCollapsed: false, onToggleSidebar: () => {}, onTogglePane: () => {} })
    const right = html.indexOf('data-testid="topbar-right-group"')
    const toggle = html.indexOf('data-testid="topbar-sidebar-toggle"')
    const settings = html.indexOf('data-testid="topbar-settings"')
    expect(toggle).toBeGreaterThan(settings)
    expect(toggle).toBeLessThan(right)
    // Nothing but the model picker stands between the settings button and the toggle.
    expect(html.slice(settings, toggle).match(/<button/g)?.length).toBe(2)
  })

  it('in a CLI session keeps the left group and puts an inert session-kind chip where the model picker sits (F-34)', () => {
    // What the shell passes while a CLI session is active: the session's
    // kind instead of a model, no rail, and two panes.
    const html = markup({
      sessionKindLabel: 'Example CLI',
      sidebarCollapsed: false,
      onToggleSidebar: () => {},
      onTogglePane: () => {},
      paneKinds: ['browser', 'terminal'],
      openPanes: ['terminal'],
      hasModPanes: true,
      importSources: [{ source: 'codex', label: 'Example' }],
      onOpenImport: () => {},
      searchSlot: createElement('span', { 'data-testid': 'search-slot' }),
    })
    const buttons = [...html.matchAll(/<button[^>]*data-testid="([^"]+)"/g)].map(match => match[1])
    expect(buttons).toEqual([
      'topbar-settings',
      'topbar-sidebar-toggle',
      'topbar-import-codex',
      'topbar-pane-terminal',
      'topbar-pane-browser',
      'topbar-more-panes',
    ])
    expect(tag(html, 'topbar-pane-terminal')).toContain('aria-pressed="true"')
    expect(html).not.toContain('nexus-model-picker-trigger')
    expect(html).toContain('data-testid="search-slot"')
    // The chip stands between Settings and the sidebar toggle, is no control, and names the session's kind.
    const chip = /<div[^>]*data-testid="topbar-session-kind"[\s\S]*?<\/div>/.exec(html)?.[0] ?? ''
    expect(chip).toContain('Example CLI')
    expect(chip).not.toMatch(/<button|tabindex|role=/)
    expect(chip).toContain('aria-description=')
    const at = (testId: string) => html.indexOf(`data-testid="${testId}"`)
    expect(at('topbar-session-kind')).toBeGreaterThan(at('topbar-settings'))
    expect(at('topbar-session-kind')).toBeLessThan(at('topbar-sidebar-toggle'))
  })

  describe('the right column', () => {
    it('holds the session rail toggle, a divider, the pane toggles and the More menu, in that order', () => {
      const html = markup({
        sidebarCollapsed: false,
        onToggleSidebar: () => {},
        onTogglePane: () => {},
        sessionOverview: { shown: true, onToggle: () => {} },
      })
      const group = /<div[^>]*data-testid="topbar-right-group"[\s\S]*$/.exec(html)?.[0] ?? ''
      const order = [
        'topbar-session-rail',
        'topbar-session-rail-divider',
        'topbar-pane-terminal',
        'topbar-pane-diff',
        'topbar-pane-browser',
        'topbar-pane-files',
        'topbar-more-panes',
      ].map(id => group.indexOf(`data-testid="${id}"`))
      expect(order.every(index => index >= 0)).toBe(true)
      expect([...order].sort((a, b) => a - b)).toEqual(order)
      expect(group).not.toContain('topbar-sidebar-toggle')
      // The retired controls are gone.
      for (const id of ['topbar-background-tasks', 'topbar-session-cards', 'topbar-open-browser-window']) {
        expect(html).not.toContain(id)
      }
    })

    it('the session rail toggle is pressed exactly when the card stack is shown', () => {
      const shown = tag(markup({ sessionOverview: { shown: true, onToggle: () => {} } }), 'topbar-session-rail')
      expect(shown).toContain('aria-pressed="true"')
      expect(shown).toContain('aria-label="Hide Session rail"')
      const hidden = tag(markup({ sessionOverview: { shown: false, onToggle: () => {} } }), 'topbar-session-rail')
      expect(hidden).toContain('aria-pressed="false"')
      expect(hidden).toContain('aria-label="Show Session rail"')
    })

    it('a terminal and a files toggle follow the layout like any pane', () => {
      for (const kind of ['terminal', 'files'] as const) {
        expect(tag(markup({ onTogglePane: () => {} }), `topbar-pane-${kind}`)).toContain('aria-pressed="false"')
        expect(tag(markup({ onTogglePane: () => {}, openPanes: [kind] }), `topbar-pane-${kind}`)).toContain(
          'aria-pressed="true"',
        )
      }
    })

    it('renders no pane toggle and no More menu on a host without panes', () => {
      const html = markup({ sidebarCollapsed: false, onToggleSidebar: () => {} })
      expect(html).toContain('topbar-sidebar-toggle')
      expect(html).not.toContain('topbar-pane-diff')
      expect(html).not.toContain('topbar-more-panes')
    })

    it('a pane toggle is pressed exactly when its pane is in the layout, with the matching label', () => {
      const closed = tag(markup({ onTogglePane: () => {}, openPanes: ['tasks'] }), 'topbar-pane-diff')
      expect(closed).toContain('aria-pressed="false"')
      expect(closed).toContain('aria-label="Show Diff"')
      const open = tag(markup({ onTogglePane: () => {}, openPanes: ['tasks', 'diff'] }), 'topbar-pane-diff')
      expect(open).toContain('aria-pressed="true"')
      expect(open).toContain('aria-label="Hide Diff"')
    })

    // The browser is a pane of the layout: its toggle is pressed exactly when
    // the pane is in the tree, whatever the session's tab count (the shell
    // decides what a press does: close, open, or create the first tab).
    it('the browser toggle follows the layout like any pane', () => {
      const closed = tag(markup({ onTogglePane: () => {}, openPanes: ['diff'] }), 'topbar-pane-browser')
      expect(closed).toContain('aria-pressed="false"')
      expect(closed).toContain('aria-label="Show Browser"')
      const open = tag(markup({ onTogglePane: () => {}, openPanes: ['browser'] }), 'topbar-pane-browser')
      expect(open).toContain('aria-pressed="true"')
      expect(open).toContain('aria-label="Hide Browser"')
      expect(markup({ onTogglePane: () => {} })).toContain('topbar-pane-browser')
    })

    it('the running-task badge sits on the More button', () => {
      const html = markup({ onTogglePane: () => {}, backgroundTaskCount: 3 })
      const more = /<button[^>]*data-testid="topbar-more-panes"[\s\S]*?<\/button>/.exec(html)?.[0] ?? ''
      expect(more).toContain('data-testid="topbar-running-tasks"')
      expect(more).toContain('>3<')
      expect(markup({ onTogglePane: () => {}, backgroundTaskCount: 0 })).not.toContain('topbar-running-tasks')
    })
  })

  // The browser pane shows THIS window's native tab view and its toggle
  // creates a session tab in this window (`ui.openSessionTab`, `full`). A
  // scoped client has no tab counts and no native view, so the button is not
  // rendered without the route. The grants come from the real scope tables.
  describe('the browser toggle follows the grant', () => {
    const wired: NexusTopBarProps = {
      ...BASE,
      onTogglePane: () => {},
    }
    const markupFor = (mode: ScopeMode) =>
      renderToStaticMarkup(
        createElement(
          RuntimeCapabilitiesContext.Provider,
          { value: queryFor(advertsForScope(mode)) },
          createElement(NexusTopBar, wired),
        ),
      )

    it('renders for a full grant', () => {
      expect(markupFor('full')).toContain('data-testid="topbar-pane-browser"')
    })

    it.each<ScopeMode>(['manager', 'control', 'observe'])(
      'is not rendered for a %s grant',
      mode => {
        const html = markupFor(mode)
        expect(html).not.toContain('data-testid="topbar-pane-browser"')
        // The rest of the bar is still there.
        expect(html).toContain('data-slot="nexus-topbar"')
        expect(html).toContain('data-testid="topbar-pane-diff"')
      },
    )
  })

  // A terminal runs programs on the host as the person (`terminal.create`,
  // `manager`): the desktop and a device the person paired as their own see
  // the toggle; a lesser grant does not, and neither does a host that
  // reports no pseudoconsole.
  describe('the terminal toggle follows the grant and the host', () => {
    const markupFor = (mode: ScopeMode, props: Partial<NexusTopBarProps> = {}) =>
      renderToStaticMarkup(
        createElement(
          RuntimeCapabilitiesContext.Provider,
          { value: queryFor(advertsForScope(mode)) },
          createElement(NexusTopBar, { ...BASE, onTogglePane: () => {}, ...props }),
        ),
      )

    it.each<ScopeMode>(['full', 'manager'])('renders for a %s grant on a host with terminals', mode => {
      expect(markupFor(mode)).toContain('data-testid="topbar-pane-terminal"')
      expect(markupFor(mode, { terminalAvailable: true })).toContain('data-testid="topbar-pane-terminal"')
    })

    it.each<ScopeMode>(['control', 'observe'])('is not rendered for a %s grant', mode => {
      const html = markupFor(mode)
      expect(html).not.toContain('data-testid="topbar-pane-terminal"')
      expect(html).toContain('data-testid="topbar-pane-diff"')
    })

    it('is not rendered when the host reports no pseudoconsole', () => {
      const html = markupFor('full', { terminalAvailable: false })
      expect(html).not.toContain('data-testid="topbar-pane-terminal"')
      expect(html).toContain('data-testid="topbar-pane-diff"')
    })
  })
})
