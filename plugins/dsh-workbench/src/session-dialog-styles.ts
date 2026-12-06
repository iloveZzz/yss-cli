export const sessionDialogStyles = `
.yss-session-trigger{min-height:28px;padding:0 8px;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary,currentColor);font:600 12px system-ui,sans-serif;white-space:nowrap;cursor:pointer}
.yss-session-trigger:hover,.yss-session-trigger:focus-visible{background:var(--dsw-alias-interactive-bg-hover,#80808022)}
.yss-session-edit{width:min(680px,92vw);max-height:85vh;padding:20px;border:1px solid #c6c9cf;border-radius:10px;color:#25272b;background:#fff;font:14px/1.55 system-ui,sans-serif}
.yss-session-edit::backdrop{background:#16182175}
.yss-session-edit h2{margin:0;font-size:18px}
.yss-session-edit label{display:grid;gap:4px;margin:12px 0}
.yss-session-edit input,.yss-session-edit textarea,.yss-session-edit button{font:inherit;border:1px solid #c6c9cf;border-radius:6px;background:#fff;color:inherit;padding:6px 10px;min-height:34px}
.yss-session-edit textarea{min-height:100px;resize:vertical}
.yss-session-edit button{margin:4px 8px 4px 0}
.yss-session-edit section{margin:12px 0;overflow-wrap:anywhere}
.yss-session-edit .yss-edit-diff,.yss-session-edit .changes{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(210px,100%),1fr));gap:10px}
.yss-session-edit .execution{margin:10px 0;overflow-wrap:anywhere}
.yss-session-edit .execution small{display:block}
.yss-session-edit pre{white-space:pre-wrap;max-height:220px;overflow:auto;background:#f5f5f6;border-radius:6px;padding:8px}
.yss-session-actions{width:min(360px,calc(100vw - 32px));box-sizing:border-box}
.yss-session-action-list{display:flex;flex-wrap:wrap;gap:8px;margin-block:12px}
.yss-session-action-list>button{margin:0}
`
