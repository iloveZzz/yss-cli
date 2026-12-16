import type { CSSOptions } from 'vite'

// The older workspaces still contain literal colours, including scoped SFC styles.
// Translate them once at build time, keeping the exact original as the fallback.
// The shared canvas, user documents, avatars, native assets and themes are not recoloured.
const solid = /#[\da-f]{3,8}\b|rgba?\(\s*\d+[\d.,\s/%]*\)/gi
function token(value: string, prop: string) {
  let components: number[]
  if (value.startsWith('#')) {
    const digits = value.slice(1)
    const hex = digits.length <= 4 ? [...digits].map((c) => c + c).join('') : digits
    if (hex.length !== 6 && hex.length !== 8) return value
    components = hex.match(/../g)!.map((pair) => parseInt(pair, 16))
  } else {
    components = value.match(/[\d.]+/g)!.map(Number)
    if (components.length === 4) components[3] *= value.includes('%') ? 2.55 : 255
  }
  const [r, g, b, alpha = 255] = components
  if (!alpha || !Number.isFinite(b)) return value
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const light = (r * 299 + g * 587 + b * 114) / 1000
  const border = /border|outline|divider|edge|separator|stroke/.test(prop)
  const surface = /background|surface|panel|card|muted|hover|selected|fill|shadow|bg/.test(prop)
  let role: string
  if (max - min > 34 && light < 212) {
    if (b === max) role = r > g + 8 ? 'purple' : 'link'
    else if (g === max) role = 'good'
    else role = g > b + 25 ? 'wait' : 'bad'
    if (surface && light > 160) role = 'tint'
  } else if (border) role = light > 200 ? 'line' : 'edge'
  else if (surface && light >= 195) role = light >= 251 ? 'bg' : light >= 240 ? 'sub' : 'tint'
  else if (light >= 222) role = 'on'
  else if (light > 85) role = 'dim'
  else role = 'ink'
  const variable = 'var(--legacy-' + role + ', ' + value + ')'
  if (alpha >= 255) return variable
  // Do not multiply alpha in the original (unthemed) fallback.
  return (
    'color-mix(in srgb, var(--legacy-' +
    role +
    ', rgb(' +
    r +
    ' ' +
    g +
    ' ' +
    b +
    ')) ' +
    +((alpha * 100) / 255).toFixed(3) +
    '%, transparent)'
  )
}

export const workbenchStyles: CSSOptions['postcss'] = {
  plugins: [
    {
      postcssPlugin: 'workbench-appearance',
      Once(root) {
        root.walkDecls((decl) => {
          const file = decl.source?.input.file?.replaceAll('\\', '/') ?? ''
          if (
            !file.includes('/src/') ||
            file.includes('/node_modules/') ||
            file.includes('/features/appearance/') ||
            /\/(?:appearance|startup|canvas-theme|tokens|workbench-palette|theme)\.css/.test(file)
          )
            return
          const prop = decl.prop
          if (prop === 'content' || /url\(/i.test(decl.value)) return
          // CSS zoom scales viewport units too. Preserve the viewport bounds of fixed overlays.
          decl.value = decl.value.replace(/(\d+(?:\.\d+)?d?v[hw])\b/g, 'calc($1 / var(--ap-scale, 1))')
          if (
            /avatar|identity|brand-logo|qr-code|color-swatch/i.test(
              file + ' ' + String(decl.parent?.type === 'rule' ? decl.parent.selector : ''),
            )
          )
            return
          if (
            !/color|background|border|shadow|outline|stroke|fill|^--(?:pi-|bot-|card|accent|muted|foreground|surface)/.test(
              prop,
            )
          )
            return
          decl.value = decl.value.replace(solid, (value) => token(value, prop))
        })
      },
    },
  ],
}
