/** The plain `selector { body }` rules of a stylesheet, comments removed; a
 *  rule nested in an at-rule is listed by its own selector. */
export function cssRules(css: string): Array<{ selector: string; body: string }> {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]*)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
    selector: selector!.trim(),
    body: body!,
  }))
}
