/**
 * Hardened zero-same-origin offline HTML canvas document builder & bridge validators (FR-03, FR-04, FR-08).
 */

import workbenchPalette from '@/styles/workbench-palette.css?raw'
import canvasTheme from './canvas-theme.css?raw'

export const CANVAS_OFFLINE_META_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "worker-src 'none'",
  "child-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "media-src 'none'",
  "manifest-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

export const MAX_CANVAS_DISCUSS_LABEL_CHARS = 80
export const MAX_CANVAS_DISCUSS_TEXT_CHARS = 600
export const MAX_CANVAS_ERROR_CHARS = 280
export const CANVAS_DISCUSS_MIN_INTERVAL_MS = 500
export const CANVAS_DISCUSS_WINDOW_MS = 10_000
export const CANVAS_DISCUSS_MAX_PER_WINDOW = 5

export function createSandboxNonce(bytes = 16): string {
  const buf = new Uint8Array(bytes)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(buf)
  } else {
    for (let i = 0; i < bytes; i += 1) buf[i] = Math.floor(Math.random() * 256)
  }
  return Array.from(buf, b => b.toString(16).padStart(2, '0')).join('')
}

/** Sanitize runtime error messages to prevent leaking local filesystem paths, tokens, or verbose stack traces (FR-04.1). */
export function sanitizeCanvasErrorMessage(raw: string): string {
  const singleLine = raw
    .replace(/\r?\n[\s\S]*/u, '')
    .replace(/(?:file:\/\/|\/Users\/|\/home\/|[A-Za-z]:\\)[^\s:)"']+/gu, '<sandbox>')
    .replace(/http:\/\/127\.0\.0\.1:\d+[^\s)"']*/gu, '<local-origin>')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/giu, 'Bearer <redacted>')
    .replace(/\s+/g, ' ')
    .trim()
  return (singleLine || '画布脚本发生未捕获运行异常').slice(0, MAX_CANVAS_ERROR_CHARS)
}

function buildBridgeScript(token: string): string {
  const safeToken = JSON.stringify(token)
  return `<script>
(function () {
  var TOKEN = ${safeToken};
  var lastUserInteractionAt = 0;
  var lastDiscussAt = 0;
  var errorCount = 0;
  var MAX_ERROR_EVENTS = 25;

  // Observe known report grids only. Hidden tabs are sized when they become visible.
  document.addEventListener('DOMContentLoaded', function () {
    var metrics = '.yss-metrics,.metrics,.metric-grid,.kpis,.kpi-grid,.kpi-row,.stats,.stats-grid';
    var grids = metrics + ',.yss-grid,.module-grid,.modules';
    function balance(grid) {
      var width = grid.clientWidth;
      var count = grid.children.length;
      if (!width || !count) return;
      var minimum = grid.matches(metrics) ? 132 : 256;
      var capacity = Math.max(1, Math.floor((width + 8) / (minimum + 8)));
      var rows = Math.ceil(count / capacity);
      var columns = Math.ceil(count / rows);
      var cutoff = columns * (count % rows || rows);
      // A common track count keeps full rows and shorter rows flush at both edges.
      var tracks = cutoff < count ? columns * (columns - 1) : columns;
      grid.style.setProperty('--yss-tracks', tracks);
      grid.dataset.yssColumns = String(columns);
      Array.from(grid.children).forEach(function (item, i) {
        var size = i < cutoff ? columns : columns - 1;
        item.style.setProperty('--yss-columns', size);
        item.style.setProperty('--yss-span', tracks / size);
      });
    }
    var observer = new ResizeObserver(function (entries) {
      entries.forEach(function (entry) {
        var grid = entry.target;
        if (grid.dataset.yssWidth === String(grid.clientWidth)) return;
        grid.dataset.yssWidth = String(grid.clientWidth);
        requestAnimationFrame(function () { balance(grid); });
      });
    });
    document.querySelectorAll(grids).forEach(function (grid) {
      if (!grid.matches('.yss-metrics,.yss-grid,.metric-grid,.kpis,.kpi-grid,.kpi-row,.stats-grid')
          && getComputedStyle(grid).display !== 'grid'
          && !grid.querySelector(':scope > .kpi,:scope > .metric,:scope > .stat,:scope > .card,:scope > .module')) return;
      balance(grid);
      observer.observe(grid);
      new MutationObserver(function () { balance(grid); }).observe(grid, { childList: true });
    });
  });

  function markGesture(ev) {
    if (ev && ev.isTrusted) lastUserInteractionAt = Date.now();
  }
  document.addEventListener('pointerdown', markGesture, true);
  document.addEventListener('click', markGesture, true);
  document.addEventListener('keydown', markGesture, true);

  function post(payload) {
    try { window.parent.postMessage(payload, '*'); } catch (_) {}
  }

  function cleanError(msg) {
    return String(msg || '画布脚本发生未捕获异常')
      .replace(/\\r?\\n[\\s\\S]*/, '')
      .replace(/(?:file:\\/\\/|\\/Users\\/|\\/home\\/|[A-Za-z]:\\\\)[^\\s:)"']+/g, '<sandbox>')
      .replace(/http:\\/\\/127\\.0\\.0\\.1:\\d+[^\\s)"']*/g, '<local-origin>')
      .slice(0, ${MAX_CANVAS_ERROR_CHARS});
  }

  window.addEventListener('error', function (ev) {
    if (errorCount >= MAX_ERROR_EVENTS) return;
    errorCount += 1;
    var loc = (typeof ev.lineno === 'number' && ev.lineno > 0) ? (' (行 ' + ev.lineno + ')') : '';
    post({ type: 'yss-canvas-error', token: TOKEN, message: cleanError((ev.message || '脚本执行异常') + loc) });
  });

  window.addEventListener('unhandledrejection', function (ev) {
    if (errorCount >= MAX_ERROR_EVENTS) return;
    errorCount += 1;
    var reason = ev && ev.reason;
    var text = reason instanceof Error ? reason.message : (typeof reason === 'string' ? reason : '未处理的异步异常');
    post({ type: 'yss-canvas-error', token: TOKEN, message: cleanError(text) });
  });

  document.addEventListener('securitypolicyviolation', function (ev) {
    var directive = String(ev.effectiveDirective || ev.violatedDirective || 'default-src').slice(0, 64);
    var uri = String(ev.blockedURI || '').slice(0, 120);
    post({ type: 'yss-canvas-csp', token: TOKEN, directive: directive, blockedUri: uri });
  });

  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && !ev.defaultPrevented) {
      post({ type: 'yss-canvas-escape', token: TOKEN });
    }
  });

  // Block external anchor navigation and form submissions inside the offline sandbox.
  document.addEventListener('click', function (ev) {
    var el = ev.target;
    if (!el || typeof el.closest !== 'function') return;
    var link = el.closest('a[href]');
    if (!link) return;
    var href = String(link.getAttribute('href') || '').trim();
    if (!href || href.charAt(0) === '#') return;
    ev.preventDefault();
    post({ type: 'yss-canvas-csp', token: TOKEN, directive: 'navigation', blockedUri: href.slice(0, 120) });
  }, true);

  function hasActiveUserGesture() {
    var ua = navigator.userActivation;
    if (ua && ua.isActive) return true;
    return (Date.now() - lastUserInteractionAt) <= 1500;
  }

  var api = Object.freeze({
    discuss: function (input) {
      if (!hasActiveUserGesture()) return false;
      var now = Date.now();
      if (now - lastDiscussAt < ${CANVAS_DISCUSS_MIN_INTERVAL_MS}) return false;
      var label = '';
      var text = '';
      if (typeof input === 'string') {
        text = input.trim();
      } else if (input && typeof input === 'object') {
        if (typeof input.label === 'string') label = input.label.trim();
        if (typeof input.text === 'string') text = input.text.trim();
      }
      if (!text) return false;
      lastDiscussAt = now;
      post({
        type: 'yss-canvas-discuss',
        token: TOKEN,
        label: label.slice(0, ${MAX_CANVAS_DISCUSS_LABEL_CHARS}),
        text: text.slice(0, ${MAX_CANVAS_DISCUSS_TEXT_CHARS}),
        userActivated: true
      });
      return true;
    }
  });

  try {
    Object.defineProperty(window, 'yssCanvas', {
      value: api,
      writable: false,
      configurable: false,
      enumerable: true
    });
  } catch (_) {
    window.yssCanvas = api;
  }
})();
</script>`
}

/**
 * Strip dangerous head directives (`<meta http-equiv="refresh">`, `<base>`) and inject
 * the offline CSP meta, compact workbench theme, and controlled bridge script.
 */
export function buildSandboxedCanvasDocument(rawHtml: string, bridgeToken: string): string {
  const cleaned = rawHtml
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?\s*refresh\b[^>]*>/giu, '')
    .replace(/<base\b[^>]*>/giu, '')

  const headInject = [
    '<meta charset="utf-8">',
    '<meta name="referrer" content="no-referrer">',
    `<meta http-equiv="Content-Security-Policy" content="${CANVAS_OFFLINE_META_CSP}">`,
    `<style data-yss-tokens="true">${workbenchPalette}\n${canvasTheme}</style>`,
    buildBridgeScript(bridgeToken),
  ].join('\n')

  if (/<head\b[^>]*>/iu.test(cleaned)) {
    return cleaned.replace(/<head\b[^>]*>/iu, match => `${match}\n${headInject}\n`)
  }
  if (/<html\b[^>]*>/iu.test(cleaned)) {
    return cleaned.replace(/<html\b[^>]*>/iu, match => `${match}\n<head>\n${headInject}\n</head>`)
  }
  return `<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n${headInject}\n</head>\n<body>\n${cleaned}\n</body>\n</html>`
}

export interface HostBridgeRateLimiter {
  allow(now?: number): boolean
  reset(): void
}

export function createHostDiscussRateLimiter(): HostBridgeRateLimiter {
  const timestamps: number[] = []
  let lastAccepted = 0
  return {
    allow(now = Date.now()): boolean {
      if (now - lastAccepted < CANVAS_DISCUSS_MIN_INTERVAL_MS) return false
      while (timestamps.length > 0 && now - timestamps[0] > CANVAS_DISCUSS_WINDOW_MS) {
        timestamps.shift()
      }
      if (timestamps.length >= CANVAS_DISCUSS_MAX_PER_WINDOW) return false
      lastAccepted = now
      timestamps.push(now)
      return true
    },
    reset(): void {
      timestamps.length = 0
      lastAccepted = 0
    },
  }
}

export type ValidatedBridgeEvent =
  | { type: 'yss-canvas-error'; message: string }
  | { type: 'yss-canvas-csp'; directive: string; blockedUri: string }
  | { type: 'yss-canvas-discuss'; label: string; text: string }
  | { type: 'yss-canvas-escape' }

/** Strict host-side validation of messages coming from the zero-same-origin canvas iframe (FR-04.2 / AC-07). */
export function parseHostBridgeMessage(
  data: unknown,
  expectedToken: string,
  origin: string,
): ValidatedBridgeEvent | null {
  // Opaque-origin sandboxed iframe MUST report origin === 'null'.
  if (origin !== 'null') return null
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  const record = data as Record<string, unknown>
  if (record.token !== expectedToken) return null

  if (record.type === 'yss-canvas-escape') {
    return { type: 'yss-canvas-escape' }
  }
  if (record.type === 'yss-canvas-error' && typeof record.message === 'string') {
    return { type: 'yss-canvas-error', message: sanitizeCanvasErrorMessage(record.message) }
  }
  if (record.type === 'yss-canvas-csp' && typeof record.directive === 'string') {
    return {
      type: 'yss-canvas-csp',
      directive: record.directive.slice(0, 64),
      blockedUri: typeof record.blockedUri === 'string' ? record.blockedUri.slice(0, 120) : '',
    }
  }
  if (record.type === 'yss-canvas-discuss' && record.userActivated === true && typeof record.text === 'string') {
    const cleanText = record.text.replace(/\0/g, '').trim().slice(0, MAX_CANVAS_DISCUSS_TEXT_CHARS)
    if (!cleanText) return null
    const cleanLabel = typeof record.label === 'string'
      ? record.label.replace(/\0/g, '').trim().slice(0, MAX_CANVAS_DISCUSS_LABEL_CHARS)
      : ''
    return { type: 'yss-canvas-discuss', label: cleanLabel, text: cleanText }
  }
  return null
}
