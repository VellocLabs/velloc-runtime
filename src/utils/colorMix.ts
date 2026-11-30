/** `color` at `share` (0–1, whole percent) over `under`, mixed in sRGB. */
export function mixOver(color: string, share: number, under = 'transparent'): string {
  return `color-mix(in srgb, ${color} ${Math.round(share * 100)}%, ${under})`
}
