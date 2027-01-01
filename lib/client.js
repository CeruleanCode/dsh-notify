// ============================================================================
// dsh-notify —— DSH 通知插件（浏览器/客户端半部）
//
// 职责：
//   1. 在 DSH Web GUI 内渲染 Telegram 风格的应用内 Toast（右上角堆叠）
//   2. 焦点在应用内时播放提示音 + 显示应用内通知（待审批可直接在此批准/拒绝）；
//      焦点在应用外时由系统原生通知发声，保证前台后台都能听到提示音
//   3. 焦点在应用外时请求服务端弹系统原生通知（Windows / macOS），仅通知、不回调
//   4. 事件来源：
//        - SSE（服务端）：turn/end（任务完成/中断/失败）
//        - ctx.uiSession.sessionStatus：待审批 / 待回答 / 计划审阅
//          （快照 ReadonlyMap<SessionId, {running, pendingInteraction, completionUnread}>，
//            应答直接走 PendingApproval.answer('allowed-once'|'rejected')）
//        - ctx.jobs：后台任务完成 / 中断 / 失败
//
// 以预打包 bundle 形式随插件安装，格式与官方 client 插件一致（__ModuleLoader__）。
// ============================================================================
window.__ModuleLoader__.load({
  id: '@having5548/dsh-notify',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    var React = require('react')
    var ReactDOM = require('react-dom')
    // DSH 0.3.x（React 19）把 createRoot 放在独立的 'react-dom/client' 入口，
    // 'react-dom' 主入口只导出 createPortal / flushSync 等（既没有 createRoot 也没有 render）。
    // 两个入口都拿一下，旧版 React 18 与新版 React 19 都能挂载。
    var ReactDOMClient = null
    try { ReactDOMClient = require('react-dom/client') } catch (e) { ReactDOMClient = null }

    // ------------------------------------------------------------------
    // 样式（使用 DSH 语义化 CSS 变量，自动适配明暗主题）
    // ------------------------------------------------------------------
    var CSS = [
      '.dshn-root{position:fixed;top:16px;right:16px;z-index:2147483000;display:flex;flex-direction:column;gap:10px;width:min(372px,calc(100vw - 32px));pointer-events:none;font-family:var(--dsw-font-family,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif);box-sizing:border-box}',
      '.dshn-root *{box-sizing:border-box}',
      '.dshn-toast{pointer-events:auto;background:var(--dsw-alias-bg-layer-2,#ffffff);color:var(--dsw-alias-label-primary,#1c1c1e);border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:14px;box-shadow:var(--dsw-shadow-lv3,0 10px 28px rgba(0,0,0,.18));padding:12px 14px;display:flex;flex-direction:column;gap:7px;animation:dshn-in .18s ease;overflow:hidden;border-left:3px solid var(--dsw-alias-label-tertiary,#8a8f98)}',
      '.dshn-toast.dshn-success{border-left-color:var(--dsw-alias-state-success-primary,#2fa95e)}',
      '.dshn-toast.dshn-approval,.dshn-toast.dshn-warn{border-left-color:var(--dsw-alias-state-warn-primary,#d9822b)}',
      '.dshn-toast.dshn-error{border-left-color:var(--dsw-alias-state-error-primary,#d64545)}',
      '.dshn-toast.dshn-info{border-left-color:var(--dsw-alias-state-business-primary,#4c7ef3)}',
      '.dshn-toast.dshn-question{border-left-color:var(--dsw-alias-state-business-primary,#4c7ef3)}',
      '.dshn-toast.dshn-plan{border-left-color:var(--dsw-alias-state-warn-primary,#d9822b)}',
      '@keyframes dshn-in{from{opacity:0;transform:translateY(-8px)}to{opacity:1;transform:none}}',
      '.dshn-head{display:flex;align-items:center;gap:8px;min-width:0}',
      '.dshn-icon{flex:none;width:18px;height:18px;color:var(--dsw-alias-label-secondary,#5b616b)}',
      '.dshn-toast.dshn-success .dshn-icon{color:var(--dsw-alias-state-success-primary,#2fa95e)}',
      '.dshn-toast.dshn-approval .dshn-icon,.dshn-toast.dshn-warn .dshn-icon{color:var(--dsw-alias-state-warn-primary,#d9822b)}',
      '.dshn-toast.dshn-error .dshn-icon{color:var(--dsw-alias-state-error-primary,#d64545)}',
      '.dshn-toast.dshn-info .dshn-icon{color:var(--dsw-alias-state-business-primary,#4c7ef3)}',
      '.dshn-title{flex:1;min-width:0;font-size:13px;font-weight:600;line-height:18px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.dshn-close{flex:none;width:22px;height:22px;display:inline-flex;align-items:center;justify-content:center;border:none;background:transparent;color:var(--dsw-alias-label-tertiary,#8a8f98);border-radius:6px;cursor:pointer;font-size:15px;line-height:1;padding:0}',
      '.dshn-close:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06));color:var(--dsw-alias-label-primary,#1c1c1e)}',
      '.dshn-body{font-size:13px;line-height:19px;color:var(--dsw-alias-label-secondary,#3c4043);word-break:break-word;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;cursor:default}',
      '.dshn-body.dshn-clickable{cursor:pointer}',
      '.dshn-actions{display:flex;gap:8px;justify-content:flex-end;margin-top:2px}',
      '.dshn-btn{border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05));color:var(--dsw-alias-label-primary,#1c1c1e);border-radius:8px;padding:4px 12px;font-size:12px;line-height:18px;cursor:pointer}',
      '.dshn-btn:hover{background:var(--dsw-alias-interactive-bg-hover-solid,rgba(0,0,0,.1))}',
      '.dshn-btn.dshn-btn-primary{background:var(--dsw-alias-state-business-primary,#4c7ef3);border-color:transparent;color:#fff}',
      '.dshn-btn.dshn-btn-primary:hover{background:var(--dsw-alias-state-business-primary-hover,#3d6ce0)}',
      '.dshn-btn.dshn-btn-danger{background:var(--dsw-alias-state-error-primary,#d64545);border-color:transparent;color:#fff}',
      '.dshn-btn.dshn-btn-danger:hover{background:#c13c3c}',
      '.dshn-btn:disabled{opacity:.55;cursor:not-allowed}',
      // —— 待回答的问题卡片 ——
      '.dshn-q{display:flex;flex-direction:column;gap:8px;min-width:0}',
      '.dshn-q-text{font-size:13px;line-height:19px;color:var(--dsw-alias-label-primary,#1c1c1e);word-break:break-word;white-space:pre-wrap;padding-right:2px}',
      '.dshn-q-step{font-size:11px;line-height:15px;color:var(--dsw-alias-label-tertiary,#8a8f98)}',
      '.dshn-q-group{display:flex;flex-direction:column;gap:6px;min-width:0}',
      '.dshn-q-group+.dshn-q-group{margin-top:10px;padding-top:10px;border-top:1px dashed var(--dsw-alias-border-l1,rgba(0,0,0,.08))}',
      '.dshn-q-opts{display:flex;flex-direction:column;gap:6px;padding:1px}',
      // 问题很多时（如一次 6 题）选项会很高：让选项区自己滚，操作区始终留在视口里。
      '.dshn-q-scroll{max-height:min(46vh,320px);overflow-y:auto;overscroll-behavior:contain;padding-right:2px}',
      '.dshn-q-opt{display:flex;flex-direction:column;gap:1px;align-items:flex-start;text-align:left;width:100%;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:8px;padding:5px 10px;background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.04));color:var(--dsw-alias-label-primary,#1c1c1e);cursor:pointer;font-family:inherit;font-size:12px;line-height:17px}',
      '.dshn-q-opt:hover{background:var(--dsw-alias-interactive-bg-hover-solid,rgba(0,0,0,.09))}',
      '.dshn-q-opt.dshn-q-opt-on{border-color:var(--dsw-alias-state-business-primary,#4c7ef3);background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4c7ef3) 14%,transparent);font-weight:500}',
      '.dshn-q-optDesc{font-size:11px;line-height:15px;font-weight:400;color:var(--dsw-alias-label-tertiary,#8a8f98)}',
      '.dshn-q-input{width:100%;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:8px;padding:5px 10px;background:var(--dsw-alias-bg-layer-1,rgba(0,0,0,.02));color:var(--dsw-alias-label-primary,#1c1c1e);font-family:inherit;font-size:12px;line-height:18px}',
      '.dshn-q-input:focus{outline:none;border-color:var(--dsw-alias-state-business-primary,#4c7ef3)}',
      '.dshn-q-hint{font-size:11px;line-height:15px;color:var(--dsw-alias-label-tertiary,#8a8f98)}',
      '.dshn-q-error{font-size:11px;line-height:15px;color:var(--dsw-alias-state-error-primary,#d64545)}',
      '.dshn-q-foot{display:flex;gap:8px;align-items:center;justify-content:flex-end;flex-wrap:wrap}',
      '.dshn-q-foot>.dshn-q-hint{margin-right:auto}',
      '.dshn-q-result{font-size:12px;line-height:17px;color:var(--dsw-alias-label-secondary,#3c4043);word-break:break-word;white-space:pre-wrap}',
      // 待回答卡片体积随窗口自适应：高度封顶到视口，内容自主滚动。
      '.dshn-toast.dshn-question{border-left-color:var(--dsw-alias-state-business-primary,#4c7ef3);max-height:calc(100vh - 48px);overflow-y:auto;overscroll-behavior:contain}',
      '.dshn-toast.dshn-plan{border-left-color:var(--dsw-alias-state-warn-primary,#d9822b)}',
      '@media (max-width:460px){.dshn-root{top:8px;right:8px;left:8px;width:auto}.dshn-toast.dshn-question{max-height:calc(100vh - 16px)}}',
      '@media (max-height:520px){.dshn-toast.dshn-question{max-height:calc(100vh - 24px)}}',
      '.dshn-settings{display:flex;flex-direction:column;gap:22px;max-width:680px;padding:2px 2px 8px;font-family:var(--dsw-font-family,ui-sans-serif,system-ui,"Segoe UI",sans-serif);color:var(--dsw-alias-label-primary,#1c1c1e)}',
      '.dshn-settings-hero{display:flex;align-items:center;gap:14px;padding:2px 2px 4px}',
      '.dshn-hero-badge{flex:none;display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;border-radius:14px;color:#fff;background:linear-gradient(135deg,var(--dsw-alias-state-business-primary,#4c7ef3),#8b5cf6);box-shadow:0 10px 22px -10px color-mix(in srgb,var(--dsw-alias-state-business-primary,#4c7ef3) 70%,transparent)}',
      '.dshn-settings-head{display:flex;flex-direction:column;gap:4px;min-width:0}',
      '.dshn-settings-group{display:flex;flex-direction:column;gap:10px}',
      '.dshn-settings-title{margin:0;font-size:22px;font-weight:700;line-height:28px;letter-spacing:-.02em;color:var(--dsw-alias-label-primary,#1c1c1e)}',
      '.dshn-settings-desc{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary,#5b616b)}',
      '.dshn-settings-sub{margin:0 2px;font-size:12px;font-weight:600;line-height:18px;letter-spacing:.02em;color:var(--dsw-alias-label-tertiary,#8a8f98)}',
      '.dshn-card{border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));border-radius:16px;background:var(--dsw-alias-bg-layer-1,rgba(0,0,0,.02));box-shadow:0 1px 2px rgba(0,0,0,.03),0 14px 30px -22px rgba(0,0,0,.35);overflow:hidden}',
      '.dshn-card-body{display:flex;flex-direction:column;gap:5px;padding:14px 18px}',
      '.dshn-card-body+.dshn-card-body{border-top:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.07))}',
      '.dshn-card-pad{display:flex;flex-direction:column;gap:16px;padding:16px 18px}',
      '.dshn-settings-row+.dshn-card-pad{border-top:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.07))}',
      '.dshn-group{display:flex;flex-direction:column}',
      '.dshn-settings-row{width:100%;display:flex;align-items:center;gap:16px;padding:13px 18px;border:none;background:transparent;color:inherit;font-family:inherit;text-align:left;cursor:pointer;transition:background .15s ease}',
      '.dshn-settings-row+.dshn-settings-row{border-top:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.07))}',
      '.dshn-settings-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.03))}',
      '.dshn-settings-rowText{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}',
      '.dshn-settings-rowTitle{font-size:13px;font-weight:500;line-height:19px;color:var(--dsw-alias-label-primary,#1c1c1e)}',
      '.dshn-settings-rowDesc{font-size:12px;line-height:17px;color:var(--dsw-alias-label-tertiary,#8a8f98)}',
      '.dshn-switch{position:relative;flex:none;width:40px;height:24px;border-radius:999px;background:var(--dsw-alias-border-l3,rgba(0,0,0,.2));transition:background .18s ease;box-shadow:inset 0 1px 2px rgba(0,0,0,.12)}',
      '.dshn-switch::after{content:"";position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.3);transition:transform .18s cubic-bezier(.3,.7,.4,1.2)}',
      '.dshn-switch[data-on="true"]{background:var(--dsw-alias-state-business-primary,#4c7ef3);box-shadow:none}',
      '.dshn-switch[data-on="true"]::after{transform:translateX(16px)}',
      '.dshn-settings-row:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#4c7ef3);outline-offset:-2px}',
      '.dshn-settings-field{display:flex;flex-direction:column;gap:6px;background:transparent}',
      '.dshn-settings-input,.dshn-settings-select{width:100%;box-sizing:border-box;height:40px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:11px;padding:0 12px;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1c1c1e);font-family:inherit;font-size:13px;line-height:38px;transition:border-color .14s ease,box-shadow .14s ease}',
      '.dshn-settings-input::placeholder{color:var(--dsw-alias-label-tertiary,#8a8f98)}',
      '.dshn-settings-input:focus,.dshn-settings-select:focus{outline:none;border-color:var(--dsw-alias-state-business-primary,#4c7ef3);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-business-primary,#4c7ef3) 18%,transparent)}',
      '.dshn-seg{display:inline-flex;gap:2px;padding:3px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:11px;background:var(--dsw-alias-bg-layer-1,rgba(0,0,0,.03));align-self:flex-start}',
      '.dshn-seg-btn{border:none;background:transparent;color:var(--dsw-alias-label-secondary,#5b616b);border-radius:8px;padding:5px 14px;font-family:inherit;font-size:12px;line-height:18px;cursor:pointer;transition:background .14s ease,color .14s ease}',
      '.dshn-seg-btn:hover{color:var(--dsw-alias-label-primary,#1c1c1e)}',
      '.dshn-seg-btn.dshn-seg-on{background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1c1c1e);font-weight:500;box-shadow:0 1px 3px rgba(0,0,0,.14)}',
      '.dshn-settings-actions{display:flex;flex-wrap:wrap;gap:8px}',
      '.dshn-settings-btn{display:inline-flex;align-items:center;justify-content:center;height:34px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05));color:var(--dsw-alias-label-primary,#1c1c1e);border-radius:10px;padding:0 14px;font-family:inherit;font-size:13px;line-height:18px;cursor:pointer;transition:background .14s ease,border-color .14s ease}',
      '.dshn-settings-btn:hover{background:var(--dsw-alias-interactive-bg-hover-solid,rgba(0,0,0,.1))}',
      '.dshn-settings-btn:disabled{opacity:.55;cursor:not-allowed}',
      '.dshn-settings-btn.dshn-settings-btn-primary{background:var(--dsw-alias-state-business-primary,#4c7ef3);border-color:transparent;color:#fff}',
      '.dshn-settings-btn.dshn-settings-btn-primary:hover{filter:brightness(.95)}',
      '.dshn-bind{display:flex;flex-direction:column;gap:10px}',
      '.dshn-bind-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}',
      '.dshn-bind-hint{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#5b616b)}',
      '.dshn-bind-panel{display:flex;flex-direction:column;gap:8px;padding:12px 14px;border:1px dashed var(--dsw-alias-border-l2,rgba(0,0,0,.14));border-radius:12px;background:var(--dsw-alias-bg-base,rgba(0,0,0,.015))}',
      '.dshn-bind-code{font-family:var(--dsw-font-mono,ui-monospace,Menlo,Consolas,monospace);font-size:22px;font-weight:600;line-height:28px;letter-spacing:6px;color:var(--dsw-alias-label-primary,#1c1c1e)}',
      '.dshn-bind-msg{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#5b616b);word-break:break-word}',
      '.dshn-bind-msg.dshn-bind-error{color:var(--dsw-alias-state-error-primary,#d64545)}',
      '.dshn-bind-msg.dshn-bind-ok{color:var(--dsw-alias-state-success-primary,#2fa95e)}',
      '.dshn-settings-warn{margin:0;font-size:12px;line-height:17px;color:var(--dsw-alias-state-warn-primary,#d9822b)}',
      '.dshn-settings-logHead{display:flex;align-items:center;gap:12px;justify-content:space-between}',
      '.dshn-settings-logPad{padding:8px 12px}',
      '.dshn-settings-btn-small{height:28px;padding:0 10px;font-size:12px}',
      '.dshn-settings-log{display:flex;flex-direction:column;gap:6px;max-height:320px;overflow-y:auto;padding:10px 12px}',
      '.dshn-log-empty{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,#8a8f98)}',
      '.dshn-log-row{display:flex;gap:8px;align-items:baseline;padding:6px 10px;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08));border-radius:8px;background:var(--dsw-alias-bg-layer-1,rgba(0,0,0,.02));font-size:12px;line-height:17px}',
      '.dshn-log-time{flex:none;font-family:var(--dsw-font-mono,ui-monospace,Menlo,Consolas,monospace);font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8f98);white-space:nowrap}',
      '.dshn-log-title{flex:none;max-width:170px;font-weight:500;color:var(--dsw-alias-label-primary,#1c1c1e);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.dshn-log-body{flex:1;min-width:0;color:var(--dsw-alias-label-secondary,#5b616b);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.dshn-log-channel{flex:none;color:var(--dsw-alias-label-tertiary,#8a8f98);white-space:nowrap}',
      // —— 提示音效选择 ——
      ".dshn-sound-pad{display:flex;flex-direction:column;gap:16px;padding:18px 20px 20px;user-select:none;-webkit-user-select:none}",
      ".dshn-sound-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding-bottom:14px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.07))}",
      ".dshn-sound-headText{display:flex;flex-direction:column;gap:4px;min-width:0}",
      ".dshn-sound-headTitle{font-size:15px;font-weight:600;line-height:21px;color:var(--dsw-alias-label-primary,#1c1c1e)}",
      ".dshn-sound-headDesc{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,#8a8f98)}",
      ".dshn-sound-current{flex:none;display:inline-flex;align-items:center;gap:6px;max-width:100%;padding:5px 11px;border-radius:999px;font-size:12px;line-height:18px;font-weight:500;color:var(--dsw-alias-state-business-primary,#4c7ef3);background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4c7ef3) 11%,transparent)}",
      ".dshn-sound-currentText{min-width:0;max-width:200px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
      ".dshn-sound-group{display:flex;flex-direction:column;gap:10px}",
      ".dshn-sound-label{display:flex;align-items:center;gap:7px;font-size:12px;font-weight:600;line-height:18px;color:var(--dsw-alias-label-secondary,#5b616b)}",
      ".dshn-sound-count{font-size:11px;font-weight:500;line-height:17px;padding:0 6px;border-radius:999px;color:var(--dsw-alias-label-tertiary,#8a8f98);background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05))}",
      ".dshn-sound-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;user-select:none;-webkit-user-select:none}",
      "@media (max-width:560px){.dshn-sound-grid{grid-template-columns:1fr}}",
      ".dshn-sound-tile{position:relative;display:flex;align-items:center;gap:12px;min-width:0;padding:12px;border:1.5px solid var(--dsw-alias-border-l1,rgba(0,0,0,.09));border-radius:14px;background:var(--dsw-alias-bg-base,#fff);cursor:pointer;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;touch-action:manipulation;transition:border-color .16s ease,background .16s ease,box-shadow .16s ease,transform .12s ease}",
      ".dshn-sound-tile:hover{border-color:var(--dsw-alias-border-l3,rgba(0,0,0,.2));background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.03));box-shadow:0 3px 10px rgba(0,0,0,.05)}",
      ".dshn-sound-tile:active{transform:scale(.985)}",
      ".dshn-sound-tile:focus{outline:none;border-color:var(--dsw-alias-state-business-primary,#4c7ef3)}",
      ".dshn-sound-tile-on,.dshn-sound-tile-on:hover{border-color:var(--dsw-alias-state-business-primary,#4c7ef3);background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4c7ef3) 8%,var(--dsw-alias-bg-base,#fff));box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-business-primary,#4c7ef3) 14%,transparent)}",
      ".dshn-sound-dot{flex:none;width:40px;height:40px;border-radius:12px;display:inline-flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-secondary,#5b616b);background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05));pointer-events:none}",
      ".dshn-sound-dot-on{background:var(--dsw-alias-state-business-primary,#4c7ef3);color:#fff}",
      ".dshn-sound-dot-play{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4c7ef3) 14%,transparent);color:var(--dsw-alias-state-business-primary,#4c7ef3)}",
      ".dshn-sound-main{flex:1;min-width:0;display:flex;flex-direction:column;align-items:flex-start;gap:3px;padding:0;pointer-events:none;user-select:none;-webkit-user-select:none}",
      ".dshn-sound-main:focus{outline:none}",
      ".dshn-sound-check{flex:none;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;margin-left:2px;border-radius:50%;background:var(--dsw-alias-state-business-primary,#4c7ef3);color:#fff}",
      ".dshn-sound-title{display:flex;align-items:center;gap:6px;min-width:0;max-width:100%}",
      ".dshn-sound-name{font-size:13px;font-weight:600;line-height:19px;color:var(--dsw-alias-label-primary,#1c1c1e);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
      ".dshn-sound-tag{flex:none;font-size:10px;line-height:15px;padding:0 6px;border-radius:999px;color:var(--dsw-alias-label-secondary,#5b616b);background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05))}",
      ".dshn-sound-desc{font-size:11.5px;line-height:16px;color:var(--dsw-alias-label-tertiary,#8a8f98);max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
      ".dshn-sound-actions{display:inline-flex;align-items:center;gap:5px;flex:none;position:relative;z-index:1}",
      ".dshn-sound-play{flex:none;display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;padding:0;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary,#5b616b);cursor:pointer;transition:background .14s ease,color .14s ease,transform .1s ease}",
      ".dshn-sound-play:hover{background:var(--dsw-alias-interactive-bg-hover-solid,rgba(0,0,0,.09));color:var(--dsw-alias-label-primary,#1c1c1e)}",
      ".dshn-sound-play:active{transform:scale(.94)}",
      ".dshn-sound-play-on{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4c7ef3) 14%,transparent);border-color:transparent;color:var(--dsw-alias-state-business-primary,#4c7ef3)}",
      ".dshn-sound-del{flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:none;border-radius:8px;background:transparent;color:var(--dsw-alias-label-tertiary,#8a8f98);cursor:pointer;transition:background .14s ease,color .14s ease}",
      ".dshn-sound-del:hover{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#d64545) 12%,transparent);color:var(--dsw-alias-state-error-primary,#d64545)}",
      ".dshn-sound-confirm{flex:none;display:inline-flex;align-items:center;gap:4px}",
      ".dshn-sound-confirm-yes,.dshn-sound-confirm-no{height:26px;padding:0 8px;border-radius:8px;font-family:inherit;font-size:11px;line-height:16px;cursor:pointer;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-secondary,#5b616b)}",
      ".dshn-sound-confirm-yes{border-color:transparent;background:var(--dsw-alias-state-error-primary,#d64545);color:#fff}",
      ".dshn-sound-confirm-yes:hover,.dshn-sound-confirm-no:hover{filter:brightness(.95)}",
      ".dshn-sound-custom{display:flex;flex-direction:column;gap:10px}",
      ".dshn-sound-import{display:flex;align-items:center;gap:12px;padding:13px 14px;border:1.5px dashed var(--dsw-alias-border-l3,rgba(0,0,0,.2));border-radius:14px;background:rgba(0,0,0,.015);cursor:pointer;transition:border-color .15s ease,background .15s ease}",
      ".dshn-sound-import:hover{border-color:var(--dsw-alias-state-business-primary,#4c7ef3);background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4c7ef3) 5%,transparent)}",
      ".dshn-sound-import-busy{opacity:.65;cursor:progress}",
      ".dshn-sound-file{display:none}",
      ".dshn-sound-import-icon{flex:none;width:38px;height:38px;display:inline-flex;align-items:center;justify-content:center;border-radius:11px;background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4c7ef3) 10%,transparent);color:var(--dsw-alias-state-business-primary,#4c7ef3)}",
      ".dshn-sound-importText{display:flex;flex-direction:column;gap:3px;min-width:0;flex:1}",
      ".dshn-sound-importTitle{font-size:13px;font-weight:600;line-height:19px;color:var(--dsw-alias-label-primary,#1c1c1e)}",
      ".dshn-sound-importHint{font-size:11.5px;line-height:17px;color:var(--dsw-alias-label-tertiary,#8a8f98)}",
      ".dshn-sound-import-btn{flex:none;display:inline-flex;align-items:center;justify-content:center;height:30px;padding:0 12px;border-radius:9px;font-size:12px;font-weight:500;color:var(--dsw-alias-state-business-primary,#4c7ef3);background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4c7ef3) 10%,transparent)}",
      ".dshn-sound-msg{font-size:12px;line-height:18px;padding:8px 11px;border-radius:9px;color:var(--dsw-alias-state-success-primary,#2fa95e);background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#2fa95e) 10%,transparent);word-break:break-word}",
      ".dshn-sound-msg-error{color:var(--dsw-alias-state-error-primary,#d64545);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#d64545) 10%,transparent)}",
      ".dshn-sound-note{font-size:11.5px;line-height:18px;color:var(--dsw-alias-state-warn-primary,#d9822b)}",
      ".dshn-eq-bar{animation:dshn-eq .9s ease-in-out infinite}",
      ".dshn-eq-2{animation-delay:.15s}",
      ".dshn-eq-3{animation-delay:.3s}",
      "@keyframes dshn-eq{0%,100%{opacity:.4}50%{opacity:1}}",
    ].join('\n')
    ;(function () {
      if (typeof document === 'undefined') return
      // HMR 热更新插件模块时，旧的 <style> 标签仍留在页面里：必须同步最新 CSS，不能见到已有标签就跳过
      var tag = document.querySelector('style[data-dsh-notify-css]')
      if (!tag) {
        tag = document.createElement('style')
        tag.setAttribute('data-dsh-notify-css', '1')
        document.head.appendChild(tag)
      }
      if (tag.textContent !== CSS) tag.textContent = CSS
    })()

    // ------------------------------------------------------------------
    // 通知 store（外部数据源，供 useSyncExternalStore 消费）
    // ------------------------------------------------------------------
    // 普通 Toast 的堆叠上限（常驻卡片不计入）。
    var MAX_EPHEMERAL = 4

    function createToastStore() {
      var toasts = []
      var listeners = new Set()
      var seq = 0
      function emit() {
        listeners.forEach(function (fn) {
          try { fn() } catch (e) { /* ignore */ }
        })
      }
      function removeById(id) {
        var next = toasts.filter(function (t) { return t.id !== id })
        if (next.length !== toasts.length) {
          toasts = next
          emit()
        }
      }
      // 上限只针对「会自己消失」的普通 Toast；待审批 / 待回答的卡片必须常驻，
      // 否则一次多题的问题会被后来的完成通知挤掉，用户还没作答卡片就没了。
      function trimToasts(list) {
        var ephemeral = list.filter(function (t) { return t.autoDismiss !== false })
        if (ephemeral.length <= MAX_EPHEMERAL) return list
        var drop = new Set(ephemeral.slice(0, ephemeral.length - MAX_EPHEMERAL).map(function (t) { return t.id }))
        return list.filter(function (t) { return !drop.has(t.id) })
      }
      return {
        getSnapshot: function () { return toasts },
        subscribe: function (fn) {
          listeners.add(fn)
          return function () { listeners.delete(fn) }
        },
        push: function (t) {
          var item = Object.assign({}, t, { id: 'dshn-' + (++seq), createdAt: Date.now() })
          toasts = trimToasts(toasts.concat(item))
          emit()
          if (item.autoDismiss !== false) {
            window.setTimeout(function () { removeById(item.id) }, item.duration || 7000)
          }
          return item
        },
        remove: function (id) { removeById(id) },
        // 按业务 key 撤掉 Toast：待办在别处（审批面板 / 其它页面）被应答或取消时用
        removeByKey: function (key) {
          var hit = toasts.filter(function (t) { return t.toastKey === key })
          for (var i = 0; i < hit.length; i++) removeById(hit[i].id)
        }
      }
    }

    // ------------------------------------------------------------------
    // React 组件
    // ------------------------------------------------------------------
    function iconSvg(kind) {
      var cls = 'dshn-icon'
      if (kind === 'approval') {
        return React.createElement('svg', { className: cls, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' },
          React.createElement('path', { d: 'M8 1.8 13 4v4.2c0 2.6-2 5-5 6-3-1-5-3.4-5-6V4l5-2.2Z' }),
          React.createElement('path', { d: 'M5.8 8.2 7.3 9.7l3-3.2' }))
      }
      if (kind === 'question' || kind === 'plan') {
        return React.createElement('svg', { className: cls, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' },
          React.createElement('path', { d: 'M2.4 3.2h11.2v7.2H8.2L5 13.2v-2.8H2.4z' }),
          React.createElement('path', { d: 'M8 5.4c.9-.9 2.1-.2 2.1.7 0 .9-1.1 1-1.1 1.8' }),
          React.createElement('circle', { cx: 8, cy: 9.3, r: .5, fill: 'currentColor', stroke: 'none' }))
      }
      if (kind === 'success') {
        return React.createElement('svg', { className: cls, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' },
          React.createElement('circle', { cx: 8, cy: 8, r: 6.2 }),
          React.createElement('path', { d: 'M5.2 8.2 7.2 10.2 11 6.4' }))
      }
      if (kind === 'error') {
        return React.createElement('svg', { className: cls, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' },
          React.createElement('circle', { cx: 8, cy: 8, r: 6.2 }),
          React.createElement('path', { d: 'M6 6l4 4M10 6l-4 4' }))
      }
      return React.createElement('svg', { className: cls, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' },
        React.createElement('path', { d: 'M8 2.2c-2.4 0-4 1.6-4 3.6 0 2.4-.9 3.6-1.3 4.4-.3.6.1 1.2.8 1.2h9c.7 0 1.1-.6.8-1.2-.4-.8-1.3-2-1.3-4.4 0-2-1.6-3.6-4-3.6Z' }),
        React.createElement('path', { d: 'M6.4 12.6a1.7 1.7 0 0 0 3.2 0' }))
    }

    function ToastItem(props) {
      var toast = props.toast
      var onClose = props.onClose
      return React.createElement('div',
        { className: 'dshn-toast dshn-' + (toast.kind || 'info'), 'data-dsh-plugin': 'notify' },
        React.createElement('div', { className: 'dshn-head' },
          iconSvg(toast.kind || 'info'),
          React.createElement('span', { className: 'dshn-title', title: toast.title }, toast.title),
          React.createElement('button', { type: 'button', className: 'dshn-close', 'aria-label': '关闭', onClick: onClose }, '×')),
        // 自定义内容区（如可作答的问题卡片）优先；否则退回普通正文
        toast.renderBody
          ? toast.renderBody(toast)
          : React.createElement('div',
              { className: 'dshn-body' + (toast.onOpen ? ' dshn-clickable' : ''), onClick: toast.onOpen || undefined, title: toast.onOpen ? '点击打开会话' : undefined },
              toast.body),
        toast.actions && toast.actions.length
          ? React.createElement('div', { className: 'dshn-actions' },
              toast.actions.map(function (a, i) {
                return React.createElement('button', {
                  key: i,
                  type: 'button',
                  className: 'dshn-btn' + (a.primary ? ' dshn-btn-primary' : '') + (a.danger ? ' dshn-btn-danger' : ''),
                  onClick: a.onClick
                }, a.label)
              }))
          : null
      )
    }

    // ------------------------------------------------------------------
    // 可作答的问题卡片
    // ------------------------------------------------------------------
    // 与官方 QuestionComposer 对齐的语义（DSH 0.2.x）：
    //   * 选项标签可能带「(推荐) /（推荐）/(recommended)」后缀，展示时剥掉，
    //     但提交给服务端时必须用**原始标签**（服务端按 label 精确匹配）。
    //   * 单选默认预选「推荐」项；多选预选所有推荐项。与官方初始 draft 一致。
    //   * 提交载荷：{ answers: [{ id, selected: string[], custom?: string }] }
    //       - 自由输入时 selected 置空，改填 custom（单选场景）；
    //       - 多选时 selected 保留，custom 追加。
    //   * 放弃走 interaction.dismiss()（等价于官方「拒绝 / 取消」）。
    var RECOMMENDED_SUFFIX = /\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i

    function parseRecommendedLabel(label) {
      var s = String(label == null ? '' : label)
      if (RECOMMENDED_SUFFIX.test(s)) return { label: s.replace(RECOMMENDED_SUFFIX, ''), recommended: true }
      return { label: s, recommended: false }
    }

    function initialDraft(question) {
      var options = Array.isArray(question && question.options) ? question.options : []
      var labels = options.map(function (o) { return String(o && o.label != null ? o.label : '') })
      var recommended = (question && question.multiSelect === true ? labels : labels.slice(0, 1))
        .filter(function (l) { return parseRecommendedLabel(l).recommended })
      return { selected: recommended, custom: '', skipped: false }
    }

    function QuestionCard(props) {
      var h = React.createElement
      var questions = props.questions || []
      var onSubmit = props.onSubmit
      var onReject = props.onReject
      var rejectedLabel = props.rejectLabel || '拒绝'

      var indexState = React.useState(0)
      var index = indexState[0]
      var setIndex = indexState[1]

      var draftsState = React.useState(function () {
        return questions.map(initialDraft)
      })
      var drafts = draftsState[0]
      var setDrafts = draftsState[1]

      var busyState = React.useState(false)
      var busy = busyState[0]
      var setBusy = busyState[1]

      var errorState = React.useState('')
      var error = errorState[0]
      var setError = errorState[1]

      var question = questions[index] || {}
      var draft = drafts[index] || { selected: [], custom: '', skipped: false }
      var options = Array.isArray(question.options) ? question.options : []
      var multi = question.multiSelect === true
      var isLast = index >= questions.length - 1

      function update(update0) {
        setDrafts(function (prev) {
          return prev.map(function (item, i) { return i === index ? update0(item) : item })
        })
        setError('')
      }

      function toggle(label) {
        update(function (current) {
          if (!multi) return { selected: [label], custom: '', skipped: false }
          var has = current.selected.indexOf(label) >= 0
          return {
            selected: has
              ? current.selected.filter(function (l) { return l !== label })
              : current.selected.concat(label),
            custom: current.custom,
            skipped: false
          }
        })
      }

      function setCustom(value) {
        update(function (current) {
          // 单选时一旦开始自由输入，官方会清空已选选项（二者互斥）
          return { selected: multi ? current.selected : [], custom: value, skipped: false }
        })
      }

      function answered(item) {
        return item.selected.length > 0 || String(item.custom).trim() !== ''
      }

      function submit(values) {
        if (busy) return
        if (!answered(values[index])) {
          setError('请选择一个选项，或直接输入答案')
          return
        }
        if (!isLast) {
          setIndex(index + 1)
          setError('')
          return
        }
        var answers = questions.map(function (item, i) {
          var value = values[i]
          if (!value || value.skipped) return { id: item.id, selected: [] }
          var custom = String(value.custom || '').trim()
          var selected = custom === '' || item.multiSelect === true ? value.selected.slice() : []
          var payload = { id: item.id, selected: selected }
          if (custom !== '') payload.custom = custom
          return payload
        })
        setBusy(true)
        setError('')
        Promise.resolve()
          .then(function () { return onSubmit({ answers: answers }) })
          .then(function () { setBusy(false) })
          .catch(function (err) {
            setBusy(false)
            setError('提交失败：' + String((err && err.message) || err || '未知错误'))
          })
      }

      function onKeyDown(event) {
        // 中文输入法组字中的回车不能当作提交（否则选词会把半句话发出去）
        if (event.key !== 'Enter' || event.shiftKey) return
        if (event.nativeEvent && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) return
        event.preventDefault()
        submit(drafts)
      }

      function reject() {
        if (busy) return
        setBusy(true)
        Promise.resolve()
          .then(function () { return onReject() })
          .catch(function (err) {
            setBusy(false)
            setError('取消失败：' + String((err && err.message) || err || '未知错误'))
          })
      }

      var children = []

      if (questions.length > 1) {
        children.push(h('div', { className: 'dshn-q-step', key: 'step' },
          '第 ' + (index + 1) + ' / ' + questions.length + ' 题' +
          (question.header ? ' · ' + String(question.header) : '')))
      } else if (question.header) {
        children.push(h('div', { className: 'dshn-q-step', key: 'step' }, String(question.header)))
      }

      children.push(h('div', { className: 'dshn-q-text', key: 'text' },
        String(question.question || '请选择或输入你的回答')))

      var optionNodes = options.map(function (option, i) {
        var raw = String(option && option.label != null ? option.label : '')
        var display = parseRecommendedLabel(raw)
        var on = draft.selected.indexOf(raw) >= 0
        return h('button', {
          key: 'opt' + i,
          type: 'button',
          className: 'dshn-q-opt' + (on ? ' dshn-q-opt-on' : ''),
          'aria-pressed': on ? 'true' : 'false',
          disabled: busy,
          onClick: function () { toggle(raw) }
        },
          h('span', null, display.label + (display.recommended ? '（推荐）' : '')),
          option && option.description
            ? h('span', { className: 'dshn-q-optDesc' }, String(option.description))
            : null)
      })

      if (optionNodes.length > 0) {
        children.push(h('div', { className: 'dshn-q-scroll', key: 'opts' },
          h('div', { className: 'dshn-q-opts' }, optionNodes)))
      }

      children.push(h('input', {
        key: 'input',
        type: 'text',
        className: 'dshn-q-input',
        value: draft.custom,
        disabled: busy,
        placeholder: options.length > 0 ? '也可自行输入答案，回车提交' : '输入答案，回车提交',
        onChange: function (event) { setCustom(event.target.value) },
        onKeyDown: onKeyDown
      }))

      if (error) children.push(h('div', { className: 'dshn-q-error', key: 'err' }, error))

      var foot = []
      foot.push(h('span', { className: 'dshn-q-hint', key: 'hint' },
        index > 0 ? '' : (options.length > 0 ? '选一项或直接输入' : '回车提交')))
      if (index > 0) {
        foot.push(h('button', {
          key: 'prev',
          type: 'button',
          className: 'dshn-btn',
          disabled: busy,
          onClick: function () { setIndex(index - 1); setError('') }
        }, '上一题'))
      }
      foot.push(h('button', {
        key: 'reject',
        type: 'button',
        className: 'dshn-btn dshn-btn-danger',
        disabled: busy,
        onClick: reject
      }, rejectedLabel))
      foot.push(h('button', {
        key: 'submit',
        type: 'button',
        className: 'dshn-btn dshn-btn-primary',
        disabled: busy,
        onClick: function () { submit(drafts) }
      }, busy ? '提交中…' : (isLast ? '提交' : '下一题')))
      children.push(h('div', { className: 'dshn-q-foot', key: 'foot' }, foot))

      return h('div', { className: 'dshn-q' }, children)
    }

    function ToastHost(props) {
      var store = props.store
      var toasts = React.useSyncExternalStore(store.subscribe, store.getSnapshot)
      return React.createElement('div', { className: 'dshn-root' },
        toasts.map(function (t) {
          return React.createElement(ToastItem, {
            key: t.id,
            toast: t,
            onClose: function () { store.remove(t.id) }
          })
        }))
    }

    // ------------------------------------------------------------------
    // 工具函数
    // ------------------------------------------------------------------
    function clip(text, max) {
      var s = String(text || '')
      if (s.length <= max) return s
      return s.slice(0, max - 1) + '…'
    }

    function titleOf(list, sessionId, fallback) {
      return 'DSH-' + sessionTitleOf(list, sessionId, fallback)
    }

    function sessionTitleOf(list, sessionId, fallback) {
      try {
        var row = list && list.byId && list.byId[sessionId]
        if (row && row.displayTitle) return row.displayTitle
      } catch (e) { /* ignore */ }
      return fallback || 'DeepSeek Harness'
    }

    // ---- 提示音效 ----
    // 内置音效元数据（与服务端 lib/sounds.js 保持一致），服务端列表未到达前先用它渲染。
    var SOUND_DEFAULT_ID = 'chime'
    var SOUND_FALLBACK_LIST = [
      { id: 'chime', name: '清脆叮咚', desc: '经典双音铃铛，余韵自然', custom: false },
      { id: 'bell', name: '明亮铃音', desc: '清亮的小铃铛，短促醒目', custom: false },
      { id: 'glass', name: '玻璃风铃', desc: '三声错落的高频轻响', custom: false },
      { id: 'marimba', name: '木琴轻敲', desc: '温暖的木质音色', custom: false },
      { id: 'bubble', name: '气泡轻弹', desc: '俏皮的上升泡泡音', custom: false },
      { id: 'drop', name: '清泉水滴', desc: '两滴清脆的水滴声', custom: false },
      { id: 'rise', name: '上行三音', desc: '三连音上行提醒', custom: false },
      { id: 'soft', name: '柔和提示', desc: '轻柔和弦，安静不打扰', custom: false }
    ]
    var SOUND_EXTENSIONS = ['mp3', 'ogg', 'oga', 'opus', 'wav', 'aac', 'm4a', 'flac', 'wma', 'aiff', 'aif', 'aifc']
    var SOUND_MAX_BYTES = 15 * 1024 * 1024
    var SOUND_MAX_CONCURRENT = 6
    var soundPreviewRuntime = { seq: 0 }

    function soundUrl(id) {
      return '/dsh-notify/sound?id=' + encodeURIComponent(String(id || SOUND_DEFAULT_ID))
    }

    // 播放通知音效：每条通知都 new 一个独立的 Audio 实例，绝不复用/打断上一条；
    // 正在播放的实例保存在 window.__dshNotifyAudios，避免被垃圾回收导致半途静音。
    function playSound(soundId) {
      try {
        if (typeof Audio === 'undefined') return null
        var el = new Audio(soundUrl(soundId))
        try { el.preload = 'auto'; el.volume = 0.85 } catch (e) { /* ignore */ }
        var active = window.__dshNotifyAudios
        if (!active) { active = []; window.__dshNotifyAudios = active }
        while (active.length >= SOUND_MAX_CONCURRENT) {
          var old = active.shift()
          try { if (typeof old.pause === 'function') old.pause() } catch (e) { /* ignore */ }
        }
        active.push(el)
        var released = false
        var release = function () {
          if (released) return
          released = true
          var i = active.indexOf(el)
          if (i >= 0) active.splice(i, 1)
        }
        if (typeof el.addEventListener === 'function') {
          el.addEventListener('ended', release)
          el.addEventListener('error', release)
        }
        var p = el.play()
        if (p && typeof p.catch === 'function') {
          p.catch(function (err) {
            release()
            // 浏览器自动播放策略拦截（通常是页面还没被用户点过，或后台标签页未激活）：
            // 记下这次错过的播放，等用户下一次点击/按键时补播一次（15 秒内有效）。
            if (!window.__dshNotifyUnlockBound && typeof window.addEventListener === 'function') {
              window.__dshNotifyUnlockBound = true
              var replay = function () {
                try {
                  window.removeEventListener('pointerdown', replay)
                  window.removeEventListener('keydown', replay)
                } catch (e) { /* ignore */ }
                window.__dshNotifyUnlockBound = false
                var pending = window.__dshNotifyPendingSound
                window.__dshNotifyPendingSound = null
                if (pending && Date.now() - pending.at < 15000) playSound(pending.id)
              }
              try {
                window.addEventListener('pointerdown', replay)
                window.addEventListener('keydown', replay)
              } catch (e) { window.__dshNotifyUnlockBound = false }
            }
            window.__dshNotifyPendingSound = { id: soundId, at: Date.now() }
            if (typeof console !== 'undefined' && console.warn) {
              if (!window.__dshNotifyPlayWarnAt || Date.now() - window.__dshNotifyPlayWarnAt > 60000) {
                window.__dshNotifyPlayWarnAt = Date.now()
                console.warn('[dsh-notify] 浏览器拦截了提示音播放（自动播放策略），下次点击页面时会补播；也可点此先点一下「测试应用内通知」解锁声音')
              }
            }
          })
        }
        return el
      } catch (e) { return null }
    }

    function sleep(ms) {
      return new Promise(function (resolve) { window.setTimeout(resolve, ms) })
    }

    // 图标（16 视图盒的线性小图标，统一 currentColor）
    function soundIcon(kind, size) {
      var base = {
        className: 'dshn-sicon',
        width: size || 16,
        height: size || 16,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true'
      }
      if (kind === 'play') {
        return React.createElement('svg', Object.assign({}, base, { fill: 'currentColor', stroke: 'none' }),
          React.createElement('path', { d: 'M5.4 3.6v8.8L12 8 5.4 3.6Z' }))
      }
      if (kind === 'wave') {
        return React.createElement('svg', Object.assign({}, base, { stroke: 'none', fill: 'currentColor' }),
          React.createElement('rect', { className: 'dshn-eq-bar dshn-eq-1', x: 2.4, y: 4.4, width: 2.2, height: 7.2, rx: 1.1 }),
          React.createElement('rect', { className: 'dshn-eq-bar dshn-eq-2', x: 6.9, y: 2.6, width: 2.2, height: 10.8, rx: 1.1 }),
          React.createElement('rect', { className: 'dshn-eq-bar dshn-eq-3', x: 11.4, y: 5.4, width: 2.2, height: 5.2, rx: 1.1 }))
      }
      if (kind === 'upload') {
        return React.createElement('svg', base,
          React.createElement('path', { d: 'M8 10V3.4' }),
          React.createElement('path', { d: 'M5.2 6 8 3.2 10.8 6' }),
          React.createElement('path', { d: 'M3 10.4v1.8c0 .7.5 1.2 1.2 1.2h7.6c.7 0 1.2-.5 1.2-1.2v-1.8' }))
      }
      if (kind === 'trash') {
        return React.createElement('svg', base,
          React.createElement('path', { d: 'M3 4.8h10' }),
          React.createElement('path', { d: 'M6.2 4.8V3.4h3.6v1.4' }),
          React.createElement('path', { d: 'M4.6 4.8 5.2 13h5.6l.6-8.2' }),
          React.createElement('path', { d: 'M6.8 7v3.6M9.2 7v3.6' }))
      }
      if (kind === 'check') {
        return React.createElement('svg', base,
          React.createElement('path', { d: 'M3.4 8.3l3 3 6.2-6.6' }))
      }
      if (kind === 'x') {
        return React.createElement('svg', base,
          React.createElement('path', { d: 'M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6' }))
      }
      // bell
      return React.createElement('svg', base,
        React.createElement('path', { d: 'M8 2.2c-2.4 0-4 1.6-4 3.6 0 2.4-.9 3.6-1.3 4.4-.3.6.1 1.2.8 1.2h9c.7 0 1.1-.6.8-1.2-.4-.8-1.3-2-1.3-4.4 0-2-1.6-3.6-4-3.6Z' }),
        React.createElement('path', { d: 'M6.4 12.6a1.7 1.7 0 0 0 3.2 0' }))
    }

    // ------------------------------------------------------------------
    // 设置面板（DSH Web UI 设置里的「通知」页）
    // ------------------------------------------------------------------
    var NOTIFY_DEFAULTS = {
      enabled: true,
      inApp: true,
      sound: true,
      soundId: 'chime',
      native: true,
      newSession: true,
      approval: true,
      question: true,
      taskComplete: true,
      taskInterrupted: true,
      jobs: true,
      qqEnabled: false,
      qqIncludeOutput: false,
      qqAppId: '',
      qqAppSecret: '',
      qqOpenIdType: 'group',
      qqOpenId: ''
    }

    var LOCALE_NS = 'dsh-notify'
    var LOCALE_ZH = {
      nav: '通知',
      desc: '管理 dsh-notify 通知行为：焦点在 DSH 内使用应用内通知，失焦时使用系统原生通知（Windows / macOS）。'
    }
    var LOCALE_EN = {
      nav: 'Notifications',
      desc: 'Manage dsh-notify notifications: in-app toasts while focused, native system toasts (Windows / macOS) while unfocused.'
    }

    // ---- 通知日志（localStorage 持久化，上限 100 条） ----
    var LOG_KEY = 'dshn:log'
    var NOTIFIED_KEY = 'dshn:notified'
    var logListeners = new Set()
    var logSnapshot = []
    function loadLog() {
      try {
        var raw = localStorage.getItem(LOG_KEY)
        var arr = raw ? JSON.parse(raw) : []
        return Array.isArray(arr) ? arr : []
      } catch (e) { return [] }
    }
    function saveLog(arr) {
      try { localStorage.setItem(LOG_KEY, JSON.stringify(arr.slice(-100))) } catch (e) { /* ignore */ }
    }
    function refreshLog() {
      logSnapshot = loadLog()
      logListeners.forEach(function (fn) { try { fn() } catch (e) { /* ignore */ } })
    }
    function pushLog(entry) {
      var arr = loadLog()
      arr.push(entry)
      saveLog(arr)
      refreshLog()
    }
    function clearLog() {
      try { localStorage.removeItem(LOG_KEY) } catch (e) { /* ignore */ }
      refreshLog()
    }
    var logStore = {
      getSnapshot: function () { return logSnapshot },
      subscribe: function (fn) {
        logListeners.add(fn)
        return function () { logListeners.delete(fn) }
      }
    }
    refreshLog()

    // ---- 已通知去重（重启后不再重复通知同一事件） ----
    function loadNotified() {
      try {
        var raw = localStorage.getItem(NOTIFIED_KEY)
        var o = raw ? JSON.parse(raw) : {}
        return o && typeof o === 'object' ? o : {}
      } catch (e) { return {} }
    }
    function wasNotified(key) {
      var o = loadNotified()
      return !!o[key]
    }
    function markNotified(key) {
      var o = loadNotified()
      o[key] = Date.now()
      var keys = Object.keys(o)
      if (keys.length > 600) {
        var cutoff = Date.now() - 7 * 864e5
        for (var i = 0; i < keys.length; i++) {
          if (o[keys[i]] < cutoff) delete o[keys[i]]
        }
      }
      try { localStorage.setItem(NOTIFIED_KEY, JSON.stringify(o)) } catch (e) { /* ignore */ }
    }

    // 时间格式：2026-08-23 22:45:01 GMT+8（按本地时区偏移推导）
    function formatNotifyTime(ts) {
      try {
        var d = new Date(ts)
        var pad = function (n) { return n < 10 ? '0' + n : String(n) }
        var off = -d.getTimezoneOffset()
        var sign = off >= 0 ? '+' : '-'
        var abs = Math.abs(off)
        var tz = 'GMT' + sign + (abs % 60 === 0 ? String(abs / 60) : (abs / 60).toFixed(1).replace(/\.0$/, ''))
        return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
          ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) + ' ' + tz
      } catch (e) { return String(ts) }
    }

    // 通知正文里的短时间戳：YY/MM/DD HH:MM GMT+本地时区（如 26/12/27 17:10 GMT+8）
    function formatShortTime(ts) {
      try {
        var d = new Date(typeof ts === 'number' ? ts : Date.now())
        if (isNaN(d.getTime())) d = new Date()
        var pad = function (n) { return n < 10 ? '0' + n : String(n) }
        var off = -d.getTimezoneOffset()
        var sign = off >= 0 ? '+' : '-'
        var abs = Math.abs(off)
        var hours = Math.floor(abs / 60)
        var mins = abs % 60
        var tz = 'GMT' + sign + hours + (mins ? ':' + pad(mins) : '')
        return pad(d.getFullYear() % 100) + '/' + pad(d.getMonth() + 1) + '/' + pad(d.getDate()) +
          ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ' ' + tz
      } catch (e) { return '' }
    }

    // 给通知正文统一追加本地时间戳（YY/MM/DD HH:MM GMT+本地时区），并按上限截断正文，
    // 保证时间戳不会被截掉。应用内 / 系统原生 / QQ 三个通道共用同一份正文。
    function withTime(text, ts, max) {
      var body = String(text || '')
      var stamp = formatShortTime(typeof ts === 'number' ? ts : Date.now())
      var limit = max || 200
      if (!stamp) return clip(body, limit)
      var room = limit - stamp.length - 3 // ' · ' 占 3 个字符
      var head = room > 0 ? clip(body, room) : ''
      return head ? head + ' · ' + stamp : stamp
    }

    function NotifyToggle(field, label, desc, checked, onSet) {
      return React.createElement('button', {
        key: field,
        type: 'button',
        role: 'switch',
        'aria-checked': checked ? 'true' : 'false',
        className: 'dshn-settings-row',
        onClick: function () { onSet(field, !checked) }
      },
        React.createElement('span', { className: 'dshn-settings-rowText' },
          React.createElement('span', { className: 'dshn-settings-rowTitle' }, label),
          desc ? React.createElement('span', { className: 'dshn-settings-rowDesc' }, desc) : null),
        React.createElement('span', { className: 'dshn-switch', 'data-on': checked ? 'true' : 'false', 'aria-hidden': 'true' }))
    }

    // 文本输入：本地草稿，失焦 / 回车才提交，避免每敲一个字就写配置。
    // resetOnCommit 用于 secret 字段：写完立即清空输入框（服务端不回显 secret）。
    function NotifyField(props) {
      var state = React.useState(props.value === undefined ? '' : String(props.value))
      var draft = state[0]
      var setDraft = state[1]
      React.useEffect(function () {
        if (!props.resetOnCommit) setDraft(props.value === undefined ? '' : String(props.value))
      }, [props.value, !!props.resetOnCommit])
      function commit() {
        var current = props.value === undefined ? '' : String(props.value)
        var next = draft
        if (props.resetOnCommit) setDraft('')
        if (props.onCommit && (props.resetOnCommit ? next !== '' : next !== current)) props.onCommit(next)
      }
      return React.createElement('label', { className: 'dshn-settings-field' },
        React.createElement('span', { className: 'dshn-settings-rowTitle' }, props.label),
        props.desc ? React.createElement('span', { className: 'dshn-settings-rowDesc' }, props.desc) : null,
        React.createElement('input', {
          type: props.type || 'text',
          className: 'dshn-settings-input',
          value: draft,
          placeholder: props.placeholder || '',
          autoComplete: 'off',
          spellCheck: false,
          onChange: function (e) { setDraft(e.target.value) },
          onBlur: commit,
          onKeyDown: function (e) {
            if (e.key !== 'Enter') return
            commit()
            if (e.currentTarget && typeof e.currentTarget.blur === 'function') e.currentTarget.blur()
          }
        }))
    }

    function NotifySelect(props) {
      return React.createElement('div', { className: 'dshn-settings-field' },
        React.createElement('span', { className: 'dshn-settings-rowTitle' }, props.label),
        props.desc ? React.createElement('span', { className: 'dshn-settings-rowDesc' }, props.desc) : null,
        React.createElement('div', { className: 'dshn-seg', role: 'radiogroup' }, (props.options || []).map(function (o) {
          var on = o.value === props.value
          return React.createElement('button', {
            key: o.value,
            type: 'button',
            role: 'radio',
            'aria-checked': on ? 'true' : 'false',
            className: 'dshn-seg-btn' + (on ? ' dshn-seg-on' : ''),
            onClick: function () { if (!on && props.onChange) props.onChange(o.value) }
          }, o.label)
        })))
    }

    // ---- QQ OpenID 自动获取的前端运行时（轮询定时器挂在模块级，避免重挂组件后泄漏） ----
    var qqBindRuntime = { timer: null }
    function postBind(payload) {
      try {
        return fetch('/dsh-notify/qq/bind', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        }).then(function (res) {
          if (res && typeof res.json === 'function') return res.json()
          return res
        }).catch(function (err) {
          return { ok: false, error: String((err && err.message) || err || '网络错误') }
        })
      } catch (err) {
        return Promise.resolve({ ok: false, error: String((err && err.message) || err || '网络错误') })
      }
    }

    function NotifySettingsSection(props) {
      var scope = props.scope
      var test = props.test || {}
      var defaults = props.defaults || NOTIFY_DEFAULTS
      // 注意：scope.subscribe/getSnapshot 是类原型方法，必须绑定 this，
      // 直接传给 useSyncExternalStore 会因 this 丢失而崩溃（this.store undefined）。
      var snap = scope
        ? React.useSyncExternalStore(
            function (listener) { return scope.subscribe(listener) },
            function () { return scope.getSnapshot() })
        : { status: 'unavailable', value: undefined }
      var value = Object.assign({}, defaults, (snap && snap.value) || {})
      function set(field, checked) {
        if (!scope) return
        scope.set(field, !!checked).catch(function () { /* ignore */ })
      }
      function setField(field, next) {
        if (!scope) return
        try {
          var promise = scope.set(field, next)
          if (promise && typeof promise.catch === 'function') promise.catch(function () { /* ignore */ })
        } catch (e) { /* ignore */ }
      }
      var bindSnap = React.useState(null)
      var bind = bindSnap[0]
      var setBind = bindSnap[1]
      var bindErrSnap = React.useState('')
      var bindError = bindErrSnap[0]
      var setBindError = bindErrSnap[1]
      var bindWaiting = !!(bind && bind.status === 'waiting')
      var qqOpenIdType = value.qqOpenIdType === 'user' || value.qqOpenIdType === 'channel' ? value.qqOpenIdType : 'group'

      // ---- 提示音效：列表、试听、导入、删除 ----
      var soundSnap = React.useState(null)
      var soundData = soundSnap[0]
      var setSoundData = soundSnap[1]
      var soundMetaSnap = React.useState({ maxBytes: SOUND_MAX_BYTES, ffmpeg: true, formats: SOUND_EXTENSIONS })
      var soundMeta = soundMetaSnap[0]
      var setSoundMeta = soundMetaSnap[1]
      var importingSnap = React.useState(false)
      var importing = importingSnap[0]
      var setImporting = importingSnap[1]
      var importMsgSnap = React.useState(null)
      var importMsg = importMsgSnap[0]
      var setImportMsg = importMsgSnap[1]
      var previewSnap = React.useState('')
      var previewId = previewSnap[0]
      var setPreviewId = previewSnap[1]
      var confirmDelSnap = React.useState('')
      var confirmDel = confirmDelSnap[0]
      var setConfirmDel = confirmDelSnap[1]
      var selectedSoundId = typeof value.soundId === 'string' && value.soundId ? value.soundId : SOUND_DEFAULT_ID
      var builtinList = soundData && Array.isArray(soundData.builtin) ? soundData.builtin : SOUND_FALLBACK_LIST
      var customList = soundData && Array.isArray(soundData.custom) ? soundData.custom : []
      var soundNames = {}
      builtinList.concat(customList).forEach(function (s) { if (s && s.id) soundNames[s.id] = s.name || s.id })

      // 挂载时拉取音效列表（内置 + 自定义 + 支持格式 + 转换能力）
      React.useEffect(function () {
        var alive = true
        try {
          fetch('/dsh-notify/sounds').then(function (res) {
            return res && typeof res.json === 'function' ? res.json() : null
          }).then(function (data) {
            if (!alive || !data || data.ok !== true || !data.sounds) return
            setSoundData(data.sounds)
            setSoundMeta({
              maxBytes: typeof data.maxBytes === 'number' && data.maxBytes > 0 ? data.maxBytes : SOUND_MAX_BYTES,
              ffmpeg: data.ffmpeg !== false,
              formats: Array.isArray(data.formats) && data.formats.length ? data.formats : SOUND_EXTENSIONS
            })
            var ids = []
            var collect = function (list) { (list || []).forEach(function (s) { if (s && s.id) ids.push(s.id) }) }
            collect(data.sounds.builtin)
            collect(data.sounds.custom)
            var want = typeof value.soundId === 'string' && value.soundId ? value.soundId : SOUND_DEFAULT_ID
            var fallbackId = data.defaultSoundId || SOUND_DEFAULT_ID
            // 之前选中的音效可能已在别处被删除：回到默认音效
            if (ids.length && ids.indexOf(want) === -1 && want !== fallbackId) setField('soundId', fallbackId)
          }).catch(function () { /* 列表拉取失败时退回内置列表 */ })
        } catch (e) { /* ignore */ }
        return function () { alive = false }
      }, [])

      function previewSound(id) {
        if (!id) return
        var token = ++soundPreviewRuntime.seq
        setPreviewId(id)
        var el = playSound(id)
        var clear = function () {
          if (soundPreviewRuntime.seq !== token) return
          setPreviewId('')
        }
        if (el && typeof el.addEventListener === 'function') {
          el.addEventListener('ended', clear)
          el.addEventListener('error', clear)
          if (typeof window.setTimeout === 'function') window.setTimeout(clear, 6000)
        }
      }

      function importSoundFile(file) {
        if (!file || importing) return
        var name = String(file.name || '')
        var dot = name.lastIndexOf('.')
        var ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
        var formats = soundMeta.formats && soundMeta.formats.length ? soundMeta.formats : SOUND_EXTENSIONS
        if (ext && formats.indexOf(ext) === -1) {
          setImportMsg({ type: 'error', text: '不支持的音频格式，请选择 MP3 / OGG / WAV / AAC / FLAC / WMA / AIFF 文件' })
          return
        }
        if (typeof file.size === 'number' && file.size > soundMeta.maxBytes) {
          setImportMsg({ type: 'error', text: '音频文件不能超过 ' + Math.max(1, Math.round(soundMeta.maxBytes / 1024 / 1024)) + ' MB' })
          return
        }
        if (typeof file.arrayBuffer !== 'function') {
          setImportMsg({ type: 'error', text: '当前浏览器不支持读取本地文件，请更换浏览器后重试' })
          return
        }
        setImporting(true)
        setImportMsg(null)
        file.arrayBuffer().then(function (buf) {
          return fetch('/dsh-notify/sound/import', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/octet-stream',
              'x-sound-name': encodeURIComponent(name || 'sound')
            },
            body: buf
          })
        }).then(function (res) {
          return res && typeof res.json === 'function' ? res.json() : null
        }).then(function (data) {
          if (!data || data.ok !== true) throw new Error((data && data.error) || '导入失败，请检查音频文件')
          if (data.sounds) setSoundData(data.sounds)
          setImporting(false)
          if (data.sound && data.sound.id) {
            setField('soundId', data.sound.id)
            setImportMsg({ type: 'ok', text: '已导入「' + data.sound.name + '」并设为当前音效' })
          } else {
            setImportMsg({ type: 'ok', text: '音效已导入' })
          }
        }).catch(function (err) {
          setImporting(false)
          setImportMsg({ type: 'error', text: String((err && err.message) || err || '导入失败') })
        })
      }

      function deleteSound(id) {
        setConfirmDel('')
        try {
          fetch('/dsh-notify/sound/delete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: id })
          }).then(function (res) {
            return res && typeof res.json === 'function' ? res.json() : null
          }).then(function (data) {
            if (!data || data.ok !== true) throw new Error((data && data.error) || '删除失败')
            if (data.sounds) setSoundData(data.sounds)
            if (selectedSoundId === id) setField('soundId', SOUND_DEFAULT_ID)
            if (previewId === id) setPreviewId('')
            setImportMsg({ type: 'ok', text: '已删除该音效' })
          }).catch(function (err) {
            setImportMsg({ type: 'error', text: String((err && err.message) || err || '删除失败') })
          })
        } catch (e) {
          setImportMsg({ type: 'error', text: String((e && e.message) || e || '删除失败') })
        }
      }

      function soundTile(item) {
        var on = item.id === selectedSoundId
        var playing = previewId === item.id
        var confirming = confirmDel === item.id
        function selectAndPreview() {
          setField('soundId', item.id)
          previewSound(item.id)
        }
        // 阻止冒泡辅助：试听 / 删除 / 确认按钮不能顺带触发「切换当前音效」
        function stop(ev) {
          if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation()
        }
        return React.createElement('div', {
          key: item.id,
          className: 'dshn-sound-tile' + (on ? ' dshn-sound-tile-on' : '') + (item.custom ? ' dshn-sound-tile-custom' : ''),
          'data-sound-id': item.id,
          role: 'radio',
          tabIndex: 0,
          'aria-checked': on ? 'true' : 'false',
          // 防止鼠标按下时在卡片上框选文字（双击连点也不选中文字）
          onMouseDown: function (ev) {
            if (ev && typeof ev.preventDefault === 'function') ev.preventDefault()
          },
          onClick: selectAndPreview,
          onKeyDown: function (ev) {
            if (!ev) return
            if (ev.key === 'Enter' || ev.key === ' ' || ev.key === 'Spacebar') {
              if (typeof ev.preventDefault === 'function') ev.preventDefault()
              selectAndPreview()
            }
          }
        },
          React.createElement('span', { className: 'dshn-sound-dot' + (playing ? ' dshn-sound-dot-play' : (on ? ' dshn-sound-dot-on' : '')), 'aria-hidden': 'true' },
            soundIcon(playing ? 'wave' : (item.custom ? 'wave' : 'bell'), 18)),
          React.createElement('div', {
            className: 'dshn-sound-main',
          },
            React.createElement('span', { className: 'dshn-sound-title' },
              React.createElement('span', { className: 'dshn-sound-name' }, item.name || item.id),
              item.custom ? React.createElement('span', { className: 'dshn-sound-tag' }, '自定义') : null,
              on ? React.createElement('span', { className: 'dshn-sound-check', title: '当前提示音', 'aria-label': '当前提示音' }, soundIcon('check', 11)) : null),
            item.desc ? React.createElement('span', { className: 'dshn-sound-desc' }, item.desc) : null),
          React.createElement('span', { className: 'dshn-sound-actions' },
            React.createElement('button', {
              type: 'button',
              className: 'dshn-sound-play' + (playing ? ' dshn-sound-play-on' : ''),
              title: playing ? '正在试听' : '试听（仅试听，不切换当前音效）',
              'aria-label': '试听 ' + (item.name || item.id),
              onClick: function (ev) { stop(ev); previewSound(item.id) }
            }, soundIcon(playing ? 'wave' : 'play', 15)),
            item.custom
              ? (confirming
                ? React.createElement('span', { className: 'dshn-sound-confirm' },
                    React.createElement('button', {
                      type: 'button',
                      className: 'dshn-sound-confirm-yes',
                      onClick: function (ev) { stop(ev); deleteSound(item.id) }
                    }, '确认'),
                    React.createElement('button', {
                      type: 'button',
                      className: 'dshn-sound-confirm-no',
                      onClick: function (ev) { stop(ev); setConfirmDel('') }
                    }, '取消'))
                : React.createElement('button', {
                    type: 'button',
                    className: 'dshn-sound-del',
                    title: '删除该音效',
                    'aria-label': '删除音效 ' + (item.name || item.id),
                    onClick: function (ev) { stop(ev); setConfirmDel(item.id) }
                  }, soundIcon('trash', 14)))
              : null))
      }

      function stopBindPolling() {
        if (qqBindRuntime.timer) { try { window.clearInterval(qqBindRuntime.timer) } catch (e) { /* ignore */ } qqBindRuntime.timer = null }
      }

      // 设置页切走时停掉轮询，避免定时器在卸载后继续请求
      React.useEffect(function () {
        return function () { stopBindPolling() }
      }, [])

      function pollBind(bindId) {
        stopBindPolling()
        qqBindRuntime.timer = window.setInterval(function () {
          postBind({ action: 'status', bindId: bindId }).then(function (res) {
            if (!res || !res.ok) {
              stopBindPolling()
              setBindError((res && res.error) || '绑定会话已失效，请重新获取')
              return
            }
            var st = res.state
            if (!st) return
            setBind(st)
            if (st.status === 'success') {
              stopBindPolling()
              if (st.openid) setField('qqOpenId', st.openid)
            } else if (st.status !== 'waiting') {
              stopBindPolling()
            }
          })
        }, 2000)
      }

      function startBind() {
        stopBindPolling()
        setBindError('')
        if (!String(value.qqAppId || '').trim()) {
          setBindError('请先填写并保存 AppID（失焦即保存）再自动获取 OpenID')
          return
        }
        postBind({ action: 'start', kind: qqOpenIdType }).then(function (res) {
          if (!res || !res.ok) {
            setBindError((res && res.error) || '无法启动绑定，请检查 AppID / AppSecret 是否已保存')
            return
          }
          setBind({ bindId: res.bindId, verifyCode: res.verifyCode, kind: res.kind || qqOpenIdType, status: 'waiting', message: '正在连接 QQ 网关…' })
          pollBind(res.bindId)
        })
      }

      function cancelBind() {
        var active = bind && bind.bindId
        stopBindPolling()
        if (active) postBind({ action: 'cancel', bindId: active })
        setBind(null)
      }

      var rows = [
        { key: 'enabled', label: '启用通知', desc: '总开关：关闭后不再发出任何通知' },
        { key: 'inApp', label: '应用内通知', desc: '在 DSH 界面右上角显示 Telegram 风格通知' },
        { key: 'sound', label: '提示音', desc: '开启后通知播放所选音效：前台在页面内播放，后台优先由系统通知播放（失败自动回退页面播放）' },
        { key: 'native', label: '系统通知', desc: '焦点在应用外时弹出系统原生通知（Windows / macOS）' }
      ]
      var scenes = [
        { key: 'newSession', label: '新会话' },
        { key: 'approval', label: '待审批' },
        { key: 'question', label: '待回答 / 计划审阅' },
        { key: 'taskComplete', label: '任务完成' },
        { key: 'taskInterrupted', label: '任务中断 / 失败' },
        { key: 'jobs', label: '后台任务' }
      ]
      var bindStatusClass = bind && bind.status === 'success' ? ' dshn-bind-ok' : (bind && bind.status === 'failed' ? ' dshn-bind-error' : '')
      return React.createElement('section', { className: 'dshn-settings', 'aria-labelledby': 'dshn-settings-title' },
        React.createElement('div', { className: 'dshn-settings-hero' },
          React.createElement('span', { className: 'dshn-hero-badge', 'aria-hidden': 'true' }, soundIcon('bell', 22)),
          React.createElement('div', { className: 'dshn-settings-head' },
            React.createElement('h2', { id: 'dshn-settings-title', className: 'dshn-settings-title' }, '通知'),
            React.createElement('p', { className: 'dshn-settings-desc' }, '管理 dsh-notify 通知行为：焦点在 DSH 内使用应用内通知，失焦时使用系统原生通知（Windows / macOS）。'))),
        React.createElement('div', { className: 'dshn-settings-group' },
          React.createElement('h3', { className: 'dshn-settings-sub' }, '通知行为'),
          React.createElement('div', { className: 'dshn-card' },
            rows.map(function (row) {
              return NotifyToggle(row.key, row.label, row.desc, value[row.key], set)
            }))),
        React.createElement('div', { className: 'dshn-settings-group' },
          React.createElement('h3', { className: 'dshn-settings-sub' }, '提示音效'),
          React.createElement('div', { className: 'dshn-card dshn-sound-card' },
            React.createElement('div', { className: 'dshn-sound-pad' },
              React.createElement('div', { className: 'dshn-sound-head' },
                React.createElement('div', { className: 'dshn-sound-headText' },
                  React.createElement('div', { className: 'dshn-sound-headTitle' }, '选择通知声音'),
                  React.createElement('div', { className: 'dshn-sound-headDesc' }, '单击任意音效卡片即可切换并试听；点右侧播放键只试听、不切换当前音效。')),
                React.createElement('span', { className: 'dshn-sound-current' },
                  React.createElement('span', null, '当前'),
                  React.createElement('span', { className: 'dshn-sound-currentText' }, soundNames[selectedSoundId] || selectedSoundId))),
              React.createElement('div', { className: 'dshn-sound-group' },
                React.createElement('div', { className: 'dshn-sound-label' }, '内置音效'),
                React.createElement('div', { className: 'dshn-sound-grid', role: 'radiogroup', 'aria-label': '内置音效' },
                  builtinList.map(soundTile))),
              customList.length > 0
                ? React.createElement('div', { className: 'dshn-sound-custom' },
                    React.createElement('div', { className: 'dshn-sound-label' }, '我的音效（' + customList.length + '）'),
                    React.createElement('div', { className: 'dshn-sound-grid', role: 'radiogroup', 'aria-label': '我的音效' },
                      customList.map(soundTile)))
                : null,
              React.createElement('label', {
                className: 'dshn-sound-import' + (importing ? ' dshn-sound-import-busy' : ''),
                onDragOver: function (e) { if (e && typeof e.preventDefault === 'function') e.preventDefault() },
                onDrop: function (e) {
                  if (!e) return
                  if (typeof e.preventDefault === 'function') e.preventDefault()
                  var files = e.dataTransfer && e.dataTransfer.files
                  if (files && files.length) importSoundFile(files[0])
                }
              },
                React.createElement('input', {
                  type: 'file',
                  className: 'dshn-sound-file',
                  style: { display: 'none' },
                  accept: '.mp3,.ogg,.oga,.opus,.wav,.aac,.m4a,.flac,.wma,.aiff,.aif,.aifc,audio/*',
                  disabled: importing,
                  onChange: function (e) {
                    var files = e && e.target && e.target.files
                    var file = files && files.length ? files[0] : null
                    try { if (e && e.target) e.target.value = '' } catch (err) { /* ignore */ }
                    if (file) importSoundFile(file)
                  }
                }),
                React.createElement('span', { className: 'dshn-sound-import-icon' }, soundIcon('upload', 18)),
                React.createElement('span', { className: 'dshn-sound-importText' },
                  React.createElement('span', { className: 'dshn-sound-importTitle' }, importing ? '正在导入音效…' : '导入音效'),
                  React.createElement('span', { className: 'dshn-sound-importHint' }, '支持 MP3 / OGG / WAV / AAC / FLAC / WMA / AIFF · 不超过 15 MB · 也可直接拖入文件')),
                React.createElement('span', { className: 'dshn-sound-import-btn' }, importing ? '导入中' : '选择文件')),
              importMsg
                ? React.createElement('div', { className: 'dshn-sound-msg' + (importMsg.type === 'error' ? ' dshn-sound-msg-error' : '') }, importMsg.text)
                : null,
              soundMeta.ffmpeg === false
                ? React.createElement('div', { className: 'dshn-sound-note' }, '未检测到 ffmpeg：WMA 需先转换为 WAV / MP3 再导入；AIFF 会自动转换为 WAV。')
                : null))),
        React.createElement('div', { className: 'dshn-settings-group' },
          React.createElement('h3', { className: 'dshn-settings-sub' }, '通知场景'),
          React.createElement('div', { className: 'dshn-card' },
            scenes.map(function (scene) {
              return NotifyToggle(scene.key, scene.label, null, value[scene.key], set)
            }))),
        React.createElement('div', { className: 'dshn-settings-group' },
          React.createElement('h3', { className: 'dshn-settings-sub' }, 'QQ 机器人通知'),
          React.createElement('p', { className: 'dshn-settings-desc' }, '默认关闭。开启后所有通知都会同时推送到 QQ 机器人（群聊 / 私聊 / 频道）；任务完成 / 中断类通知由服务端直接推送，即使网页已关闭也能收到。'),
          React.createElement('div', { className: 'dshn-card' },
            NotifyToggle('qqEnabled', '启用 QQ 机器人通知', '开启后所有通知都会通过 QQ 机器人提醒', value.qqEnabled, set),
            NotifyToggle('qqIncludeOutput', '附带 AI 最终输出', '任务完成时在 QQ 消息末尾附带 AI 的最终输出内容（仅 QQ 通道生效，默认关闭）', value.qqIncludeOutput, set),
            React.createElement('div', { className: 'dshn-card-pad' },
              React.createElement(NotifyField, {
                label: 'AppID',
                desc: 'QQ 开放平台机器人的 AppID（bots.qq.com）',
                value: value.qqAppId,
                placeholder: '例如 102000000',
                onCommit: function (next) { setField('qqAppId', next) }
              }),
              React.createElement(NotifyField, {
                label: 'AppSecret',
                desc: '只保存在本机，不会回显到页面；留空表示保持已保存的值',
                value: '',
                type: 'password',
                resetOnCommit: true,
                placeholder: '已设置则留空，输入新值覆盖',
                onCommit: function (next) { setField('qqAppSecret', next) }
              }),
              React.createElement(NotifySelect, {
                label: '接收端类型',
                desc: 'OpenID 对应的对象：群聊 / 私聊 / 频道',
                value: qqOpenIdType,
                options: [
                  { value: 'group', label: '群聊' },
                  { value: 'user', label: '私聊' },
                  { value: 'channel', label: '频道' }
                ],
                onChange: function (next) { setField('qqOpenIdType', next) }
              }),
              React.createElement(NotifyField, {
                label: 'OpenID',
                desc: '接收通知的群 / 用户 / 频道的 OpenID',
                value: value.qqOpenId,
                placeholder: '群或用户的 OpenID',
                onCommit: function (next) { setField('qqOpenId', next) }
              }),
              React.createElement('div', { className: 'dshn-bind' },
                React.createElement('div', { className: 'dshn-bind-row' },
                  qqOpenIdType !== 'channel'
                    ? React.createElement('button', {
                        type: 'button',
                        className: 'dshn-settings-btn dshn-settings-btn-primary',
                        disabled: bindWaiting,
                        onClick: function () { startBind() }
                      }, bindWaiting ? '等待接收…' : '自动获取 OpenID')
                    : null,
                  bindWaiting
                    ? React.createElement('button', { type: 'button', className: 'dshn-settings-btn', onClick: function () { cancelBind() } }, '取消')
                    : null),
                React.createElement('div', { className: 'dshn-bind-hint' },
                  qqOpenIdType === 'channel'
                    ? '频道不支持自动获取，请直接填写 channel_id'
                    : (qqOpenIdType === 'user'
                        ? '点击后在 QQ 里私聊机器人并发送下方验证码，OpenID 会自动填入'
                        : '点击后在群里 @机器人 并发送下方验证码，OpenID 会自动填入')),
                bindError ? React.createElement('div', { className: 'dshn-bind-msg dshn-bind-error' }, bindError) : null,
                bind
                  ? React.createElement('div', { className: 'dshn-bind-panel' },
                      bindWaiting && bind.verifyCode
                        ? React.createElement('div', { className: 'dshn-bind-code' }, bind.verifyCode)
                        : null,
                      React.createElement('div', { className: 'dshn-bind-msg' + bindStatusClass },
                        bind.message || (bindWaiting ? '正在等待验证码…' : '')))
                  : null)))),
        React.createElement('div', { className: 'dshn-settings-group' },
          React.createElement('h3', { className: 'dshn-settings-sub' }, '测试'),
          React.createElement('div', { className: 'dshn-card' },
            React.createElement('div', { className: 'dshn-card-pad' },
              React.createElement('div', { className: 'dshn-settings-actions' },
                React.createElement('button', { type: 'button', className: 'dshn-settings-btn', onClick: function () { if (test.testInApp) test.testInApp() } }, '测试应用内通知'),
                React.createElement('button', { type: 'button', className: 'dshn-settings-btn', onClick: function () { if (test.testNative) test.testNative() } }, '测试系统通知'),
                React.createElement('button', { type: 'button', className: 'dshn-settings-btn', onClick: function () { if (test.testApproval) test.testApproval() } }, '测试审批通知'),
                React.createElement('button', { type: 'button', className: 'dshn-settings-btn', onClick: function () { if (test.testQQ) test.testQQ() } }, '测试 QQ 通知'))))),
        React.createElement('div', { className: 'dshn-settings-group' },
          React.createElement('div', { className: 'dshn-settings-logHead' },
            React.createElement('h3', { className: 'dshn-settings-sub' }, '通知日志（已通知）'),
            React.createElement('button', { type: 'button', className: 'dshn-settings-btn dshn-settings-btn-small', onClick: function () { clearLog() } }, '清空日志')),
          React.createElement('div', { className: 'dshn-card' },
            React.createElement('div', { className: 'dshn-settings-log' },
              React.createElement(NotifyLog, null)))),
        snap && snap.status === 'unavailable'
          ? React.createElement('p', { className: 'dshn-settings-warn' }, '当前环境无法持久化设置（非本机 DSH），本次修改仅当前页面生效。')
          : null)
    }

    function NotifyLog() {
      var logs = React.useSyncExternalStore(logStore.subscribe, logStore.getSnapshot)
      if (!logs || logs.length === 0) {
        return React.createElement('p', { className: 'dshn-log-empty' }, '暂无通知记录')
      }
      return React.createElement('div', { className: 'dshn-log-list' },
        logs.slice().reverse().map(function (entry, i) {
          return React.createElement('div', { key: String(entry.t) + '-' + i, className: 'dshn-log-row' },
            React.createElement('span', { className: 'dshn-log-time' }, formatNotifyTime(entry.t)),
            React.createElement('span', { className: 'dshn-log-title', title: entry.title }, entry.title),
            React.createElement('span', { className: 'dshn-log-body', title: entry.body }, entry.body || ''),
            React.createElement('span', { className: 'dshn-log-channel' }, entry.channel || ''))
        }))
    }

    // ------------------------------------------------------------------
    // 插件主体
    // ------------------------------------------------------------------
    // 只把真正核心的服务放进 inject（它们是 Web 客户端的骨架）。其余
    // （configForms / uiSession / jobs / locale）一律惰性解析：0.1.7 删掉了
    // settingsScope 之类的服务，硬 inject 会让整个插件停在 pending、
    // 连通知都发不出来。宁可少一个功能，也不能整个插件不加载。
    var inject = ['sessions', 'slots']

    // 设置命名空间候选：0.1.7 起是 Loader 条目 id（cordis.patch.yml 的 `id:`）；
    // DSH 0.3.x 的 settings.describe() 按 Loader 实际挂载 id 暴露命名空间，
    // 桌面端实测为 'include:dsh-notify'。必须向 configForms.describe() 询问，
    // 写死单一 id 会在命名空间不匹配时得到 status='unavailable'，设置页因此
    // 误报「当前环境无法持久化设置」。
    var NOTIFY_NAMESPACE_CANDIDATES = ['dsh-notify', 'include:dsh-notify']

    // 设置门面：稳定的 {getSnapshot, subscribe, set} 对象。内部按 Host 实际
    // 暴露的命名空间绑定 configForms 表单；configForms / describe 视图迟到、
    // 或命名空间尚未出现时保持 status='loading'（不误报 unavailable），
    // 就绪后自动切换并通知订阅者。
    function createSettingsScope(ctx, onDispose) {
      var listeners = new Set()
      var form = null
      var boundNamespace = null
      var formUnsubscribe = null
      var mirrorUnsubscribe = null
      var formService = null
      var retryTimer = null
      var attempts = 0
      var disposed = false
      var MAX_ATTEMPTS = 50
      var snapshot = { status: 'loading', value: undefined, writable: false, revision: undefined }

      function loadingSnapshot() {
        return { status: 'loading', value: undefined, writable: false, revision: undefined }
      }

      function sameSnapshot(a, b) {
        return a.status === b.status && a.value === b.value && a.revision === b.revision &&
          a.writable === b.writable && a.error === b.error
      }

      function publish(force) {
        var next = null
        if (form) {
          try { next = form.getSnapshot() } catch (e) { next = null }
        }
        if (!next) next = loadingSnapshot()
        if (!force && sameSnapshot(next, snapshot)) return
        snapshot = next
        listeners.forEach(function (fn) { try { fn() } catch (e) { /* ignore */ } })
      }

      function scheduleRetry() {
        if (disposed || retryTimer) return
        if (attempts >= MAX_ATTEMPTS) return
        attempts++
        retryTimer = window.setTimeout(function () {
          retryTimer = null
          try { bind() } catch (e) { /* ignore */ }
        }, 200)
      }

      function matchNamespace(namespaces) {
        if (!namespaces || namespaces.length === 0) return undefined
        var i
        for (i = 0; i < NOTIFY_NAMESPACE_CANDIDATES.length; i++) {
          if (namespaces.indexOf(NOTIFY_NAMESPACE_CANDIDATES[i]) !== -1) return NOTIFY_NAMESPACE_CANDIDATES[i]
        }
        for (i = 0; i < namespaces.length; i++) {
          if (/(^|[:\/])dsh-notify$/.test(String(namespaces[i]))) return namespaces[i]
        }
        return undefined
      }

      function servedNamespaces() {
        var svc = formService
        if (!svc) return null
        // 旧版/测试桩没有 describe：按默认条目 id 处理
        if (typeof svc.describe !== 'function') return ['dsh-notify']
        try {
          var mirror = svc.describe()
          if (mirror && typeof mirror.subscribe === 'function' && !mirrorUnsubscribe) {
            mirrorUnsubscribe = mirror.subscribe(function () { try { bind() } catch (e) { /* ignore */ } })
          }
          var snap = mirror && typeof mirror.getSnapshot === 'function' ? mirror.getSnapshot() : null
          var view = snap && snap.view
          if (!view || !Array.isArray(view.namespaces)) return null
          return view.namespaces.map(function (row) { return row && row.ns })
        } catch (e) { return null }
      }

      function bind() {
        if (disposed) return false
        var svc = null
        try { svc = ctx.get('configForms') || null } catch (e) { svc = null }
        if (!svc || typeof svc.get !== 'function') {
          scheduleRetry()
          return false
        }
        formService = svc
        var namespaces = servedNamespaces()
        if (namespaces === null) {
          scheduleRetry()
          return false
        }
        var ns = matchNamespace(namespaces)
        if (!ns) {
          // Host 还没服务这个命名空间：保持 loading 继续等，不误报 unavailable
          scheduleRetry()
          return false
        }
        if (form && boundNamespace === ns) {
          publish(false)
          return true
        }
        if (formUnsubscribe) { try { formUnsubscribe() } catch (e) { /* ignore */ } formUnsubscribe = null }
        boundNamespace = ns
        try { form = svc.get(ns) } catch (e) { form = null }
        if (!form) {
          scheduleRetry()
          return false
        }
        try {
          if (typeof form.subscribe === 'function') {
            formUnsubscribe = form.subscribe(function () { publish(false) })
          }
        } catch (e) { /* ignore */ }
        publish(true)
        return true
      }

      function dispose() {
        if (disposed) return
        disposed = true
        if (retryTimer) { try { window.clearTimeout(retryTimer) } catch (e) { /* ignore */ } retryTimer = null }
        if (formUnsubscribe) { try { formUnsubscribe() } catch (e) { /* ignore */ } formUnsubscribe = null }
        if (mirrorUnsubscribe) { try { mirrorUnsubscribe() } catch (e) { /* ignore */ } mirrorUnsubscribe = null }
        listeners.clear()
        if (typeof onDispose === 'function') { try { onDispose() } catch (e) { /* ignore */ } }
      }

      return {
        ensure: function () { if (!form || !boundNamespace) bind(); return snapshot },
        refresh: function () { bind() },
        dispose: dispose,
        getSnapshot: function () {
          if (!form && !disposed) bind()
          return snapshot
        },
        subscribe: function (listener) {
          if (typeof listener !== 'function') return function () { /* noop */ }
          listeners.add(listener)
          if (!form && !disposed) bind()
          return function () { listeners.delete(listener) }
        },
        set: function (field, value) {
          if (!form && !disposed) bind()
          if (!form) return Promise.resolve(false)
          try { return Promise.resolve(form.set(field, value)) } catch (e) { return Promise.resolve(false) }
        }
      }
    }

    function apply(ctx) {
      // ---- 字典 ----
      var translate = null
      try {
        ctx.locale.register(LOCALE_NS, { zh: LOCALE_ZH, en: LOCALE_EN })
        translate = ctx.locale.bind(LOCALE_NS)
      } catch (e) { /* 字典注册失败不影响功能 */ }

      // ---- 设置：惰性解析 ctx.configForms 的表单（对应服务端导出的 Config schema） ----
      var settingsScope = createSettingsScope(ctx)
      ctx.effect(function () {
        return function () { settingsScope.dispose() }
      }, 'dsh-notify: settings scope')
      var testApi = {}
      function readSettings() {
        var d = NOTIFY_DEFAULTS
        try {
          var snap = settingsScope.getSnapshot()
          var v = snap && snap.value
          if (v && typeof v === 'object') return Object.assign({}, d, v)
        } catch (e) { /* ignore */ }
        return d
      }

      ctx.effect(function () {
        var sessions = ctx.get('sessions')
        var store = createToastStore()
        var focused = document.hasFocus()
        var mounted = false
        var rootEl = null
        var disposers = []

        // ---- 0.1.7 的可选服务：缺席时只关掉对应功能 ----
        // 注意时序：cordis 在「所有 inject 依赖就绪」的当下就同步执行 apply，此时
        // uiSession / jobs 这些**他人提供的服务**还没注册好（实测 apply 里 fiberState=1，
        // 两次 ctx.get 都是 undefined；同一进程 1 秒后两者都可用）。所以这里只做
        // 「惰性解析 + 就绪后再挂订阅」，不能在 apply 里一次性取完。
        var uiSession = null
        var sessionStatusSource = null // HostObservable<ReadonlyMap<SessionId, SessionStatus>>
        var jobsService = null         // IJobs
        var jobsSource = null          // JobsSource（rosters + 观察状态）
        var statusAttached = false     // sessionStatus 订阅是否已挂上
        var jobsAttached = false       // jobs 订阅是否已挂上（与 sessionStatus 互不阻塞）
        var optionalWarned = false     // 是否已提示「真缺席」降级

        // 解析可选服务；返回 true 表示两个数据源都已就绪（任一就绪即可单独挂上）。
        function resolveOptionalServices() {
          try {
            if (!uiSession) uiSession = ctx.get('uiSession') || null
            if (!sessionStatusSource) {
              // DSH 0.3.x 里 UiSessionStatus 以顶层服务名 'uiSession.sessionStatus' 注册
              // （super(ctx, 'uiSession.sessionStatus')），uiSession 实例上并没有 .sessionStatus
              // 属性；ctx.get('uiSession.sessionStatus') 不要求在插件 inject 里声明，可直接拿到。
              var direct = ctx.get('uiSession.sessionStatus') || (uiSession && uiSession.sessionStatus) || null
              if (direct &&
                  typeof direct.getSnapshot === 'function' &&
                  typeof direct.subscribe === 'function') {
                sessionStatusSource = direct
              }
            }
          } catch (e) { /* ignore */ }
          try {
            if (!jobsSource) {
              if (!jobsService) jobsService = ctx.get('jobs') || null
              if (jobsService && jobsService.state &&
                  typeof jobsService.state.getSnapshot === 'function' &&
                  typeof jobsService.state.subscribe === 'function') {
                jobsSource = jobsService.state
              }
            }
          } catch (e) { /* ignore */ }
          return !!(sessionStatusSource && jobsSource)
        }

        // 当前会话 id：0.1.7 里 SessionListState 不再带 current，改成
        // ctx.uiSession.adapter.current（官方与 dsh-mnemon 都用这个）。
        function currentSessionId() {
          try {
            var uis = uiSession || (ctx.get('uiSession') || null)
            var binding = uis && uis.adapter && uis.adapter.current
            var snap = binding && binding.getSnapshot()
            return snap && snap.key ? snap.key : undefined
          } catch (e) { return undefined }
        }

        // ---- 挂载 React 根 ----
        function ensureMounted() {
          if (mounted) return true
          try {
            if (!rootEl) {
              rootEl = document.createElement('div')
              rootEl.setAttribute('data-dsh-plugin', 'notify')
              document.body.appendChild(rootEl)
            }
            var createRootFn = (ReactDOMClient && typeof ReactDOMClient.createRoot === 'function')
              ? ReactDOMClient.createRoot
              : (ReactDOM && typeof ReactDOM.createRoot === 'function' ? ReactDOM.createRoot : null)
            if (createRootFn) {
              var root = createRootFn(rootEl)
              root.render(React.createElement(ToastHost, { store: store }))
              mounted = true
              disposers.push(function () {
                try { root.unmount() } catch (e) { /* ignore */ }
                if (rootEl && rootEl.parentNode) rootEl.parentNode.removeChild(rootEl)
              })
              return true
            }
            if (ReactDOM && typeof ReactDOM.render === 'function') {
              ReactDOM.render(React.createElement(ToastHost, { store: store }), rootEl)
              mounted = true
              disposers.push(function () {
                try { ReactDOM.unmountComponentAtNode(rootEl) } catch (e) { /* ignore */ }
                if (rootEl && rootEl.parentNode) rootEl.parentNode.removeChild(rootEl)
              })
              return true
            }
            if (typeof console !== 'undefined' && console.error) {
              console.error('[dsh-notify] 应用内通知无法挂载：未找到 ReactDOM.createRoot（已检查 react-dom/client 与 react-dom）')
            }
            return false
          } catch (e) {
            mounted = false
            if (rootEl && rootEl.parentNode) {
              try { rootEl.parentNode.removeChild(rootEl) } catch (err) { /* ignore */ }
            }
            rootEl = null
            if (typeof console !== 'undefined' && console.error) {
              console.error('[dsh-notify] 应用内通知挂载失败：', e)
            }
            return false
          }
        }
        ensureMounted()

        // ---- 焦点跟踪 ----
        function updateFocus() {
          focused = document.hasFocus() && document.visibilityState !== 'hidden'
        }
        window.addEventListener('focus', updateFocus)
        window.addEventListener('blur', updateFocus)
        document.addEventListener('visibilitychange', updateFocus)
        disposers.push(function () {
          window.removeEventListener('focus', updateFocus)
          window.removeEventListener('blur', updateFocus)
          document.removeEventListener('visibilitychange', updateFocus)
        })

        // ---- 通知入口 ----
        function notify(opts) {
          var s = readSettings()
          if (s.enabled === false) return
          if (opts.category && s[opts.category] === false) return
          if (opts.notifyKey && wasNotified(opts.notifyKey)) return
          var ts = typeof opts.time === 'number' ? opts.time : Date.now()
          // 统一正文：应用内 / 系统原生 / QQ 三个通道使用同一份内容，并统一带本地时间戳
          var body = withTime(opts.body || '', ts, 200)
          var item = {
            title: opts.title,
            body: body,
            kind: opts.kind || 'info',
            sessionId: opts.sessionId || null,
            toastKey: opts.toastKey || null,
            actions: [],
            onOpen: opts.sessionId ? function () { openSession(opts.sessionId) } : undefined
          }
          // 需要用户动手的卡片不能被定时器吞掉：问题/审批类通知常驻，直到作答或撤掉。
          if (opts.autoDismiss === false) item.autoDismiss = false
          if (opts.duration) item.duration = opts.duration
          // 自定义渲染（问题卡片：选项列表 + 自由输入 + 提交/拒绝）
          if (typeof opts.renderBody === 'function') item.renderBody = opts.renderBody
          var hasActions = Array.isArray(opts.actions)
          if (hasActions) {
            opts.actions.forEach(function (a) {
              item.actions.push({
                label: a.label,
                primary: !!a.primary,
                danger: !!a.danger,
                onClick: a.onClick
              })
            })
          } else if (opts.sessionId) {
            item.actions.push({
              label: '查看',
              primary: true,
              onClick: function () { openSession(opts.sessionId) }
            })
          }
          // 需要应用内提示但尚未挂载时，先尝试补挂一次（例如首次挂载时 ReactDOM 尚未就绪）
          if (s.inApp !== false && !mounted) ensureMounted()
          var showInApp = mounted && s.inApp !== false
          var showNative = !focused && s.native !== false
          // QQ 机器人通道：开启后每条通知都推一份；turn-end 由服务端直推，客户端用 skipQQ 跳过避免重复
          var showQQ = s.qqEnabled === true && opts.skipQQ !== true
          var wantSound = s.sound !== false
          if (!showInApp && !showNative && !showQQ && !wantSound) return

          if (showInApp) store.push(item)
          if (!focused && showNative) {
            // 后台：弹系统通知；若开启提示音则由系统通知播放所选音效（Windows 端 PowerShell 用 MCI 播放）。
            // 若系统通知被服务端禁用或平台不支持导致下发失败，回退到页面内播放，保证提示音不丢。
            var nativePayload = {
              title: opts.title,
              body: body,
              tag: opts.tag || 'dsh-notify',
              sound: wantSound,
              soundId: s.soundId
            }
            if (wantSound) {
              requestNative(nativePayload).then(function (delivered) {
                if (!delivered) playSound(s.soundId)
              })
            } else {
              requestNative(nativePayload)
            }
          } else if (wantSound) {
            // 前台（或后台但关掉了系统通知）：页面内直接播放所选音效。
            // 注意：这里不再要求 showInApp 为真——即使关闭了应用内卡片，只要「提示音」开着就照响。
            playSound(s.soundId)
          }

          if (showQQ) {
            requestQQ({
              title: opts.title,
              body: body,
              tag: opts.tag || 'dsh-notify'
            })
          }

          if (opts.notifyKey) markNotified(opts.notifyKey)
          var channelParts = []
          if (showInApp) channelParts.push('应用内')
          if (!focused && showNative) channelParts.push('系统')
          if (showQQ) channelParts.push('QQ')
          if (channelParts.length === 0 && wantSound) channelParts.push('提示音')
          pushLog({
            t: Date.now(),
            title: opts.title,
            body: body,
            kind: opts.kind || 'info',
            channel: channelParts.join(' · ')
          })
        }

        function requestNative(payload) {
          try {
            return fetch('/dsh-notify/native', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload)
            }).then(function (res) {
              // 兼容无 json() 的响应桩：HTTP 200 且 ok !== false 即视为已交给系统通道
              if (res && typeof res.json === 'function') {
                return res.json().then(function (data) { return !!(data && data.ok === true) }, function () { return false })
              }
              return !!(res && res.ok !== false)
            }).catch(function () { return false })
          } catch (e) { return Promise.resolve(false) }
        }

        // QQ 机器人推送：由服务端持 AppID/AppSecret 换 token 后发送，客户端不接触 secret
        function requestQQ(payload) {
          try {
            fetch('/dsh-notify/qq', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload)
            }).catch(function () { /* ignore */ })
          } catch (e) { /* ignore */ }
        }

        // ---- 审批应答 ----
        // 待审批的唯一事实源是会话状态里的 pendingInteraction：应答直接在
        // PendingApproval 上调用 answer('allowed-once' | 'rejected')，不需要打开会话，
        // 也不需要轮询会话快照（旧的 session.getSnapshot().pending 早已不存在）。
        // answer() 在请求已被其它界面应答时会抛错（already settled），这里兜住并提示。
        function answerApproval(interaction, outcome, title) {
          var ok = outcome === 'allowed-once'
          store.removeByKey('pending:' + interaction.key)
          var settled
          try {
            settled = interaction.answer(outcome)
          } catch (err) {
            settled = Promise.reject(err)
          }
          return Promise.resolve(settled).then(function () {
            store.push({
              title: title || 'DSH-DeepSeek Harness',
              body: ok ? '已批准执行' : '已拒绝执行',
              kind: ok ? 'success' : 'info',
              actions: []
            })
          }).catch(function (err) {
            store.push({
              title: title || 'DSH-DeepSeek Harness',
              body: '审批应答失败：' + clip(String((err && err.message) || err || '未知错误'), 120),
              kind: 'error',
              actions: []
            })
          })
        }

        // ---- 问题应答 ----
        // 与审批不同的是，问题走 PendingQuestion.answer(answer)：
        //   answer = { answers: [{ id, selected: string[], custom?: string }] }
        // 成功后官方 UI 还会 dismiss() 一次（rpc 通道）；这里只在 answer 成功后
        // 撤掉 Toast，因为 waterfall 通道的 dismiss 会把面板也关掉。
        function settleQuestion(interaction, answer, title) {
          var cardKey = 'pending:' + interaction.key
          var settled
          try {
            settled = interaction.answer(answer)
          } catch (err) {
            settled = Promise.reject(err)
          }
          return Promise.resolve(settled).then(function () {
            store.removeByKey(cardKey)
            var lines = (answer && answer.answers) || []
            var summary = lines.map(function (a) {
              if (a.custom) return a.custom
              return (a.selected || []).join('、')
            }).filter(function (s) { return s !== '' }).join(' / ')
            store.push({
              title: title || 'DSH-DeepSeek Harness',
              body: summary ? '已作答：' + clip(summary, 120) : '已作答',
              kind: 'success',
              actions: []
            })
          }).catch(function (err) {
            store.push({
              title: title || 'DSH-DeepSeek Harness',
              body: '作答提交失败：' + clip(String((err && err.message) || err || '未知错误'), 120),
              kind: 'error',
              actions: []
            })
            throw err
          })
        }

        function rejectQuestion(interaction, title) {
          var cardKey = 'pending:' + interaction.key
          var settled
          try {
            settled = interaction.dismiss()
          } catch (err) {
            settled = Promise.reject(err)
          }
          return Promise.resolve(settled).then(function () {
            store.removeByKey(cardKey)
            store.push({
              title: title || 'DSH-DeepSeek Harness',
              body: '已拒绝回答',
              kind: 'info',
              actions: []
            })
          }).catch(function (err) {
            store.push({
              title: title || 'DSH-DeepSeek Harness',
              body: '拒绝失败：' + clip(String((err && err.message) || err || '未知错误'), 120),
              kind: 'error',
              actions: []
            })
            throw err
          })
        }

        // 把题目和选项摘要压成一段文字：应用内 / 系统原生 / QQ 三个通道共用同一份内容，
        // 并提示回到 DSH 窗口作答（系统通知只能告知，不能作答）。
        function questionSummaryText(questions, planReview) {
          if (!questions || questions.length === 0) {
            return planReview ? '有待你审阅的计划，请回到 DSH 窗口处理' : '有待回答的问题，请回到 DSH 窗口作答'
          }
          var parts = []
          var head = planReview ? '待审阅计划：' : '待回答：'
          var first = questions[0] || {}
          parts.push(head + clip(String(first.question || ''), 50))
          if (questions.length > 1) {
            parts.push('（共 ' + questions.length + ' 题，请回到 DSH 窗口作答）')
          } else {
            parts.push('（可自由输入，请回到 DSH 窗口作答）')
          }
          var options = Array.isArray(first.options) ? first.options : []
          if (options.length > 0) {
            var labels = options.map(function (o) {
              return parseRecommendedLabel(o && o.label).label
            })
            // Windows 通知正文只有一行（约 200 字），选项多了会被系统截断成
            // 「A / B / C…」这种认不出重点的样子，不如显式写明还剩几项。
            var shown = labels.slice(0, 3)
            var more = labels.length - shown.length
            parts.push('选项：' + clip(shown.join(' / ') + (more > 0 ? ' 等 ' + labels.length + ' 项' : ''), 80))
          }
          return parts.join(' · ')
        }

        // 跳转到某个会话。
        // DSH 0.2.x 起会话导航不再是 `sessions.open(id)`（那个方法已经不存在，
        // 旧写法会抛 TypeError 再被 catch 吞掉，表现就是「点查看没反应」）。
        // 官方 UI 现在统一走 `ctx.uiWorkspace.openSession(id)`。
        // 旧版 DSH 保留 `sessions.open` 作为回退。
        function openSession(sessionId) {
          if (!sessionId) return
          try {
            var ws = ctx.get('uiWorkspace')
            if (ws && typeof ws.openSession === 'function') {
              ws.openSession(sessionId)
              return
            }
          } catch (e) { /* ignore */ }
          try {
            var svc = ctx.get('sessions')
            if (svc && typeof svc.open === 'function') {
              svc.open(sessionId)
              return
            }
          } catch (e) { /* ignore */ }
          if (typeof console !== 'undefined' && console.warn) {
            console.warn('[dsh-notify] 无法跳转会话：找不到 uiWorkspace.openSession')
          }
        }

        // ---- 设置面板的测试按钮 ----
        testApi.testInApp = function () {
          if (!mounted) ensureMounted()
          if (mounted) {
            store.push({
              title: 'DSH-通知测试',
              body: '这是一条应用内通知，提示音已播放 ✓',
              kind: 'info',
              actions: []
            })
          }
          playSound(readSettings().soundId)
          pushLog({ t: Date.now(), title: 'DSH-通知测试', body: '这是一条应用内通知，提示音已播放 ✓', kind: 'info', channel: '测试' })
        }
        testApi.testNative = function () {
          requestNative({
            title: 'DSH-通知测试',
            body: '这是一条系统原生通知（来自 dsh-notify 测试）',
            tag: 'dsh-notify-test-native-' + Date.now(),
            sound: true,
            soundId: readSettings().soundId
          })
          pushLog({ t: Date.now(), title: 'DSH-通知测试', body: '这是一条系统原生通知（来自 dsh-notify 测试）', kind: 'info', channel: '测试' })
        }
        testApi.testApproval = function () {
          if (!mounted) ensureMounted()
          store.push({
            title: 'DSH-通知测试',
            body: '这是一条审批风格通知（模拟工具请求授权）',
            kind: 'approval',
            actions: [
              { label: '批准(模拟)', primary: true, onClick: function () {
                  store.push({ title: 'DSH-通知测试', body: '已模拟批准 ✓', kind: 'success', actions: [] })
                } },
              { label: '拒绝(模拟)', danger: true, onClick: function () {
                  store.push({ title: 'DSH-通知测试', body: '已模拟拒绝', kind: 'info', actions: [] })
                } }
            ]
          })
          playSound(readSettings().soundId)
          pushLog({ t: Date.now(), title: 'DSH-通知测试', body: '这是一条审批风格通知（模拟工具请求授权）', kind: 'approval', channel: '测试' })
        }
        testApi.testQQ = function () {
          requestQQ({
            title: 'DSH-通知测试',
            body: '这是一条 QQ 机器人测试通知（来自 dsh-notify 测试）',
            tag: 'dsh-notify-test-qq-' + Date.now()
          })
          pushLog({ t: Date.now(), title: 'DSH-通知测试', body: '这是一条 QQ 机器人测试通知（来自 dsh-notify 测试）', kind: 'info', channel: '测试 · QQ' })
        }

        // ---- 会话列表监听：新会话 ----
        // 0.1.7 把另外两块从会话列表快照里移走了：待审批 / 待回答 / 计划审阅改由
        // ctx.uiSession.sessionStatus 提供，后台任务改由 ctx.jobs 提供（见下两节）。
        var seenSessions = new Set()
        var blankState = new Map()
        var baselineSeeded = false

        function onList() {
          var list = sessions.list.getSnapshot()
          var byId = list.byId || {}

          // 首次就绪快照 = 基线：只“记住”现状，不通知（避免每次重启把历史会话全部刷一遍）
          if (!baselineSeeded) {
            if (list.phase !== 'ready') return
            baselineSeeded = true
            Object.keys(byId).forEach(function (id) {
              seenSessions.add(id)
              blankState.set(id, !!byId[id].blank)
            })
            syncJobWatches(list)
          }

          Object.keys(byId).forEach(function (id) {
            var row = byId[id]
            if (!seenSessions.has(id)) {
              seenSessions.add(id)
              blankState.set(id, !!row.blank)
              if (!row.blank && !isSubagentRow(row)) notifyNewSession(row)
            } else {
              var wasBlank = blankState.get(id)
              if (wasBlank && !row.blank) {
                blankState.set(id, false)
                if (!isSubagentRow(row)) notifyNewSession(row)
              }
            }
          })

          syncJobWatches(list)
        }

        // ---- 子代理会话识别 ----
        // DSH 的子代理各自拥有独立会话（客户端 SessionSummary.origin === 'subagent'，
        // 服务端 session.header.origin === 'subagent'）。它们不该产生「新会话」和
        // 「任务完成」通知——一次 fan-out 工作流能瞬间刷出几十条，把真正的用户任务淹没。
        // 审批 / 待回答类通知**不过滤**：漏掉一次授权的代价远大于多一条通知。
        function isSubagentRow(row) {
          return !!(row && row.origin === 'subagent')
        }
        function isSubagentSession(sessionId) {
          try {
            return isSubagentRow(sessions.list.getSnapshot().byId[sessionId])
          } catch (e) { return false }
        }

        function notifyNewSession(row) {
          var title = 'DSH-' + (row.displayTitle || '新会话')
          notify({
            title: title,
            body: '新会话已创建：' + (row.displayTitle || row.cwd || row.id),
            kind: 'info',
            category: 'newSession',
            notifyKey: 'session:' + row.id,
            tag: 'session:' + row.id,
            sessionId: row.id,
            actions: [{ label: '查看', primary: true, onClick: function () { openSession(row.id) } }]
          })
        }

        // ---- 待审批 / 待回答 / 计划审阅：ctx.uiSession.sessionStatus ----
        // 0.1.7 里快照是 ReadonlyMap<SessionId, {running, pendingInteraction, completionUnread}>：
        // 每个会话最多一条 pendingInteraction（跨域按 precedence 取最高）。这里只跟随
        // 「当前有效的那一条」，与官方侧边栏 / 审批面板看到的是同一个事实源。
        var pendingSeen = new Map()
        var pendingBaselineSeeded = false

        function onSessionStatus() {
          if (!sessionStatusSource) return
          var map = null
          try { map = sessionStatusSource.getSnapshot() } catch (e) { return }
          if (!map || typeof map.forEach !== 'function') return
          var next = new Map()
          map.forEach(function (status, sessionId) {
            var interaction = status && status.pendingInteraction
            if (interaction && typeof interaction.key === 'string') {
              next.set(interaction.key, { sessionId: sessionId, interaction: interaction })
            }
          })
          // 首次快照 = 基线：只记住现状，不补通知（重启不刷屏）
          if (!pendingBaselineSeeded) {
            pendingBaselineSeeded = true
            pendingSeen = next
            return
          }
          next.forEach(function (entry, key) {
            if (pendingSeen.has(key)) return
            handlePendingInteraction(entry.sessionId, entry.interaction)
          })
          // 在别处（审批面板 / 另一个页面）已应答或已取消的待办：撤掉对应 Toast
          pendingSeen.forEach(function (entry, key) {
            if (!next.has(key)) store.removeByKey('pending:' + key)
          })
          pendingSeen = next
        }

        function handlePendingInteraction(sessionId, interaction) {
          var list = sessions.list.getSnapshot()
          if (focused && currentSessionId() === sessionId) return // 用户正在看这个会话，界面上已有面板
          var title = titleOf(list, sessionId, 'DeepSeek Harness')
          var kind = interaction.kind
          if (kind === 'approval') {
            var reason = interaction.reason ||
              ('工具 ' + (interaction.toolName || '未知工具') + ' 请求授权执行')
            notify({
              title: title,
              body: reason,
              kind: 'approval',
              category: 'approval',
              tag: 'approval:' + interaction.key,
              toastKey: 'pending:' + interaction.key,
              sessionId: sessionId,
              autoDismiss: false,
              actions: [
                { label: '批准', primary: true, onClick: function () { answerApproval(interaction, 'allowed-once', title) } },
                { label: '拒绝', danger: true, onClick: function () { answerApproval(interaction, 'rejected', title) } }
              ]
            })
            return
          }
          // question / plan-review
          var questions = Array.isArray(interaction.questions) ? interaction.questions : []
          var first = questions[0]
          var planReview = kind === 'plan-review' ||
            (questions.length === 1 && first && first.intent && first.intent.kind === 'plan-review')
          // 应用内 / 系统原生 / QQ 共用同一份摘要（题目 + 提示 + 选项），内容一致
          var body = questionSummaryText(questions, planReview)
          notify({
            title: title,
            body: body,
            // 卡片类通知不自动消失：用户可能过一会儿才回来作答
            kind: planReview ? 'plan' : 'question',
            category: 'question',
            tag: 'question:' + interaction.key,
            toastKey: 'pending:' + interaction.key,
            sessionId: sessionId,
            autoDismiss: false,
            actions: [],
            renderBody: function () {
              return React.createElement(QuestionCard, {
                questions: questions,
                rejectLabel: planReview ? '拒绝' : '拒绝回答',
                onSubmit: function (answer) { return settleQuestion(interaction, answer, title) },
                onReject: function () { return rejectQuestion(interaction, title) }
              })
            }
          })
        }

        // ---- 后台任务：ctx.jobs（0.1.7 从会话列表快照移出） ----
        // 名册是「按会话订阅」的：只有 watchRows(sessionId) 过的会话才会有 rows，
        // 每个订阅在服务端都是一条常开的 job.list 流。所以不能无脑给列表里每个
        // 会话都开一条——老会话攒到几十上百个时纯属浪费。只订阅「可能还有任务在跑」
        // 的那部分：
        //   ① 当前会话
        //   ② 正在运行的会话（任务只可能在运行期被创建）
        //   ③ 近期活跃过的会话（updatedAt 在窗口内，兜住「轮次已结束但任务还在跑」）
        //   ④ 名册里当前还有任务的会话（任务比会话活动活得更久时继续盯着）
        var JOB_WATCH_WINDOW_MS = 12 * 60 * 60 * 1000
        var jobStatus = new Map()
        var jobWatches = new Map() // sessionId -> release fn
        var latestJobRows = {}     // 最近一次任务快照的 rows

        function desiredJobWatches(list) {
          var want = new Set()
          var cur = currentSessionId()
          if (cur) want.add(cur)
          var now = Date.now()
          var byId = (list && list.byId) || {}
          Object.keys(byId).forEach(function (sessionId) {
            var row = byId[sessionId]
            if (!row) return
            if (row.running === true) { want.add(sessionId); return }
            var ts = typeof row.updatedAt === 'number' ? row.updatedAt : 0
            if (ts > 0 && now - ts < JOB_WATCH_WINDOW_MS) want.add(sessionId)
          })
          Object.keys(latestJobRows).forEach(function (sessionId) {
            if ((latestJobRows[sessionId] || []).length > 0) want.add(sessionId)
          })
          return want
        }

        function syncJobWatches(list) {
          if (!jobsService) return
          var want = desiredJobWatches(list)
          jobWatches.forEach(function (release, sessionId) {
            if (want.has(sessionId)) return
            try { release() } catch (e) { /* ignore */ }
            jobWatches.delete(sessionId)
          })
          want.forEach(function (sessionId) {
            if (jobWatches.has(sessionId)) return
            try {
              var release = jobsService.watchRows(sessionId)
              jobWatches.set(sessionId, typeof release === 'function' ? release : function () { /* noop */ })
            } catch (e) { /* ignore */ }
          })
        }

        function onJobs() {
          if (!jobsSource) return
          var snap = null
          try { snap = jobsSource.getSnapshot() } catch (e) { return }
          var rows = (snap && snap.rows) || {}
          latestJobRows = rows
          var liveJobKeys = new Set()
          Object.keys(rows).forEach(function (sessionId) {
            ;(rows[sessionId] || []).forEach(function (job) {
              var key = sessionId + ':' + job.id
              liveJobKeys.add(key)
              var prev = jobStatus.get(key)
              if (prev && (prev === 'running' || prev === 'stopping') && prev !== job.status &&
                  (job.status === 'completed' || job.status === 'killed' || job.status === 'failed')) {
                notifyJob(sessionId, job)
              }
              jobStatus.set(key, job.status)
            })
          })
          jobStatus.forEach(function (_value, key) {
            if (!liveJobKeys.has(key)) jobStatus.delete(key)
          })
        }

        function notifyJob(sessionId, job) {
          var list = sessions.list.getSnapshot()
          var body = ''
          var kind = 'info'
          if (job.status === 'completed') { body = '后台任务完成：' + job.label; kind = 'success' }
          else if (job.status === 'killed') { body = '后台任务被中断：' + job.label; kind = 'error' }
          else if (job.status === 'failed') { body = '后台任务失败：' + job.label + (job.detail ? '（' + job.detail + '）' : ''); kind = 'error' }
          else return
          notify({
            title: titleOf(list, sessionId, 'DeepSeek Harness'),
            body: body,
            kind: kind,
            category: 'jobs',
            tag: 'job:' + job.id,
            sessionId: sessionId,
            actions: [{ label: '查看', primary: true, onClick: function () { openSession(sessionId) } }]
          })
        }

        // ---- SSE：服务端事件 ----
        // 只承载服务端独立可判定的事件（turn/end）。审批/问答不再走 SSE ——
        // 客户端本地就有权威事实源（ctx.uiSession.sessionStatus），
        // 两条路径并存只会让同一次审批弹两条通知。
        function handleServerMessage(msg) {
          if (!msg || typeof msg.kind !== 'string') return
          if (msg.kind === 'turn-end') handleTurnEnd(msg)
        }

        function handleTurnEnd(msg) {
          var sessionId = msg.sessionId
          if (!sessionId) return
          if (isSubagentSession(sessionId)) return // 子代理的每一轮都会 turn/end，不通知
          var reason = msg.reason || 'completed'
          var labels = {
            completed: '任务完成',
            aborted: '任务被中断',
            error: '任务失败',
            blocked: '任务受阻',
            interrupted: '任务被中断',
            'max-tokens': '回答达到输出上限'
          }
          var body = labels[reason] || '任务结束'
          var kind = reason === 'completed' ? 'success' : (reason === 'error' || reason === 'aborted' || reason === 'interrupted' ? 'error' : 'warn')
          // 标题具体到会话：服务端已按 sessionTitle 解析标题；没有时从会话列表取
          var title = 'DSH-' + (msg.title || sessionTitleOf(sessions.list.getSnapshot(), sessionId, 'DeepSeek Harness'))
          // 时间用本地时区格式化（YY/MM/DD HH:MM GMT±N），与 QQ 直推内容一致
          var time = typeof msg.time === 'number' ? msg.time : Date.now()
          notify({
            title: title,
            body: body,
            time: time,
            kind: kind,
            category: reason === 'completed' ? 'taskComplete' : 'taskInterrupted',
            tag: 'turn:' + sessionId + ':' + reason,
            sessionId: sessionId,
            // 同一轮结束在多个打开的网页标签间只弹一次 / 响一次（服务端广播带同一 time）
            notifyKey: typeof msg.time === 'number' ? ('turn-end:' + sessionId + ':' + msg.time + ':' + reason) : undefined,
            // 任务完成 / 中断由服务端在 session/event 里直接推 QQ（网页关着也能收到），这里不重复发
            skipQQ: true,
            actions: [{ label: '查看', primary: true, onClick: function () { openSession(sessionId) } }]
          })
        }

        // ---- 订阅 ----
        disposers.push(sessions.list.subscribe(onList))
        try { onList() } catch (e) { /* ignore */ } // 先播种基线并建好 jobs 订阅

        // 待审批 / 待回答 / 计划审阅：ctx.uiSession.sessionStatus
        // 后台任务：ctx.jobs
        // 这两个服务由别的插件提供，apply 执行时往往还没注册（见 resolveOptionalServices
        // 的注释），所以挂订阅这一步必须是「可重入的」：服务一到就挂，挂过就不再挂。
        function attachOptionalServices() {
          resolveOptionalServices()
          // sessionStatus 与 jobs 各自独立挂载：任何一个缺席都不拖住另一个。
          // （0.3.x 里 jobs 服务名或形态变化时，待审批/待回答通知仍应正常工作）
          if (sessionStatusSource && !statusAttached) {
            try {
              disposers.push(sessionStatusSource.subscribe(onSessionStatus))
              onSessionStatus() // 播种基线
              statusAttached = true
            } catch (e) { /* ignore */ }
          }

          if (jobsSource && !jobsAttached) {
            try {
              disposers.push(jobsSource.subscribe(onJobs))
              onJobs() // 播种基线
              jobsAttached = true
            } catch (e) { /* ignore */ }
            // 当前会话变化会影响「该订阅哪些会话」的判断，跟着重算一次。
            try {
              var currentBinding = uiSession && uiSession.adapter && uiSession.adapter.current
              if (currentBinding && typeof currentBinding.subscribe === 'function') {
                disposers.push(currentBinding.subscribe(function () {
                  try { syncJobWatches(sessions.list.getSnapshot()) } catch (e) { /* ignore */ }
                }))
              }
            } catch (e) { /* ignore */ }
          }

          // 挂上后补一次基线（jobs 订阅可能刚刚才建好）
          try { onList() } catch (e) { /* ignore */ }
          return statusAttached && jobsAttached
        }

        // 第一优先：监听 cordis 的服务注册事件，服务一到立刻挂上。
        // cordis 的 Service.notify() 会对每个新注册的服务 emit
        // ('internal/service', name, value)；这是唯一能“零延迟”感知的点。
        // 它属于内部事件，未来可能改名，所以只作为加速，失败就退回轮询。
        try {
          if (typeof ctx.on === 'function') {
            disposers.push(ctx.on('internal/service', function (name) {
              if (name === 'configForms') {
                try { settingsScope.refresh() } catch (e) { /* ignore */ }
                return
              }
              if (name !== 'uiSession' && name !== 'uiSession.sessionStatus' && name !== 'jobs') return
              try { if (!attachOptionalServices()) scheduleAttach() } catch (e) { /* ignore */ }
            }))
          }
        } catch (e) { /* ignore */ }

        // 兜底：短窗口轮询。internal/service 事件是主路径（服务一到就挂），
        // 轮询只覆盖「监听注册之前服务就已到位」这一类漏网情况。
        // 正常启动实测 < 1 秒就位，所以 2 秒（10 次 × 200ms）足够；
        // 2 秒还没等到就认定是真的缺席，打一次告警并停止轮询。
        // 注意事件监听不随轮询停止——之后若有插件慢加载，服务注册仍会被捕获。
        var attachTries = 0
        var attachTimer = null
        var ATTACH_POLL_MAX = 10
        function warnMissing() {
          if (optionalWarned) return
          optionalWarned = true
          if (!sessionStatusSource && typeof console !== 'undefined' && console.warn) {
            console.warn('[dsh-notify] 会话状态服务（uiSession.sessionStatus）不可用：待审批 / 待回答 / 计划审阅通知已禁用')
          }
          if (!jobsSource && typeof console !== 'undefined' && console.warn) {
            console.warn('[dsh-notify] ctx.jobs 不可用：后台任务通知已禁用')
          }
        }
        function scheduleAttach() {
          if ((statusAttached && jobsAttached) || attachTimer) return
          if (attachTries++ >= ATTACH_POLL_MAX) { warnMissing(); return }
          attachTimer = setTimeout(function () {
            attachTimer = null
            if (!attachOptionalServices()) scheduleAttach()
          }, 200)
        }
        disposers.push(function () {
          if (attachTimer) { clearTimeout(attachTimer); attachTimer = null }
        })
        if (!attachOptionalServices()) scheduleAttach()

        var es = null
        try {
          es = new EventSource('/dsh-notify/events')
          es.onmessage = function (ev) {
            try { handleServerMessage(JSON.parse(ev.data)) } catch (e) { /* ignore */ }
          }
          disposers.push(function () { es.close() })
        } catch (e) { /* ignore */ }

        // ---- 清理 ----
        return function () {
          for (var i = disposers.length - 1; i >= 0; i--) {
            try { disposers[i]() } catch (e) { /* ignore */ }
          }
        }
      }, 'dsh-notify: notifications')

      // ---- 设置面板：DSH Web UI 设置 → 通知 ----
      try {
        ctx.slots.inject('settings.section', function () {
          return ctx.slots.register({
            name: 'settings.section',
            id: 'dsh-notify',
            order: 90,
            label: function () { return translate ? translate('nav') : '通知' },
            locale: LOCALE_NS,
            inject: function () {
              try { settingsScope.ensure() } catch (e) { /* ignore */ }
              return { scope: settingsScope, test: testApi, defaults: NOTIFY_DEFAULTS }
            }
          }, NotifySettingsSection)
        })
        if (typeof console !== 'undefined' && console.info) {
          console.info('[dsh-notify] settings.section registered')
        }
      } catch (e) {
        if (typeof console !== 'undefined' && console.error) {
          console.error('[dsh-notify] settings.section registration failed:', e)
        }
      }
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  }
})
