/**
 * The product icon of a desktop browser the share link can open in as an app
 * window (F-24), in that browser's own colours.
 */
import type { AppWindowBrowser } from '../../bridge/protocol/appWindow'

export function AppBrowserIcon({ browser, className }: { browser: AppWindowBrowser; className?: string }) {
  return (
    <img
      src={`${import.meta.env.BASE_URL}browser_${browser}_64.png`}
      alt=""
      draggable={false}
      className={className}
      data-browser={browser}
    />
  )
}
