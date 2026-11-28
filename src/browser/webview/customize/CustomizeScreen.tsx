import * as React from 'react'
import {
  ArrowLeftIcon,
  BlocksIcon,
  ChevronLeftIcon,
  HomeIcon,
  LibraryIcon,
  PaletteIcon,
  PlusIcon,
  StoreIcon,
  Trash2Icon,
} from 'lucide-react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

import type { WindowDragRect } from '../../bridge/protocol/ui'
import type { RuntimeConnection } from '../../runtimeClient/RuntimeConnection'
import type { ShellChannel } from '../../runtimeClient/shellChannel'
import type { DirectoryPageItem } from '../../../customize/directoryOffer'
import { marketplaceIconUrl } from '../../../customize/listingIcon'
import { useT } from '../i18n'
import { useSettingsBridge } from '../nexusSettingsBridge'
import type { SettingsSectionId } from '../settings/settingsNav'
import { TOP_BAR_HEIGHT_CLASS } from '../topbar/barHeight'
import { useWindowDragRegions } from '../topbar/useWindowDragRegions'
import { WebviewArea } from '../WebviewArea'
import { AddItemDialog } from './AddItemDialog'
import { InstallToasts } from './InstallToasts'
import { DirectoryItemStatus } from './DirectoryItemStatus'
import {
  pluginsAddMarketplace,
  pluginsRemoveMarketplace,
  pluginsSetEnabled,
  pluginsSetLocalEnabled,
  pluginsUninstall,
} from '../settings/clients'
import type { ThemePluginRow } from '../../../mods/themeMods'
import { YoursPane, type YoursTab } from './YoursPane'
import { MarketplaceBrowser } from './MarketplaceBrowser'
import { turnOffThemePlugins } from '../mods/themeLooks'
import { useThemeMods } from '../mods/themeModsView'
import { useCan } from '../useCan'
import { ThemeBrowser } from './ThemeBrowser'
import { AddMarketplaceDialog, RemoveMarketplaceDialog } from './MarketplaceDialogs'
import { useCustomizeTab } from './useCustomizeTab'
import { useMarketplaceList, useMarketplaceShelves } from './useMarketplaceCatalog'
import { useThemeCatalog, type ThemeStanding, type ThemeTarget } from './useThemeCatalog'

export type CustomizeScreenProps = {
  runtimeConnection?: () => Promise<RuntimeConnection>
  /** Where the right column's placeholder publishes its rect. */
  shell: ShellChannel | null
  onClose: () => void
  onOpenSettings: (section: SettingsSectionId) => void
  /** Settings → Plugins, scrolled to the plugin `name`'s row, which flashes. */
  onOpenPluginSettings?: (name: string) => void
  /** Settings → MCP, scrolled to the server `id`'s row, which flashes. */
  onOpenMcpServerSettings?: (id: string) => void
  onDragRegionsChange?: (regions: WindowDragRect[]) => void
  /** A `/plugin marketplace add` typed in a composer: the Add a marketplace dialog opens on it and adds it. */
  marketplaceAddRequest?: { source: string; seq: number } | null
  /** Selects the theme directory; held at mount, and each new `seq` selects it again. */
  themesRequest?: { seq: number } | null
  /** The session a theme look is applied to; null when the window shows none that takes one. */
  themeTarget?: ThemeTarget | null
  /** The target session's published theme; `undefined` while not read yet. */
  themeStanding?: ThemeStanding
}

/**
 * The left list's selection: the directory page, the theme directory, or the marketplaces' start
 * page scrolled to the one last chosen (a new `nonce` scrolls to it again;
 * `flash` marks its title, as after an add).
 */
type Selection =
  | { kind: 'directory' }
  | { kind: 'themes'; focus?: { plugin: string; nonce: number } }
  | { kind: 'yours'; tab: YoursTab; reveal?: { plugin: string; seq: number } }
  | { kind: 'browse'; focus: { name: string; nonce: number; flash: boolean } | null }

const DIRECTORY: Selection = { kind: 'directory' }

/**
 * The Customize screen (F-35): takes the window like Settings does. Left,
 * the directory and the marketplaces added here. Right, the directory page
 * in this window's `customize` utility tab (painted by the native tab view),
 * or those marketplaces' start page. Over the right column the top bar
 * holds the page's Home / Back at its left edge and the page item's status
 * in its centre; the page's own add button opens a confirming dialog.
 */
export function CustomizeScreen({
  runtimeConnection,
  shell,
  onClose,
  onOpenSettings,
  onOpenPluginSettings,
  onOpenMcpServerSettings,
  onDragRegionsChange,
  marketplaceAddRequest = null,
  themesRequest = null,
  themeTarget = null,
  themeStanding,
}: CustomizeScreenProps) {
  const t = useT()
  const headerRef = React.useRef<HTMLElement | null>(null)
  useWindowDragRegions(headerRef, onDragRegionsChange)
  const [selection, setSelection] = React.useState<Selection>(() => (themesRequest ? { kind: 'themes' } : DIRECTORY))
  const takenThemesSeq = React.useRef(themesRequest?.seq ?? null)
  React.useEffect(() => {
    if (!themesRequest || takenThemesSeq.current === themesRequest.seq) return
    takenThemesSeq.current = themesRequest.seq
    setSelection({ kind: 'themes' })
  }, [themesRequest])
  const onDirectory = selection.kind === 'directory'
  const tab = useCustomizeTab(runtimeConnection, onDirectory)
  const bridge = useSettingsBridge()
  const list = useMarketplaceList(bridge)
  const names = React.useMemo(() => (list.marketplaces ?? []).map(m => m.name), [list.marketplaces])
  const shelves = useMarketplaceShelves(bridge, names, tab.describeMarketplace)
  const onYours = selection.kind === 'yours'
  const themes = useThemeCatalog(bridge, runtimeConnection, selection.kind === 'themes' || onYours)
  const themeMods = useThemeMods(onYours ? runtimeConnection : undefined)
  const refreshThemeMods = themeMods.refresh
  React.useEffect(() => {
    // A session may have recorded a theme plugin since the topic was last read.
    if (onYours) refreshThemeMods()
  }, [onYours, refreshThemeMods])
  const canSetSingle = useCan('themeMods', 'setSingle')
  const canTurnOff = useCan('themeMods', 'turnOffAll')
  const canSetPluginEnabled = useCan('plugins', 'setEnabled')
  const canSetLocalEnabled = useCan('plugins', 'setLocalEnabled')
  const canSetEnabled = canSetPluginEnabled && canSetLocalEnabled
  const canUninstall = useCan('plugins', 'uninstall')
  const turnOffThemes = themeMods.turnOffAll
  const forgetApplied = themes.forgetApplied
  const yourThemesActions = React.useMemo(() => {
    const setEnabled = async (row: ThemePluginRow, enabled: boolean): Promise<number | null> => {
      if (!bridge) throw new Error(row.plugin)
      if (row.id.endsWith('@inline')) {
        if (!row.root) throw new Error(row.plugin)
        await pluginsSetLocalEnabled(bridge, row.root, enabled)
      } else {
        await pluginsSetEnabled(bridge, row.id, enabled)
      }
      if (!enabled) return 0
      // Enabling here is always one theme at a time.
      const count = await turnOffThemePlugins(turnOffThemes, row.plugin).catch(() => null)
      if (count) forgetApplied()
      return count
    }
    const uninstall = async (row: ThemePluginRow): Promise<void> => {
      if (!bridge) throw new Error(row.plugin)
      await pluginsUninstall(bridge, row.id)
    }
    return {
      ...(canSetSingle ? { setSingle: themeMods.setSingle } : {}),
      ...(canTurnOff
        ? {
            turnOffAll: async () => {
              const count = await turnOffThemePlugins(turnOffThemes)
              forgetApplied()
              return count
            },
          }
        : {}),
      ...(bridge && canSetEnabled && canTurnOff ? { setEnabled } : {}),
      ...(bridge && canUninstall ? { uninstall } : {}),
    }
  }, [
    bridge,
    canSetSingle,
    canTurnOff,
    canSetEnabled,
    canUninstall,
    themeMods.setSingle,
    turnOffThemes,
    forgetApplied,
  ])
  const revealSeq = React.useRef(0)
  const notices = React.useMemo(() => [...shelves.notices, ...themes.installs], [shelves.notices, themes.installs])
  const dismissNotice = React.useCallback(
    (key: string) => {
      shelves.dismissNotice(key)
      themes.dismissInstall(key)
    },
    [shelves.dismissNotice, themes.dismissInstall],
  )
  const [addingMarket, setAddingMarket] = React.useState(false)
  // The typed request the dialog adds, held until the bridge can take it.
  const [addRequest, setAddRequest] = React.useState<{ source: string; seq: number } | null>(null)
  const takenSeq = React.useRef<number | null>(null)
  React.useEffect(() => {
    if (!marketplaceAddRequest || !bridge || takenSeq.current === marketplaceAddRequest.seq) return
    takenSeq.current = marketplaceAddRequest.seq
    setAddRequest(marketplaceAddRequest)
    setAddingMarket(true)
  }, [marketplaceAddRequest, bridge])
  const [removing, setRemoving] = React.useState<string | null>(null)
  const nonce = React.useRef(0)
  const browse = React.useCallback((name: string | null, flash = false) => {
    nonce.current += 1
    setSelection({ kind: 'browse', focus: name === null ? null : { name, nonce: nonce.current, flash } })
  }, [])
  const showAdded = React.useCallback((name: string) => browse(name, true), [browse])
  const addMarket = React.useCallback(
    async (source: string) => {
      if (!bridge) throw new Error('')
      const result = await pluginsAddMarketplace(bridge, source)
      if (result.status === 'added') await list.reload()
      return result
    },
    [bridge, list],
  )
  const removeMarket = React.useCallback(
    async (name: string) => {
      if (!bridge) throw new Error('')
      await pluginsRemoveMarketplace(bridge, name)
      await list.reload()
    },
    [bridge, list],
  )
  const [answeredSeq, setAnsweredSeq] = React.useState(0)
  const ask = tab.addRequest
  const askedItem =
    onDirectory && ask && ask.seq > answeredSeq && tab.pageItem?.id === ask.itemId ? tab.pageItem : null
  const closeAsk = React.useCallback(() => setAnsweredSeq(seq => Math.max(seq, ask?.seq ?? seq)), [ask])
  const showDirectory = !tab.unavailable && onDirectory
  // The native view paints above the guest; it gives way while a dialog asks.
  const [askingUninstall, setAskingUninstall] = React.useState(false)
  const holdPage = askedItem !== null || addingMarket || removing !== null || (onDirectory && askingUninstall)
  const openInDirectory = (path: string) => {
    setSelection(DIRECTORY)
    tab.openPage(path)
  }
  const managePlugin = (name: string) =>
    onOpenPluginSettings ? onOpenPluginSettings(name) : onOpenSettings('plugins')
  const manageItem = (item: DirectoryPageItem) => {
    const name = item.installedAs
    if (item.kind === 'plugin') {
      if (name) managePlugin(name.split('@')[0]!)
      else onOpenSettings('plugins')
    } else if (name && onOpenMcpServerSettings) onOpenMcpServerSettings(name)
    else onOpenSettings('mcp')
  }

  return (
    <div
      data-testid="nexus-customize"
      className="flex min-h-0 w-full flex-1 flex-col overflow-hidden bg-background"
    >
      {/* Replaces the topbar: the window's drag surface and caption reserve
          while the screen is up. */}
      <header
        ref={headerRef}
        data-testid="customize-header"
        className={cn('flex shrink-0 items-center border-b bg-toolbar', TOP_BAR_HEIGHT_CLASS)}
      >
        <div data-testid="customize-header-start" className="flex w-64 min-w-0 shrink-0 items-center gap-2 px-3">
          <Button
            variant="ghost"
            size="sm"
            data-testid="customize-back"
            data-app-region="no-drag"
            aria-label={t('customize.back')}
            title={t('customize.back')}
            onClick={onClose}
            className="min-w-0 font-semibold text-base text-foreground"
          >
            <ArrowLeftIcon className="size-4" />
            <span data-testid="customize-title" className="truncate">
              {t(
                onDirectory
                  ? 'customize.directory.title'
                  : selection.kind === 'themes'
                    ? 'customize.themes.title'
                    : onYours
                      ? 'customize.yours.title'
                      : 'customize.browse.title',
              )}
            </span>
          </Button>
        </div>
        {/* The centre track keeps one width whatever the item's phase, and
            gives way before the page nav or the caption reserve do. */}
        <div className="grid min-w-0 flex-1 grid-cols-[minmax(max-content,1fr)_minmax(0,44rem)_minmax(max-content,1fr)] items-center gap-3 self-stretch px-2">
          <div data-testid="customize-page-nav" className="flex min-w-0 items-center">
            {showDirectory ? (
              <div
                role="group"
                aria-label={t('customize.page.navAria')}
                data-app-region="no-drag"
                className="flex shrink-0 items-center rounded-md border"
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="rounded-e-none"
                  data-testid="customize-page-home"
                  aria-label={t('customize.page.home')}
                  title={t('customize.page.home')}
                  onClick={tab.goHome}
                >
                  <HomeIcon className="size-4" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="rounded-s-none border-s"
                  data-testid="customize-page-back"
                  aria-label={t('customize.page.back')}
                  title={t('customize.page.back')}
                  disabled={!tab.canGoBack}
                  onClick={tab.goBack}
                >
                  <ChevronLeftIcon className="size-4" />
                </Button>
              </div>
            ) : null}
          </div>
          <div data-testid="customize-center" className="flex min-w-0 items-center justify-center">
            {showDirectory && tab.pageItem ? (
              <DirectoryItemStatus
                item={tab.pageItem}
                onAdd={tab.addPageItem}
                onRemove={tab.removePageItem}
                onManage={manageItem}
                onAskingChange={setAskingUninstall}
              />
            ) : null}
          </div>
          <div className="flex min-w-0 items-center justify-end self-stretch">
            <div
              aria-hidden
              data-testid="customize-caption-inset"
              className="shrink-0 self-stretch"
              style={{ width: 'var(--nexus-caption-inset, 0px)' }}
            />
          </div>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <nav
          aria-label={t('customize.markets.aria')}
          data-testid="customize-markets"
          className="flex w-64 shrink-0 flex-col gap-1 overflow-y-auto border-r p-2"
        >
          <MarketRow
            testId="customize-market-directory"
            selected={onDirectory}
            icon={<BlocksIcon className="size-4" />}
            name={t('customize.directory.title')}
            detail={t('customize.markets.directoryDetail')}
            onSelect={() => setSelection(DIRECTORY)}
          />
          <MarketRow
            testId="customize-market-themes"
            selected={selection.kind === 'themes'}
            icon={<PaletteIcon className="size-4" />}
            name={t('customize.themes.title')}
            detail={t('customize.themes.detail')}
            onSelect={() => setSelection({ kind: 'themes' })}
          />
          <div className="mt-3 flex items-center gap-1 px-2 pb-1">
            <span className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">
              {t('customize.markets.yours')}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="size-6"
              data-testid="customize-market-add-open"
              aria-label={t('customize.addMarket.open')}
              title={t('customize.addMarket.open')}
              disabled={!bridge}
              onClick={() => setAddingMarket(true)}
            >
              <PlusIcon className="size-4" />
            </Button>
          </div>
          {list.marketplaces === null ? (
            <p className="px-2 py-1 text-sm text-muted-foreground">{t('customize.loading')}</p>
          ) : list.marketplaces.length === 0 ? (
            <p data-testid="customize-markets-none" className="px-2 py-1 text-xs text-muted-foreground">
              {t('customize.markets.none')}
            </p>
          ) : (
            list.marketplaces.map(m => (
              <MarketRow
                key={m.name}
                testId="customize-market"
                name={m.name}
                selected={selection.kind === 'browse' && selection.focus?.name === m.name}
                icon={<MarketplaceIcon iconUrl={marketplaceIconUrl(m.source)} />}
                onSelect={() => browse(m.name)}
                onRemove={() => setRemoving(m.name)}
                removeLabel={t('customize.removeMarket.open', { name: m.name })}
              />
            ))
          )}
          {list.failed ? (
            <p role="status" className="px-2 py-1 text-sm text-destructive">
              {t('customize.markets.loadFailed')}
            </p>
          ) : null}
          <div aria-hidden className="mx-2 mt-3 mb-1 h-px bg-border" />
          <MarketRow
            testId="customize-market-yours"
            selected={onYours}
            icon={<LibraryIcon className="size-4" />}
            name={t('customize.yours.title')}
            detail={t('customize.yours.detail')}
            onSelect={() => setSelection(current => (current.kind === 'yours' ? current : { kind: 'yours', tab: 'themes' }))}
          />
        </nav>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {selection.kind === 'themes' ? (
            <ThemeBrowser
              view={themes}
              target={themeTarget}
              standing={themeStanding}
              onClose={onClose}
              focus={selection.focus}
            />
          ) : selection.kind === 'yours' ? (
            <YoursPane
              tab={selection.tab}
              onTab={next => setSelection({ kind: 'yours', tab: next })}
              runtimeConnection={runtimeConnection}
              revealPluginRequest={selection.reveal ?? null}
              themes={{
                rows: themeMods.state?.plugins ?? null,
                single: themeMods.state?.single ?? null,
                listings: themes.plugins,
                standing: themeTarget ? themeStanding : undefined,
                applying: themes.applying !== null,
                actions: yourThemesActions,
                onBrowse: () => setSelection({ kind: 'themes' }),
                onChooseLook: plugin => {
                  nonce.current += 1
                  setSelection({ kind: 'themes', focus: { plugin, nonce: nonce.current } })
                },
                onManage: plugin => {
                  revealSeq.current += 1
                  setSelection({ kind: 'yours', tab: 'plugins', reveal: { plugin, seq: revealSeq.current } })
                },
              }}
            />
          ) : selection.kind === 'browse' ? (
            <MarketplaceBrowser
              marketplaces={names}
              view={shelves}
              focus={selection.focus}
              onAdd={bridge ? () => setAddingMarket(true) : undefined}
              onOpenInDirectory={openInDirectory}
              onOpenSettings={onOpenSettings}
              onManagePlugin={managePlugin}
            />
          ) : tab.unavailable ? (
            <div
              role="status"
              data-testid="customize-unavailable"
              className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
            >
              <p className="text-sm text-muted-foreground">{t('customize.unavailable')}</p>
              <Button type="button" variant="outline" size="sm" data-testid="customize-retry" onClick={tab.retry}>
                {t('customize.retry')}
              </Button>
            </div>
          ) : holdPage ? (
            <div data-testid="customize-page-held" aria-hidden className="min-h-0 flex-1 bg-muted/20" />
          ) : (
            <WebviewArea active shell={shell} />
          )}
        </div>
      </div>
      <AddItemDialog item={askedItem} onAdd={tab.addPageItem} onOpenSettings={onOpenSettings} onClose={closeAsk} />
      <AddMarketplaceDialog
        open={addingMarket}
        onAdd={addMarket}
        onShow={showAdded}
        onClose={() => {
          setAddingMarket(false)
          setAddRequest(null)
        }}
        request={addRequest}
      />
      <InstallToasts notices={notices} onDismiss={dismissNotice} />
      <RemoveMarketplaceDialog name={removing} onRemove={removeMarket} onClose={() => setRemoving(null)} />
    </div>
  )
}

/** The GitHub avatar of the account a marketplace comes from, or the store icon when it has none or the image fails. */
function MarketplaceIcon({ iconUrl }: { iconUrl: string | undefined }) {
  const [broken, setBroken] = React.useState(false)
  React.useEffect(() => setBroken(false), [iconUrl])
  if (!iconUrl || broken) return <StoreIcon data-testid="customize-market-icon-default" className="size-4" />
  return (
    <img
      data-testid="customize-market-avatar"
      src={iconUrl}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      className="size-4 rounded-sm object-cover"
      onError={() => setBroken(true)}
    />
  )
}

/** A row of the left list; with `onRemove`, a remove button shows on hover, focus, or selection. */
function MarketRow({
  testId,
  name,
  detail,
  icon,
  selected,
  onSelect,
  onRemove,
  removeLabel,
}: {
  testId: string
  name: string
  detail?: string
  icon: React.ReactNode
  selected: boolean
  onSelect: () => void
  onRemove?: () => void
  removeLabel?: string
}) {
  return (
    <div
      data-testid={`${testId}-row`}
      data-name={name}
      className={cn('group relative flex items-center rounded-md hover:bg-highlight', selected && 'bg-accent hover:bg-accent')}
    >
      <button
        type="button"
        data-testid={testId}
        data-name={name}
        aria-current={selected ? 'page' : undefined}
        onClick={onSelect}
        className={cn(
          'flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left focus-visible:focus-ring',
          onRemove && 'pe-9',
        )}
      >
        <span className="shrink-0 text-muted-foreground">{icon}</span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm text-foreground">{name}</span>
          {detail ? <span className="truncate text-xs text-muted-foreground">{detail}</span> : null}
        </span>
      </button>
      {onRemove ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          data-testid="customize-market-remove"
          aria-label={removeLabel}
          title={removeLabel}
          onClick={onRemove}
          className={cn(
            'absolute end-1 size-7 text-muted-foreground opacity-0 hover:text-destructive focus-visible:opacity-100 group-hover:opacity-100',
            selected && 'opacity-100',
          )}
        >
          <Trash2Icon className="size-3.5" />
        </Button>
      ) : null}
    </div>
  )
}
