// `ui.listAppBrowsers` / `ui.openAppWindow` (F-24): a page opened in an app
// window of an installed desktop browser, a window with no tab strip and no
// address bar. A host lists the primitive `ui.appWindow` when it has both
// actions; the runtime calls neither on a host that does not.

/** A desktop browser the host can open an app window in. */
export type AppWindowBrowser = 'chrome' | 'edge'

/** Every `AppWindowBrowser`, in the order the host reports them. */
export const APP_WINDOW_BROWSERS: readonly AppWindowBrowser[] = ['chrome', 'edge']

/** The manifest primitive a host lists when it has the two actions. */
export const APP_WINDOW_PRIMITIVE = 'ui.appWindow'

/** The manifest primitive a host lists when it has `ui.focusAppWindow`. */
export const FOCUS_APP_WINDOW_PRIMITIVE = 'ui.focusAppWindow'

export function isAppWindowBrowser(value: unknown): value is AppWindowBrowser {
  return value === 'chrome' || value === 'edge'
}
