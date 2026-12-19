/**
 * The mark of a desktop browser the share link can open in as an app window
 * (F-24). Single-colour line glyphs on a 24-unit grid, drawn in the current
 * text colour like the icons beside them.
 */
import type { AppWindowBrowser } from '../../bridge/protocol/appWindow'

export function AppBrowserIcon({ browser, className }: { browser: AppWindowBrowser; className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      data-browser={browser}
      aria-hidden
    >
      {browser === 'chrome' ? (
        <>
          <circle cx="12" cy="12" r="10" />
          <circle cx="12" cy="12" r="4" />
          <path d="M21.17 8H12" />
          <path d="M3.95 6.06 8.54 14" />
          <path d="M10.88 21.94 15.46 14" />
        </>
      ) : (
        <path d="M4 12h16a8 8 0 1 0-2.5 5.8" />
      )}
    </svg>
  )
}
