export const sessionDialogStyles = `
.yss-session-trigger{min-height:28px;padding:0 8px;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary,currentColor);font:600 12px system-ui,sans-serif;white-space:nowrap;cursor:pointer}
.yss-session-trigger:hover,.yss-session-trigger:focus-visible{background:var(--dsw-alias-interactive-bg-hover,#80808022)}
.yss-session-edit{--surface:var(--dsw-alias-bg-layer-2,#fff);--edge:var(--dsw-alias-border-l2,#0002);--dim:var(--dsw-alias-label-secondary,#61666b);--inset:var(--dsw-alias-bg-module-platform,#f5f6f7);box-sizing:border-box;width:min(680px,92vw);max-height:85vh;padding:20px;border:1px solid var(--edge);border-radius:14px;color:var(--dsw-alias-label-primary,#0f1115);background:var(--surface);box-shadow:0 14px 60px #0002;font:13px/1.55 system-ui,sans-serif}
.yss-session-edit::backdrop{background:#16182175}
.yss-session-edit h2{margin:0;font-weight:600;font-size:17px}
.yss-session-edit h3{font-size:14px;margin:8px 0}
.yss-session-edit p{margin:.65em 0;overflow-wrap:anywhere}
.yss-session-edit .yss-session-caption,.yss-session-edit small,.yss-session-edit dt{color:var(--dim)}
.yss-session-edit code,.yss-session-edit pre{font:12px/1.55 ui-monospace,monospace;overflow-wrap:anywhere}
.yss-session-edit :focus-visible{outline:2px solid #4176e6;outline-offset:2px}
.yss-session-edit :is(button,summary){cursor:pointer}
.yss-session-edit :is(button,textarea,select):disabled{opacity:.54;cursor:default}
.yss-session-edit :is(button,summary):not(:disabled):hover{background:var(--inset)}
.yss-session-edit button.yss-confirm{border-color:transparent;background:var(--dsw-alias-button-primary-fill,#0f1115);color:var(--dsw-alias-bg-base,#fff);font-weight:550}
.yss-session-edit button.yss-confirm:not(:disabled):hover{background:var(--dsw-alias-button-primary-hover,#43454a)}
.yss-session-edit [role=alert]{color:var(--dsw-alias-label-primary,currentColor);border-inline-start:3px solid #df703a;padding-inline-start:8px}
.yss-session-edit select{max-width:100%}
.yss-session-edit label{display:grid;gap:4px;margin:12px 0}
.yss-session-edit select,.yss-session-edit input,.yss-session-edit textarea,.yss-session-edit button{font:inherit;box-sizing:border-box;border:1px solid var(--edge);border-radius:7px;background:var(--surface);color:inherit;padding:5px 10px;min-height:30px}
.yss-session-edit textarea{min-height:76px;resize:vertical}
.yss-session-edit button{margin:4px 8px 4px 0}
.yss-session-edit section{margin:12px 0;overflow-wrap:anywhere}
.yss-session-edit .yss-edit-diff,.yss-session-edit .changes{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(210px,100%),1fr));gap:10px}
.yss-session-edit .execution{padding:8px 0;border-bottom:1px solid var(--edge);overflow-wrap:anywhere}
.yss-session-edit .execution summary{font-weight:550;padding:4px;border-radius:6px}
.yss-session-edit .execution dd{margin-left:0}
.yss-session-edit .execution dl{display:grid;grid-template-columns:6em minmax(0,1fr);gap:8px}
.yss-session-edit .execution small{display:block}
.yss-session-edit pre{white-space:pre-wrap;max-height:220px;overflow:auto;background:var(--inset);border-radius:6px;padding:8px}
.yss-session-edit :is(.yss-edit-diff,.changes)>div:first-child pre{background:#e9505014;border-left:2px solid #c74646}
.yss-session-edit :is(.yss-edit-diff,.changes)>div:last-child pre{background:#12ae7014;border-left:2px solid #21986a}
.yss-session-actions{width:min(360px,calc(100vw - 32px));box-sizing:border-box}
.yss-session-action-list{display:flex;flex-wrap:wrap;gap:8px;margin-block:12px}
.yss-session-action-list>button{margin:0}
`
