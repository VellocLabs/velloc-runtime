/**
 * The desktop top bar's remote-access control (F-24). While remote access is
 * off it is a monitor icon whose popover holds the switch row (the *Remote
 * access* switch and a settings icon); once on, a QR-code icon (with the
 * device count as a badge) whose wider popover puts the share link's QR code,
 * opening it on the desktop itself and Copy link above that row. Opening is an
 * app window of each installed browser the host names (one icon each), at the
 * desktop's own loopback address; without any, the desktop's default browser at the
 * shared address. The QR code and Copy link always carry the shared address.
 * Switching on asks once, in place, with the same warning as the Remote access
 * settings page; switching off with devices connected says they drop.
 * Security: the link carries the pairing secret. It is read only while the
 * popover is open and access is on, and only drawn as a QR code, handed to the
 * runtime's `remote.openShareLink` / `remote.openShareLinkApp` (which build
 * the link themselves) or copied.
 */
import * as React from 'react'
import { CopyIcon, ExternalLinkIcon, MonitorIcon, QrCodeIcon, SettingsIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

import { writeClipboard } from '../../../utils/clipboard'
import { isAppWindowBrowser, type AppWindowBrowser } from '../../bridge/protocol/appWindow'
import type { RuntimeConnection } from '../../runtimeClient/RuntimeConnection'
import type { RemoteAccessState } from '../../runtimeHub/remoteAccessDriver'
import { useT } from '../i18n'
import { AppBrowserIcon } from '../remote/AppBrowserIcon'
import { LocalOnlyNote } from '../remote/LocalOnlyNote'
import { isLocalOnly, preferredShareLink, readCurrentPairing } from '../remote/shareLink'
import { APP_BROWSER_NAMES } from '../remote/voiceBrowser'

// The QR encoder loads with the first open, off the boot chunk.
const loadQrCodeSvg = () => import('../remote/QrCodeSvg')
const QrCodeSvg = React.lazy(async () => ({ default: (await loadQrCodeSvg()).QrCodeSvg }))

/** What the control needs to show, switch and share remote access. */
export type RemoteConnectSource = {
  access: RemoteAccessState
  /** The live pairing's id; a new one (Regenerate link) re-reads the link. */
  pairingKey: string | null
  connection: Pick<RuntimeConnection, 'request'>
  /** Whether this connection may switch remote access on or off. */
  canSetAccess: boolean
  /** Whether this connection may open the link in the desktop's browser. */
  canOpenLink: boolean
  /** Whether this connection may open the link in a browser's app window. */
  canOpenApp?: boolean
}

type LinkRead =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'link'; url: string }

/** A pending switch: the warning before on, or the device count before off. */
type Pending = { kind: 'enable' } | { kind: 'disable'; clients: number } | null

const ROW_CLASS = 'w-full justify-start gap-2 px-2 font-normal'

/** The share link while access is on and reachable; re-read on a new pairing. */
function useShareLink(source: RemoteConnectSource): LinkRead | null {
  const { access, connection, pairingKey } = source
  const listening = access.enabled && access.state === 'listening'
  const hasAddress = access.addresses.length > 0
  const [fragment, setFragment] = React.useState<string | null | undefined>(undefined)

  React.useEffect(() => {
    if (!listening || !hasAddress) return
    let live = true
    setFragment(undefined)
    void readCurrentPairing(connection).then(pairing => {
      if (live) setFragment(pairing?.fragment ?? null)
    })
    return () => {
      live = false
    }
  }, [connection, listening, hasAddress, pairingKey])

  if (!listening || !hasAddress) return null
  if (fragment === undefined) return { kind: 'loading' }
  if (fragment === null) return { kind: 'unavailable' }
  const url = preferredShareLink(access, fragment)
  return url ? { kind: 'link', url } : { kind: 'unavailable' }
}

/** The default browser's name, asked once per open; null when unknown. */
function useDefaultBrowser(enabled: boolean, connection: Pick<RuntimeConnection, 'request'>): string | null {
  const [name, setName] = React.useState<string | null>(null)
  React.useEffect(() => {
    if (!enabled) return
    let live = true
    void connection
      .request<{ name: string | null }>('remote.defaultBrowser', {})
      .then(r => {
        if (live) setName(typeof r?.name === 'string' && r.name ? r.name : null)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [enabled, connection])
  return name
}

/**
 * The installed browsers that can show the link in an app window, asked once
 * per open: null until the answer arrives, empty when there is none or the
 * request fails.
 */
function useAppBrowsers(
  enabled: boolean,
  connection: Pick<RuntimeConnection, 'request'>,
): AppWindowBrowser[] | null {
  const [browsers, setBrowsers] = React.useState<AppWindowBrowser[] | null>(null)
  React.useEffect(() => {
    if (!enabled) return
    let live = true
    void connection.request<{ browsers?: unknown }>('remote.appBrowsers', {}).then(
      answer => {
        if (!live) return
        const listed: unknown = answer?.browsers
        setBrowsers(Array.isArray(listed) ? listed.filter(isAppWindowBrowser) : [])
      },
      () => {
        if (live) setBrowsers([])
      },
    )
    return () => {
      live = false
    }
  }, [enabled, connection])
  return enabled ? browsers : []
}

/** The switch row, and the confirmation it asks for in place. */
function AccessSwitch({ source, onOpenSettings }: { source: RemoteConnectSource; onOpenSettings: () => void }) {
  const t = useT()
  const { access, connection, canSetAccess } = source
  const [pending, setPending] = React.useState<Pending>(null)
  const [busy, setBusy] = React.useState(false)
  const [failed, setFailed] = React.useState(false)

  const apply = async (enabled: boolean) => {
    setPending(null)
    setBusy(true)
    setFailed(false)
    try {
      await connection.request('remote.setAccess', { enabled })
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  const onChange = (next: boolean) => {
    // Switching back while the enable warning shows cancels it.
    if (!next && pending?.kind === 'enable') {
      setPending(null)
      return
    }
    if (next) {
      setPending({ kind: 'enable' })
      return
    }
    if (access.clients > 0) {
      setPending({ kind: 'disable', clients: access.clients })
      return
    }
    void apply(false)
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex h-8 items-center gap-2 px-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{t('settings.remoteAccess.title')}</span>
        <Switch
          data-testid="topbar-remote-toggle"
          checked={access.enabled || pending?.kind === 'enable'}
          disabled={!canSetAccess || busy}
          onCheckedChange={onChange}
          aria-label={t('settings.remoteAccess.title')}
        />
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="-mr-1 shrink-0"
              data-testid="topbar-remote-connect-settings"
              aria-label={t('topbar.remoteConnect.settings')}
              onClick={onOpenSettings}
            >
              <SettingsIcon className="size-4 text-muted-foreground" aria-hidden />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{t('topbar.remoteConnect.settings')}</TooltipContent>
        </Tooltip>
      </div>
      {pending ? (
        <div
          role="group"
          aria-label={
            pending.kind === 'enable'
              ? t('settings.remoteAccess.confirmEnableTitle')
              : t('settings.remoteAccess.disableConfirmTitle')
          }
          data-testid={pending.kind === 'enable' ? 'topbar-remote-enable-confirm' : 'topbar-remote-disable-confirm'}
          className="flex flex-col gap-2 rounded-md bg-muted/60 p-2"
        >
          <p className="text-xs text-muted-foreground">
            {pending.kind === 'enable'
              ? t('settings.remoteAccess.confirmEnableBody')
              : pending.clients === 1
                ? t('settings.remoteAccess.disableConfirmBodyOne')
                : t('settings.remoteAccess.disableConfirmBody', { count: pending.clients })}
          </p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setPending(null)}>
              {t('settings.remoteAccess.cancel')}
            </Button>
            <Button
              type="button"
              size="sm"
              autoFocus
              variant={pending.kind === 'enable' ? 'default' : 'destructive'}
              data-testid={
                pending.kind === 'enable' ? 'topbar-remote-enable-confirm-button' : 'topbar-remote-disable-confirm-button'
              }
              onClick={() => void apply(pending.kind === 'enable')}
            >
              {pending.kind === 'enable'
                ? t('settings.remoteAccess.confirmEnableButton')
                : t('settings.remoteAccess.disableConfirmButton')}
            </Button>
          </div>
        </div>
      ) : null}
      {failed ? (
        <p role="status" className="px-2 text-xs text-destructive" data-testid="topbar-remote-toggle-failed">
          {t('topbar.remoteConnect.toggleFailed')}
        </p>
      ) : null}
    </div>
  )
}

/** The share link, while access is on: QR code, open on this computer, copy. */
function SharePanel({ source, onClose }: { source: RemoteConnectSource; onClose: () => void }) {
  const t = useT()
  const { access, connection } = source
  const read = useShareLink(source)
  const appBrowsers = useAppBrowsers(source.canOpenApp === true, connection)
  // The default browser is the fallback: named and offered only once it is
  // known that no app window can be opened.
  const offerDefaultBrowser = source.canOpenLink && appBrowsers !== null && appBrowsers.length === 0
  const browser = useDefaultBrowser(offerDefaultBrowser, connection)
  const [feedback, setFeedback] = React.useState<'idle' | 'copied' | 'failed'>('idle')
  const [openFailed, setOpenFailed] = React.useState(false)

  React.useEffect(() => {
    void loadQrCodeSvg()
  }, [])

  React.useEffect(() => {
    if (feedback === 'idle') return
    const timer = setTimeout(() => setFeedback('idle'), 2000)
    return () => clearTimeout(timer)
  }, [feedback])

  const listening = access.state === 'listening'
  const hasAddress = access.addresses.length > 0
  const note = !listening
    ? access.state === 'error'
      ? t('topbar.remoteConnect.error')
      : t('topbar.remoteConnect.starting')
    : !hasAddress
      ? t('topbar.remoteConnect.noAddress')
      : read?.kind === 'loading'
        ? t('topbar.remoteConnect.loading')
        : read?.kind === 'unavailable'
          ? t('topbar.remoteConnect.noLink')
          : null
  const url = read?.kind === 'link' ? read.url : null

  const copy = async () => {
    if (!url) return
    const ok = await writeClipboard(url).catch(() => false)
    setFeedback(ok ? 'copied' : 'failed')
  }

  const settleOpen = (request: Promise<{ opened?: unknown }>) => {
    setOpenFailed(false)
    void request.then(
      answer => {
        if (answer?.opened === true) onClose()
        else setOpenFailed(true)
      },
      () => setOpenFailed(true),
    )
  }
  const open = () => settleOpen(connection.request<{ opened?: unknown }>('remote.openShareLink', {}))
  // Only the browser's id is sent: the runtime builds the link.
  const openApp = (target: AppWindowBrowser) =>
    settleOpen(connection.request<{ opened?: unknown }>('remote.openShareLinkApp', { browser: target }))

  if (listening && isLocalOnly(access)) {
    return <LocalOnlyNote connection={connection} canSetAccess={source.canSetAccess} />
  }
  if (!url) {
    return (
      <p className="px-2 text-muted-foreground text-sm" data-testid="topbar-remote-connect-note">
        {note}
      </p>
    )
  }
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-col items-center gap-1 px-2 pb-1">
        <React.Suspense fallback={<div aria-hidden className="size-48" />}>
          <QrCodeSvg
            text={url}
            label={t('topbar.remoteConnect.qrLabel')}
            testId="topbar-remote-connect-qr"
            className="size-48 rounded-sm"
          />
        </React.Suspense>
        <p className="text-center text-muted-foreground text-xs">{t('topbar.remoteConnect.hint')}</p>
      </div>
      <div className="-mx-1 my-1 h-px bg-border" />
      {appBrowsers !== null && appBrowsers.length > 0 ? (
        <div className="flex h-8 items-center gap-2 px-2" data-testid="topbar-remote-connect-open-app">
          <ExternalLinkIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate text-sm">{t('topbar.remoteConnect.openApp')}</span>
          {appBrowsers.map(target => {
            const label = t('topbar.remoteConnect.openIn', { browser: APP_BROWSER_NAMES[target] })
            return (
              <Tooltip key={target}>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="shrink-0"
                    data-testid={`topbar-remote-connect-open-${target}`}
                    aria-label={label}
                    onClick={() => openApp(target)}
                  >
                    <AppBrowserIcon browser={target} className="size-5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">{label}</TooltipContent>
              </Tooltip>
            )
          })}
        </div>
      ) : null}
      {offerDefaultBrowser ? (
        <Button type="button" variant="ghost" size="sm" className={ROW_CLASS} data-testid="topbar-remote-connect-open" onClick={open}>
          <ExternalLinkIcon className="size-4 text-muted-foreground" aria-hidden />
          {browser ? t('topbar.remoteConnect.openIn', { browser }) : t('topbar.remoteConnect.openInBrowser')}
        </Button>
      ) : null}
      <Button type="button" variant="ghost" size="sm" className={ROW_CLASS} data-testid="topbar-remote-connect-copy" onClick={() => void copy()}>
        <CopyIcon className="size-4 text-muted-foreground" aria-hidden />
        {feedback === 'copied'
          ? t('topbar.remoteConnect.copied')
          : feedback === 'failed'
            ? t('topbar.remoteConnect.copyFailed')
            : t('topbar.remoteConnect.copyLink')}
      </Button>
      {openFailed ? (
        <p role="status" data-testid="topbar-remote-connect-open-failed" className="px-2 text-xs text-destructive">
          {t('topbar.remoteConnect.openFailed')}
        </p>
      ) : null}
    </div>
  )
}

/** The popover body. Mounted only while open, so the link lives no longer. */
function RemoteConnectPanel({
  source,
  devicesLabel,
  onOpenSettings,
  onClose,
}: {
  source: RemoteConnectSource
  devicesLabel: string | null
  onOpenSettings: () => void
  onClose: () => void
}) {
  const enabled = source.access.enabled
  return (
    <div className="flex flex-col gap-1 p-1">
      {enabled && devicesLabel ? (
        <span className="px-2 text-muted-foreground text-xs" data-testid="topbar-remote-connect-devices">
          {devicesLabel}
        </span>
      ) : null}
      {enabled ? <SharePanel source={source} onClose={onClose} /> : null}
      {enabled ? <div className="-mx-1 my-1 h-px bg-border" /> : null}
      <AccessSwitch source={source} onOpenSettings={onOpenSettings} />
    </div>
  )
}

export function RemoteConnectButton({
  source,
  deviceCount,
  devicesLabel,
  onOpenSettings,
  foldProps,
}: {
  source: RemoteConnectSource
  deviceCount: number
  /** The connected-devices phrase, or null with none connected. */
  devicesLabel: string | null
  onOpenSettings: () => void
  /** The top bar's fold marker for this control. */
  foldProps: Record<string, string>
}) {
  const t = useT()
  const [open, setOpen] = React.useState(false)
  const enabled = source.access.enabled
  const label = enabled ? (devicesLabel ?? t('topbar.remoteConnect.title')) : t('settings.remoteAccess.enable')
  const Icon = enabled ? QrCodeIcon : MonitorIcon
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              data-testid="topbar-remote-devices"
              data-remote={enabled ? 'on' : 'off'}
              data-count={enabled && deviceCount > 0 ? deviceCount : undefined}
              {...foldProps}
              aria-label={label}
              aria-expanded={open}
              className="relative"
            >
              <Icon className="size-4" />
              {enabled && deviceCount > 0 ? (
                <span
                  aria-hidden
                  className="absolute right-0.5 top-0.5 flex min-w-3.5 items-center justify-center rounded-full bg-primary px-1 text-[9px] font-medium leading-none text-primary-foreground"
                >
                  {deviceCount}
                </span>
              ) : null}
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
      <PopoverContent
        side="bottom"
        align="start"
        className={cn('p-1 transition-[width]', enabled ? 'w-72' : 'w-60')}
        data-testid="topbar-remote-connect"
        data-remote={enabled ? 'on' : 'off'}
      >
        {open ? (
          <RemoteConnectPanel
            source={source}
            devicesLabel={devicesLabel}
            onClose={() => setOpen(false)}
            onOpenSettings={() => {
              setOpen(false)
              onOpenSettings()
            }}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
