/** Header buttons of the trace overlay. */

export function makeButton(label: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.textContent = label
  Object.assign(btn.style, {
    background: 'rgba(0, 0, 0, 0.3)',
    color: '#e2e8f0',
    border: '1px solid rgba(148, 163, 184, 0.3)',
    borderRadius: '4px',
    padding: '2px 8px',
    fontSize: '11px',
    fontFamily: 'inherit',
    cursor: 'pointer',
  } as CSSStyleDeclaration)
  btn.addEventListener('click', onClick)
  return btn
}

export function makeTabButton(label: string, onClick: () => void): HTMLButtonElement {
  const btn = makeButton(label, onClick)
  styleTabButton(btn, false)
  return btn
}

export function styleTabButton(btn: HTMLButtonElement, active: boolean): void {
  btn.style.background = active
    ? 'rgba(74, 144, 217, 0.25)'
    : 'rgba(0, 0, 0, 0.3)'
  btn.style.borderColor = active
    ? 'rgba(74, 144, 217, 0.6)'
    : 'rgba(148, 163, 184, 0.3)'
  btn.style.color = active ? '#f1f5f9' : '#e2e8f0'
}
