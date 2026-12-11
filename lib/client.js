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
      '.dshn-settings{display:flex;flex-direction:column;gap:14px;max-width:560px;font-family:var(--dsw-font-family,ui-sans-serif,system-ui,"Segoe UI",sans-serif)}',
      '.dshn-settings-title{margin:0;font-size:16px;font-weight:600;line-height:24px;color:var(--dsw-alias-label-primary,#1c1c1e)}',
      '.dshn-settings-desc{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary,#5b616b)}',
      '.dshn-settings-sub{margin:14px 0 4px;font-size:13px;font-weight:600;line-height:20px;color:var(--dsw-alias-label-primary,#1c1c1e)}',
      '.dshn-settings-row{display:flex;align-items:flex-start;gap:10px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));border-radius:10px;background:var(--dsw-alias-bg-layer-1,rgba(0,0,0,.02));cursor:pointer}',
      '.dshn-settings-check{margin:2px 0 0;accent-color:var(--dsw-alias-state-business-primary,#4c7ef3);width:16px;height:16px;flex:none;cursor:pointer}',
      '.dshn-settings-rowText{display:flex;flex-direction:column;gap:2px;min-width:0}',
      '.dshn-settings-rowTitle{font-size:13px;font-weight:500;line-height:18px;color:var(--dsw-alias-label-primary,#1c1c1e)}',
      '.dshn-settings-rowDesc{font-size:12px;line-height:17px;color:var(--dsw-alias-label-tertiary,#8a8f98)}',
      '.dshn-settings-actions{display:flex;flex-wrap:wrap;gap:8px}',
      '.dshn-settings-btn{border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05));color:var(--dsw-alias-label-primary,#1c1c1e);border-radius:8px;padding:6px 14px;font-size:13px;line-height:18px;cursor:pointer}',
      '.dshn-settings-btn:hover{background:var(--dsw-alias-interactive-bg-hover-solid,rgba(0,0,0,.1))}',
      '.dshn-settings-warn{margin:0;font-size:12px;line-height:17px;color:var(--dsw-alias-state-warn-primary,#d9822b)}',
      '.dshn-settings-logHead{display:flex;align-items:center;gap:12px;justify-content:space-between}',
      '.dshn-settings-btn-small{padding:2px 10px;font-size:12px}',
      '.dshn-settings-log{display:flex;flex-direction:column;gap:6px;max-height:320px;overflow-y:auto}',
      '.dshn-log-empty{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,#8a8f98)}',
      '.dshn-log-row{display:flex;gap:8px;align-items:baseline;padding:6px 10px;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08));border-radius:8px;background:var(--dsw-alias-bg-layer-1,rgba(0,0,0,.02));font-size:12px;line-height:17px}',
      '.dshn-log-time{flex:none;font-family:var(--dsw-font-mono,ui-monospace,Menlo,Consolas,monospace);font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8f98);white-space:nowrap}',
      '.dshn-log-title{flex:none;max-width:170px;font-weight:500;color:var(--dsw-alias-label-primary,#1c1c1e);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.dshn-log-body{flex:1;min-width:0;color:var(--dsw-alias-label-secondary,#5b616b);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.dshn-log-channel{flex:none;color:var(--dsw-alias-label-tertiary,#8a8f98);white-space:nowrap}'
    ].join('\n')
    ;(function () {
      if (typeof document === 'undefined') return
      if (document.querySelector('style[data-dsh-notify-css]')) return
      var tag = document.createElement('style')
      tag.setAttribute('data-dsh-notify-css', '1')
      tag.textContent = CSS
      document.head.appendChild(tag)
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
      try {
        var row = list && list.byId && list.byId[sessionId]
        if (row && row.displayTitle) return 'DSH-' + row.displayTitle
      } catch (e) { /* ignore */ }
      return 'DSH-' + (fallback || 'DeepSeek Harness')
    }

    function playSound() {
      try {
        if (!window.__dshNotifyAudio) {
          var a = new Audio('/dsh-notify/audio.wav')
          a.preload = 'auto'
          a.volume = 0.5
          window.__dshNotifyAudio = a
        }
        var el = window.__dshNotifyAudio
        el.currentTime = 0
        var p = el.play()
        if (p && typeof p.catch === 'function') p.catch(function () { /* ignore */ })
      } catch (e) { /* ignore */ }
    }

    function sleep(ms) {
      return new Promise(function (resolve) { window.setTimeout(resolve, ms) })
    }

    // ------------------------------------------------------------------
    // 设置面板（DSH Web UI 设置里的「通知」页）
    // ------------------------------------------------------------------
    var NOTIFY_DEFAULTS = {
      enabled: true,
      inApp: true,
      sound: true,
      native: true,
      newSession: true,
      approval: true,
      question: true,
      taskComplete: true,
      taskInterrupted: true,
      jobs: true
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

    function NotifyToggle(field, label, desc, checked, onSet) {
      return React.createElement('label', { key: field, className: 'dshn-settings-row' },
        React.createElement('input', {
          type: 'checkbox',
          className: 'dshn-settings-check',
          checked: !!checked,
          onChange: function (e) { onSet(field, e.target.checked) }
        }),
        React.createElement('span', { className: 'dshn-settings-rowText' },
          React.createElement('span', { className: 'dshn-settings-rowTitle' }, label),
          desc ? React.createElement('span', { className: 'dshn-settings-rowDesc' }, desc) : null))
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
      var rows = [
        { key: 'enabled', label: '启用通知', desc: '总开关：关闭后不再发出任何通知' },
        { key: 'inApp', label: '应用内通知', desc: '在 DSH 界面右上角显示 Telegram 风格通知' },
        { key: 'sound', label: '提示音', desc: '前台后台都会响，但每条通知各响一次：前台在页面内发声，后台由系统通知发声' },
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
      return React.createElement('section', { className: 'dshn-settings', 'aria-labelledby': 'dshn-settings-title' },
        React.createElement('h2', { id: 'dshn-settings-title', className: 'dshn-settings-title' }, '通知'),
        React.createElement('p', { className: 'dshn-settings-desc' }, '管理 dsh-notify 通知行为：焦点在 DSH 内使用应用内通知，失焦时使用系统原生通知（Windows / macOS）。'),
        rows.map(function (row) {
          return NotifyToggle(row.key, row.label, row.desc, value[row.key], set)
        }),
        React.createElement('h3', { className: 'dshn-settings-sub' }, '通知场景'),
        scenes.map(function (scene) {
          return NotifyToggle(scene.key, scene.label, null, value[scene.key], set)
        }),
        React.createElement('h3', { className: 'dshn-settings-sub' }, '测试'),
        React.createElement('div', { className: 'dshn-settings-actions' },
          React.createElement('button', { type: 'button', className: 'dshn-settings-btn', onClick: function () { if (test.testInApp) test.testInApp() } }, '测试应用内通知'),
          React.createElement('button', { type: 'button', className: 'dshn-settings-btn', onClick: function () { if (test.testNative) test.testNative() } }, '测试系统通知'),
          React.createElement('button', { type: 'button', className: 'dshn-settings-btn', onClick: function () { if (test.testApproval) test.testApproval() } }, '测试审批通知')),
        React.createElement('div', { className: 'dshn-settings-logHead' },
          React.createElement('h3', { className: 'dshn-settings-sub' }, '通知日志（已通知）'),
          React.createElement('button', { type: 'button', className: 'dshn-settings-btn dshn-settings-btn-small', onClick: function () { clearLog() } }, '清空日志')),
        React.createElement('div', { className: 'dshn-settings-log' },
          React.createElement(NotifyLog, null)),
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

    // 设置条目 id：必须与 cordis.patch.yml 的 `id:` 一致（0.1.7 起
    // ctx.configForms.get(entryId) 的 entryId 就是设置命名空间本身）。
    var NOTIFY_ENTRY_ID = 'dsh-notify'

    function apply(ctx) {
      // ---- 字典 ----
      var translate = null
      try {
        ctx.locale.register(LOCALE_NS, { zh: LOCALE_ZH, en: LOCALE_EN })
        translate = ctx.locale.bind(LOCALE_NS)
      } catch (e) { /* 字典注册失败不影响功能 */ }

      // ---- 设置：惰性取 ctx.configForms 的表单（对应服务端导出的 Config schema） ----
      var configFormCached = null
      var testApi = {}
      function getConfigForm() {
        if (configFormCached) return configFormCached
        try {
          var svc = ctx.get('configForms')
          if (svc && typeof svc.get === 'function') {
            configFormCached = svc.get(NOTIFY_ENTRY_ID)
          }
        } catch (e) { /* ignore */ }
        return configFormCached
      }
      function readSettings() {
        var d = NOTIFY_DEFAULTS
        var form = getConfigForm()
        if (!form) return d
        try {
          var snap = form.getSnapshot()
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
        var uiSession = null
        var sessionStatusSource = null // HostObservable<ReadonlyMap<SessionId, SessionStatus>>
        var jobsService = null         // IJobs
        var jobsSource = null          // JobsSource（rosters + 观察状态）
        try {
          uiSession = ctx.get('uiSession') || null
          if (uiSession && uiSession.sessionStatus &&
              typeof uiSession.sessionStatus.getSnapshot === 'function' &&
              typeof uiSession.sessionStatus.subscribe === 'function') {
            sessionStatusSource = uiSession.sessionStatus
          }
        } catch (e) { /* ignore */ }
        try {
          jobsService = ctx.get('jobs') || null
          if (jobsService && jobsService.state &&
              typeof jobsService.state.getSnapshot === 'function' &&
              typeof jobsService.state.subscribe === 'function') {
            jobsSource = jobsService.state
          } else {
            jobsService = null
          }
        } catch (e) { /* ignore */ }

        // 当前会话 id：0.1.7 里 SessionListState 不再带 current，改成
        // ctx.uiSession.adapter.current（官方与 dsh-mnemon 都用这个）。
        function currentSessionId() {
          try {
            var binding = uiSession && uiSession.adapter && uiSession.adapter.current
            var snap = binding && binding.getSnapshot()
            return snap && snap.key ? snap.key : undefined
          } catch (e) { return undefined }
        }

        // ---- 挂载 React 根 ----
        try {
          rootEl = document.createElement('div')
          rootEl.setAttribute('data-dsh-plugin', 'notify')
          document.body.appendChild(rootEl)
          if (ReactDOM.createRoot) {
            var root = ReactDOM.createRoot(rootEl)
            root.render(React.createElement(ToastHost, { store: store }))
            mounted = true
            disposers.push(function () {
              try { root.unmount() } catch (e) { /* ignore */ }
              if (rootEl && rootEl.parentNode) rootEl.parentNode.removeChild(rootEl)
            })
          } else {
            ReactDOM.render(React.createElement(ToastHost, { store: store }), rootEl)
            mounted = true
            disposers.push(function () {
              try { ReactDOM.unmountComponentAtNode(rootEl) } catch (e) { /* ignore */ }
              if (rootEl && rootEl.parentNode) rootEl.parentNode.removeChild(rootEl)
            })
          }
        } catch (e) { /* 渲染失败不影响通知主流程 */ }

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
          var item = {
            title: opts.title,
            body: clip(opts.body || '', 160),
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
          var showInApp = mounted && s.inApp !== false
          var showNative = !focused && s.native !== false
          if (!showInApp && !showNative) return
          var wantSound = s.sound !== false

          if (showInApp) store.push(item)
          if (!focused && showNative) {
            // 后台：声音交给系统通知（Windows/macOS 原生通知自带提示音），
            // 页面这里不再发声——否则同一条通知会响两次。
            requestNative({
              title: opts.title,
              body: clip(opts.nativeBody || opts.body || '', 200),
              tag: opts.tag || 'dsh-notify',
              sound: wantSound
            })
          } else if (wantSound) {
            // 前台，或后台但系统通知被关掉了：只能靠页面内发声
            // （后台标签页的播放可能被浏览器限流，这是浏览器的限制）
            playSound()
          }

          if (opts.notifyKey) markNotified(opts.notifyKey)
          pushLog({
            t: Date.now(),
            title: opts.title,
            body: clip(opts.body || '', 160),
            kind: opts.kind || 'info',
            channel: focused ? '应用内' : (showNative ? '系统' : '应用内')          })
        }

        function requestNative(payload) {
          try {
            fetch('/dsh-notify/native', {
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

        // 系统通知只能展示文字：把题目和全部选项压进正文（Windows Toast 的
        // 第二行文本、macOS 的 body），并提示回窗口作答。
        function nativeQuestionText(questions, planReview) {
          if (!questions || questions.length === 0) {
            return planReview ? '有待你审阅的计划，请回到窗口处理' : '有待回答的问题，请回到窗口作答'
          }
          var parts = []
          var head = planReview ? '待审阅计划：' : '待回答：'
          var first = questions[0] || {}
          parts.push(head + clip(String(first.question || ''), 60))
          var options = Array.isArray(first.options) ? first.options : []
          if (options.length > 0) {
            var labels = options.map(function (o) {
              return parseRecommendedLabel(o && o.label).label
            })
            // Windows 通知正文只有一行（约 200 字），选项多了会被系统截断成
            // 「A / B / C…」这种认不出重点的样子，不如显式写明还剩几项。
            var shown = labels.slice(0, 3)
            var more = labels.length - shown.length
            parts.push('选项：' + clip(shown.join(' / ') + (more > 0 ? ' 等 ' + labels.length + ' 项' : ''), 96))
          }
          if (questions.length > 1) {
            parts.push('（共 ' + questions.length + ' 题，请回到 DSH 窗口作答）')
          } else {
            parts.push('（可自由输入，请回到 DSH 窗口作答）')
          }
          return clip(parts.join(' · '), 200)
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
          if (!mounted) return
          store.push({
            title: 'DSH-通知测试',
            body: '这是一条应用内通知，提示音已播放 ✓',
            kind: 'info',
            actions: []
          })
          playSound()
          pushLog({ t: Date.now(), title: 'DSH-通知测试', body: '这是一条应用内通知，提示音已播放 ✓', kind: 'info', channel: '测试' })
        }
        testApi.testNative = function () {
          requestNative({
            title: 'DSH-通知测试',
            body: '这是一条系统原生通知（来自 dsh-notify 测试）',
            tag: 'dsh-notify-test-native-' + Date.now()
          })
          pushLog({ t: Date.now(), title: 'DSH-通知测试', body: '这是一条系统原生通知（来自 dsh-notify 测试）', kind: 'info', channel: '测试' })
        }
        testApi.testApproval = function () {
          if (!mounted) return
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
          pushLog({ t: Date.now(), title: 'DSH-通知测试', body: '这是一条审批风格通知（模拟工具请求授权）', kind: 'approval', channel: '测试' })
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
              body: clip(reason, 200),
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
          var text = first && first.question ? String(first.question) : ''
          var planReview = kind === 'plan-review' ||
            (questions.length === 1 && first && first.intent && first.intent.kind === 'plan-review')
          var body = planReview
            ? (text ? '待审阅的计划：' + clip(text, 120) : '有待你审阅的计划')
            : (text ? '有待回答：' + clip(text, 120) : '有待回答的问题')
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
            // 系统通知只能「告知」，不能作答：把题目和选项写进去，提示回到窗口作答
            nativeBody: nativeQuestionText(questions, planReview),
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
            body: clip(body, 200),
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
          if (focused && currentSessionId() === sessionId) return // 正在看这个会话，不打扰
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
          notify({
            title: 'DSH-' + (msg.title || 'DeepSeek Harness'),
            body: body,
            kind: kind,
            category: reason === 'completed' ? 'taskComplete' : 'taskInterrupted',
            tag: 'turn:' + sessionId + ':' + reason,
            sessionId: sessionId,
            actions: [{ label: '查看', primary: true, onClick: function () { openSession(sessionId) } }]
          })
        }

        // ---- 订阅 ----
        disposers.push(sessions.list.subscribe(onList))
        try { onList() } catch (e) { /* ignore */ } // 先播种基线并建好 jobs 订阅

        // 待审批 / 待回答 / 计划审阅：ctx.uiSession.sessionStatus
        if (sessionStatusSource) {
          disposers.push(sessionStatusSource.subscribe(onSessionStatus))
          try { onSessionStatus() } catch (e) { /* ignore */ } // 播种基线
        } else if (typeof console !== 'undefined' && console.warn) {
          console.warn('[dsh-notify] ctx.uiSession.sessionStatus 不可用：待审批 / 待回答 / 计划审阅通知已禁用')
        }

        // 后台任务：ctx.jobs
        if (jobsSource) {
          disposers.push(jobsSource.subscribe(onJobs))
          try { onJobs() } catch (e) { /* ignore */ } // 播种基线
          // 当前会话变化会影响「该订阅哪些会话」的判断，跟着重算一次。
          try {
            var currentBinding = uiSession && uiSession.adapter && uiSession.adapter.current
            if (currentBinding && typeof currentBinding.subscribe === 'function') {
              disposers.push(currentBinding.subscribe(function () {
                try { syncJobWatches(sessions.list.getSnapshot()) } catch (e) { /* ignore */ }
              }))
            }
          } catch (e) { /* ignore */ }
        } else if (typeof console !== 'undefined' && console.warn) {
          console.warn('[dsh-notify] ctx.jobs 不可用：后台任务通知已禁用')
        }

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
              return { scope: getConfigForm(), test: testApi, defaults: NOTIFY_DEFAULTS }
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
