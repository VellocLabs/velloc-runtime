/** Collapsible JSON tree for the trace overlay (vanilla DOM). */

/**
 * Render a JS value as a collapsible `<details>` tree; cycles show as
 * `[Circular]`.
 */
export type JsonTreeOptions = {
  defaultOpen?: boolean
  /**
   * Auto-expand nodes whose `depth < openDepth + 1`. With `openDepth:
   * 0` only the root is open; children must be clicked to expand.
   */
  openDepth?: number
  /**
   * Depth at which to inject a "Copy" button on each node's summary
   * line. The button copies that subtree's JSON via `onCopyNode`.
   * Typically `1` so the user gets per-top-level-key copy buttons
   * (one for `messages`, one for `tools`, etc.).
   */
  copyButtonDepth?: number
  onCopyNode?: (key: string, value: unknown) => void
}

export function renderJsonTree(
  value: unknown,
  rootKey: string,
  opts: JsonTreeOptions = {},
): HTMLElement {
  const root = document.createElement('div')
  Object.assign(root.style, {
    fontFamily:
      'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace',
    fontSize: '11px',
    lineHeight: '1.5',
  } as CSSStyleDeclaration)
  const seen = new WeakSet<object>()
  const node = renderJsonNode(value, rootKey, 0, opts, seen)
  root.appendChild(node)
  return root
}

const JSON_COLORS = {
  key: '#93c5fd',
  string: '#86efac',
  number: '#fcd34d',
  boolean: '#f9a8d4',
  null: '#94a3b8',
  meta: '#64748b',
} as const

function renderJsonNode(
  value: unknown,
  key: string,
  depth: number,
  opts: JsonTreeOptions,
  seen: WeakSet<object>,
): HTMLElement {
  const isObj = value !== null && typeof value === 'object'

  if (!isObj) {
    return renderJsonLeaf(value, key)
  }

  if (seen.has(value)) {
    const row = document.createElement('div')
    row.style.paddingLeft = `${depth * 12}px`
    row.innerHTML =
      `<span style="color:${JSON_COLORS.key}">${escapeHtml(key)}</span>` +
      `<span style="color:${JSON_COLORS.meta}">: [Circular]</span>`
    return row
  }
  seen.add(value)

  const details = document.createElement('details')
  details.style.paddingLeft = `${depth * 12}px`
  const isArray = Array.isArray(value)
  const entries = isArray
    ? (value as unknown[]).map(
        (v, i) => [String(i), v] as [string, unknown],
      )
    : Object.entries(value as Record<string, unknown>)

  const shouldOpen =
    opts.defaultOpen === true && depth < (opts.openDepth ?? 0) + 1
  if (shouldOpen) details.open = true

  const summary = document.createElement('summary')
  Object.assign(summary.style, {
    cursor: 'pointer',
    userSelect: 'none',
    listStyle: 'none',
    display: 'flex',
    alignItems: 'center',
    gap: '4px',
  } as CSSStyleDeclaration)
  const preview = isArray
    ? `Array(${entries.length})`
    : `{${entries
        .slice(0, 3)
        .map(([k]) => k)
        .join(', ')}${entries.length > 3 ? ', …' : ''}}`

  // Label span carries the chevron + key + preview. Kept as one
  // child so the per-node Copy button can sit next to it without
  // interfering with the chevron-flip on toggle.
  const labelSpan = document.createElement('span')
  labelSpan.innerHTML =
    `<span style="color:${JSON_COLORS.meta}">${details.open ? '▾' : '▸'}</span> ` +
    `<span style="color:${JSON_COLORS.key}">${escapeHtml(key)}</span>` +
    `<span style="color:${JSON_COLORS.meta}">: ${escapeHtml(preview)}</span>`
  summary.appendChild(labelSpan)

  // Per-node Copy button — injected at `copyButtonDepth` (typically 1
  // so each top-level field under `payload` gets one). Click is
  // captured before the details toggle so the user can copy without
  // the side effect of expanding/collapsing the node.
  if (
    opts.copyButtonDepth !== undefined
    && depth === opts.copyButtonDepth
    && opts.onCopyNode
  ) {
    const copyBtn = document.createElement('button')
    copyBtn.type = 'button'
    copyBtn.textContent = 'Copy'
    copyBtn.title = `Copy "${key}" as JSON`
    Object.assign(copyBtn.style, {
      background: 'rgba(0, 0, 0, 0.3)',
      color: '#e2e8f0',
      border: '1px solid rgba(148, 163, 184, 0.3)',
      borderRadius: '3px',
      padding: '0 6px',
      fontSize: '10px',
      fontFamily: 'inherit',
      cursor: 'pointer',
      marginLeft: 'auto',
    } as CSSStyleDeclaration)
    const onCopy = opts.onCopyNode
    copyBtn.addEventListener('click', event => {
      event.stopPropagation()
      event.preventDefault()
      onCopy(key, value)
    })
    summary.appendChild(copyBtn)
  }
  details.appendChild(summary)

  // Flip the chevron when the details element toggles open/closed.
  details.addEventListener('toggle', () => {
    const chevronSpan = labelSpan.firstElementChild as HTMLElement | null
    if (chevronSpan) chevronSpan.textContent = details.open ? '▾' : '▸'
  })

  // Lazy-render children only on first expand to keep large payloads
  // (200-message transcripts, 30-tool definitions) cheap to display.
  let expanded = false
  const expand = (): void => {
    if (expanded) return
    expanded = true
    for (const [childKey, childValue] of entries) {
      details.appendChild(
        renderJsonNode(childValue, childKey, depth + 1, opts, seen),
      )
    }
  }
  if (details.open) expand()
  details.addEventListener('toggle', () => {
    if (details.open) expand()
  })

  return details
}

function renderJsonLeaf(value: unknown, key: string): HTMLElement {
  const row = document.createElement('div')
  row.style.paddingLeft = '12px'
  let valueHtml: string
  if (value === null) {
    valueHtml = `<span style="color:${JSON_COLORS.null}">null</span>`
  } else if (value === undefined) {
    valueHtml = `<span style="color:${JSON_COLORS.null}">undefined</span>`
  } else if (typeof value === 'string') {
    const truncated = value.length > 500 ? value.slice(0, 500) + '…' : value
    valueHtml = `<span style="color:${JSON_COLORS.string}">${escapeHtml(JSON.stringify(truncated))}</span>`
  } else if (typeof value === 'number') {
    valueHtml = `<span style="color:${JSON_COLORS.number}">${value}</span>`
  } else if (typeof value === 'boolean') {
    valueHtml = `<span style="color:${JSON_COLORS.boolean}">${value}</span>`
  } else {
    valueHtml = `<span style="color:${JSON_COLORS.meta}">${escapeHtml(String(value))}</span>`
  }
  row.innerHTML =
    `<span style="color:${JSON_COLORS.key}">${escapeHtml(key)}</span>` +
    `<span style="color:${JSON_COLORS.meta}">: </span>` +
    valueHtml
  return row
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
