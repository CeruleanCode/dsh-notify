// 临时冒烟测试：在无浏览器环境下打桩，验证 dsh-notify 客户端的接线
// （sessionStatus / jobs 订阅 / configForms / 子代理过滤 / 优雅降级）。
// 运行：node tools/smoke-client.mjs
// 用途：DSH 大版本升级后（客户端服务改名/移除）快速回归，防止插件静默停在 pending。
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = fs.readFileSync(path.join(here, '..', 'lib', 'client.js'), 'utf8')

// ---------- React / ReactDOM 桩 ----------
const captured = { store: null, factory: null, sectionOpts: null, sectionComp: null }
const React = {
  // 与真实 React 一致：createElement(type, props, ...children) 里第 3 个及以后的
  // 参数就是子节点，必须并进 props.children —— 否则 h('div',{...},'文本') 的文本会丢。
  createElement(type, props, ...children) {
    const next = Object.assign({}, props || {})
    if (children.length === 1) next.children = children[0]
    else if (children.length > 1) next.children = children
    return { type, props: next }
  },
  useSyncExternalStore(subscribe, getSnapshot) { return getSnapshot() },
  useState(init) { return [typeof init === 'function' ? init() : init, () => {}] },
  useEffect() {},
}
const ReactDOM = {
  createRoot() {
    return {
      render(el) { if (el && el.props && el.props.store) captured.store = el.props.store },
      unmount() {},
    }
  },
  render(el) { if (el && el.props && el.props.store) captured.store = el.props.store },
  unmountComponentAtNode() {},
}
// DSH 0.3.x（React 19）里 createRoot 只在 react-dom/client 上，react-dom 只有 createPortal 等
const ReactDOMClient = {
  createRoot(el) {
    return {
      render(node) { if (node && node.props && node.props.store) captured.store = node.props.store },
      unmount() { if (captured.store) captured.store = null },
    }
  },
}
const ReactDOM19Only = { createPortal: () => null, flushSync: (fn) => fn() } // 无 createRoot / render

// ---------- 浏览器桩 ----------
const ls = new Map()
const focusState = { focused: true }
// 记录监听器，测试里可以真正派发 focus / blur / visibilitychange
const listeners = { window: {}, document: {} }
function addListener(scope, type, fn) {
  (listeners[scope][type] = listeners[scope][type] || []).push(fn)
}
function removeListener(scope, type, fn) {
  const arr = listeners[scope][type] || []
  const i = arr.indexOf(fn)
  if (i >= 0) arr.splice(i, 1)
}
const documentStub = {
  hasFocus: () => focusState.focused,
  visibilityState: 'visible',
  head: { appendChild() {} },
  body: { appendChild() {}, removeChild() {} },
  createElement: () => ({ setAttribute() {}, appendChild() {}, style: {} }),
  querySelector: () => null,
  addEventListener: (t, fn) => addListener('document', t, fn),
  removeEventListener: (t, fn) => removeListener('document', t, fn),
}
const windowStub = {
  __ModuleLoader__: { load(spec) { captured.factory = spec.factory } },
  setTimeout, clearTimeout, setInterval, clearInterval,
  addEventListener: (t, fn) => addListener('window', t, fn),
  removeEventListener: (t, fn) => removeListener('window', t, fn),
}
function fire(scope, type) {
  for (const fn of (listeners[scope][type] || []).slice()) fn()
}
// 切换前台/后台：插件是在事件回调里读 document.hasFocus() 的，光改变量不会生效
function setFocus(value) {
  focusState.focused = value
  fire('window', value ? 'focus' : 'blur')
  fire('document', 'visibilitychange')
}
globalThis.window = windowStub
globalThis.document = documentStub
globalThis.localStorage = {
  getItem: (k) => (ls.has(k) ? ls.get(k) : null),
  setItem: (k, v) => ls.set(k, String(v)),
  removeItem: (k) => ls.delete(k),
}
// 记录页面内放音次数与原生通知请求
const audioPlays = { count: 0 }
const audioInstances = []
const nativeCalls = []
const nativeResponseState = { body: { ok: true } }
const qqCalls = []
const bindCalls = []
let bindStatusResponse = { ok: true, state: { bindId: 'bind-1', kind: 'group', status: 'success', verifyCode: '', openid: '', message: '', elapsedSec: 1 } }
globalThis.Audio = class {
  constructor(src) {
    this.src = src
    this.paused = true
    this.volume = 1
    this.listeners = {}
    audioInstances.push(this)
  }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn) }
  removeEventListener(type, fn) {
    const arr = this.listeners[type] || []
    const i = arr.indexOf(fn)
    if (i >= 0) arr.splice(i, 1)
  }
  pause() { this.paused = true }
  play() { this.paused = false; audioPlays.count += 1; return Promise.resolve() }
}
// 音效列表 / 导入 / 删除的桩状态
const BUILTIN_SOUNDS = [
  { id: 'chime', name: '清脆叮咚', desc: '经典双音铃铛，余韵自然', custom: false },
  { id: 'bell', name: '明亮铃音', desc: '清亮的小铃铛，短促醒目', custom: false },
  { id: 'glass', name: '玻璃风铃', desc: '三声错落的高频轻响', custom: false },
  { id: 'marimba', name: '木琴轻敲', desc: '温暖的木质音色', custom: false },
  { id: 'bubble', name: '气泡轻弹', desc: '俏皮的上升泡泡音', custom: false },
  { id: 'drop', name: '清泉水滴', desc: '两滴清脆的水滴声', custom: false },
  { id: 'rise', name: '上行三音', desc: '三连音上行提醒', custom: false },
  { id: 'soft', name: '柔和提示', desc: '轻柔和弦，安静不打扰', custom: false },
]
const soundState = { custom: [], imports: [], deletes: [], maxBytes: 15 * 1024 * 1024, ffmpeg: true }
const eventSources = []
globalThis.EventSource = class {
  constructor(url) { this.url = url; eventSources.push(this) }
  close() {}
}
globalThis.fetch = (url, init) => {
  if (String(url).includes('/dsh-notify/sounds')) {
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({
        ok: true,
        sounds: { builtin: BUILTIN_SOUNDS, custom: soundState.custom.slice() },
        formats: ['mp3', 'ogg', 'wav', 'aac', 'flac', 'wma', 'aiff'],
        maxBytes: soundState.maxBytes,
        ffmpeg: soundState.ffmpeg,
        defaultSoundId: 'chime',
        selected: SETTINGS.soundId || 'chime',
      }),
    })
  }
  if (String(url).includes('/dsh-notify/sound/import')) {
    const headers = (init && init.headers) || {}
    const name = decodeURIComponent(headers['x-sound-name'] || '')
    const bytes = init && init.body && typeof init.body.byteLength === 'number' ? init.body.byteLength : 0
    soundState.imports.push({ name, bytes, contentType: headers['Content-Type'] })
    const sound = { id: 'custom-' + (soundState.imports.length), name: '我的铃声', desc: '我的音效 · 0.1 KB', custom: true }
    soundState.custom = soundState.custom.concat(sound)
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({
        ok: true,
        sound,
        sounds: { builtin: BUILTIN_SOUNDS, custom: soundState.custom.slice() },
      }),
    })
  }
  if (String(url).includes('/dsh-notify/sound/delete')) {
    let payload = {}
    try { payload = JSON.parse(init && init.body ? init.body : '{}') } catch (e) { payload = {} }
    soundState.deletes.push(payload.id)
    soundState.custom = soundState.custom.filter((s) => s.id !== payload.id)
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({
        ok: true,
        removed: true,
        sounds: { builtin: BUILTIN_SOUNDS, custom: soundState.custom.slice() },
      }),
    })
  }
  if (String(url).includes('/dsh-notify/native')) {
    let payload = null
    try { payload = JSON.parse(init && init.body ? init.body : '{}') } catch (e) { payload = null }
    nativeCalls.push(payload)
    const body = nativeResponseState.body
    return Promise.resolve({ ok: true, json: () => Promise.resolve(body) })
  }
  if (String(url).includes('/dsh-notify/qq/bind')) {
    let payload = {}
    try { payload = JSON.parse(init && init.body ? init.body : '{}') } catch (e) { payload = {} }
    bindCalls.push(payload)
    if (payload.action === 'start') {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ ok: true, bindId: 'bind-1', verifyCode: '4321', kind: payload.kind || 'group', timeoutSec: 60 }),
      })
    }
    if (payload.action === 'status') {
      return Promise.resolve({ ok: true, json: () => Promise.resolve(bindStatusResponse) })
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, cancelled: true }) })
  }
  if (String(url).includes('/dsh-notify/qq')) {
    let payload = null
    try { payload = JSON.parse(init && init.body ? init.body : '{}') } catch (e) { payload = null }
    qqCalls.push(payload)
  }
  return Promise.resolve({ ok: true })
}

new Function('window', 'document', 'localStorage', 'Audio', 'EventSource', 'fetch', source)(
  windowStub, documentStub, globalThis.localStorage, globalThis.Audio, globalThis.EventSource, globalThis.fetch)

const mod = captured.factory((name) => {
  if (name === 'react') return React
  if (name === 'react-dom') return ReactDOM
  if (name === 'react-dom/client') return ReactDOMClient
  throw new Error('unexpected require: ' + name)
})

// ---------- DSH 0.1.7 服务桩 ----------
assert.deepEqual(mod.inject, ['sessions', 'slots'], 'inject 只应保留核心服务')

const SETTINGS = {
  enabled: true, inApp: true, sound: true, native: true, newSession: true,
  soundId: 'chime',
  approval: true, question: true, taskComplete: true, taskInterrupted: true, jobs: true,
  qqEnabled: false, qqIncludeOutput: false, qqAppId: '', qqAppSecret: '', qqOpenIdType: 'group', qqOpenId: '',
}
const NOW = Date.now()
const HOUR = 3600 * 1000
let listState = {
  phase: 'ready',
  ids: ['s1', 's2'],
  byId: {
    s1: { id: 's1', displayTitle: 'proj', blank: false, running: true, updatedAt: NOW },
    s2: { id: 's2', displayTitle: 'proj', blank: false, running: false, updatedAt: NOW },
  },
}
const listSubs = new Set()
const sessions = {
  list: {
    getSnapshot: () => listState,
    subscribe: (fn) => { listSubs.add(fn); return () => listSubs.delete(fn) },
  },
  open() {},
}
const emitList = () => listSubs.forEach((fn) => fn())

// uiSession：0.1.7 的 sessionStatus + adapter.current
let statusMap = new Map()
const statusSubs = new Set()
const currentSubs = new Set()
const current = { value: undefined }
const uiSession = {
  sessionStatus: {
    getSnapshot: () => statusMap,
    subscribe: (fn) => { statusSubs.add(fn); return () => statusSubs.delete(fn) },
  },
  adapter: {
    current: {
      getSnapshot: () => (current.value ? { key: current.value } : undefined),
      subscribe: (fn) => { currentSubs.add(fn); return () => currentSubs.delete(fn) },
    },
  },
}
const emitStatus = () => statusSubs.forEach((fn) => fn())
const setCurrent = (id) => { current.value = id; currentSubs.forEach((fn) => fn()) }

// jobs：0.1.7 的 ctx.jobs（名册按会话订阅）
let jobsRows = {}
const jobsSubs = new Set()
const watched = new Map()
const jobs = {
  state: {
    getSnapshot: () => ({ rows: jobsRows, observed: {} }),
    subscribe: (fn) => { jobsSubs.add(fn); return () => jobsSubs.delete(fn) },
  },
  watchRows(sessionId) {
    watched.set(sessionId, (watched.get(sessionId) || 0) + 1)
    return () => { watched.set(sessionId, watched.get(sessionId) - 1) }
  },
}
const emitJobs = () => jobsSubs.forEach((fn) => fn())

// configForms：0.1.7 的设置读写面
const configSets = []
const configForm = {
  getSnapshot: () => ({ status: 'ready', value: SETTINGS, revision: 1, writable: true, mode: 'host' }),
  subscribe: () => () => {},
  set: async (field, value) => { configSets.push([field, value]); return true },
}
const requestedEntries = []
// DSH 0.3.x 的 settings.describe() 暴露 Loader 实际挂载 id（桌面端为 include:dsh-notify）
const describeMirror = {
  getSnapshot: () => ({ status: 'ready', view: { writable: true, namespaces: [{ ns: 'include:dsh-notify' }] }, error: null }),
  subscribe: () => () => {},
}
const configForms = {
  describe: () => describeMirror,
  get: (entryId) => { requestedEntries.push(entryId); return configForm },
}

const scope = { getSnapshot: () => ({ status: 'ready', value: SETTINGS }), subscribe: () => () => {}, set: async () => {} }
function slotsStub() {
  return {
    inject(_n, cb) { cb() },
    register(opts, comp) { captured.sectionOpts = opts; captured.sectionComp = comp; return () => {} },
  }
}
// 记录「打开会话」的调用（DSH 0.2.x 的导航入口是 uiWorkspace.openSession）
const openedSessions = []
const uiWorkspace = { openSession(id) { openedSessions.push(id) } }
function makeCtx(extra = {}) {
  return Object.assign({
    effect(fn) { const d = fn(); return () => { if (typeof d === 'function') d() } },
    // 插件直接以属性访问 ctx.slots / ctx.locale（cordis 注入后的形态）
    slots: slotsStub(),
    locale: { register() {}, bind: () => (k) => k },
    get(name) {
      if (name === 'sessions') return sessions
      if (name === 'slots') return slotsStub()
      if (name === 'uiSession') return uiSession
      if (name === 'uiWorkspace') return uiWorkspace
      if (name === 'jobs') return jobs
      if (name === 'configForms') return configForms
      if (name === 'locale') return { register() {}, bind: () => (k) => k }
      return undefined
    },
  }, extra)
}

// ---------- 加载 ----------
mod.apply(makeCtx())
const toastStore = captured.store
assert(toastStore, 'toast host mounted')
const snapshot = () => toastStore.getSnapshot()
const bodyOf = (t) => t.body

// 1) 基线：apply 时列表里的会话不该补通知
assert.equal(snapshot().length, 0, '基线不补通知（全新会话）')

// 2) 新会话 → 通知
listState = Object.assign({}, listState, {
  ids: ['s1', 's2', 's3'],
  byId: Object.assign({}, listState.byId, { s3: { id: 's3', displayTitle: 'proj', blank: false, running: true, updatedAt: NOW } }),
})
emitList()
assert.equal(snapshot().length, 1, '新会话应通知')
assert.match(bodyOf(snapshot()[0]), /新会话已创建/)
toastStore.remove(snapshot()[0].id)

// 2b) 子代理会话 → 不通知（且不订阅它的任务名册）
listState = Object.assign({}, listState, {
  ids: ['s1', 's2', 's3', 'sub1'],
  byId: Object.assign({}, listState.byId, {
    sub1: { id: 'sub1', displayTitle: 'sub', blank: false, origin: 'subagent', running: true, updatedAt: NOW },
  }),
})
emitList()
assert.equal(snapshot().length, 0, '子代理会话不应产生「新会话」通知')

// 2c) 陈旧会话 → 不订阅任务名册（控制订阅数量）
listState = Object.assign({}, listState, {
  ids: ['s1', 's2', 's3', 'sub1', 'old1'],
  byId: Object.assign({}, listState.byId, {
    old1: { id: 'old1', displayTitle: 'old', blank: false, running: false, updatedAt: NOW - 48 * HOUR },
  }),
})
emitList()
assert.equal(watched.get('old1'), undefined, '48h 未活动的会话不应被 watchRows')
assert.equal(watched.get('s1'), 1, '运行中的会话应被 watchRows')
assert.equal(watched.get('s2'), 1, '近期活跃的会话应被 watchRows')

// 2d) 切换当前会话 → 立即补上它的订阅
setCurrent('old1')
assert.equal(watched.get('old1'), 1, '当前会话应被 watchRows（即使已陈旧）')
setCurrent(undefined)
snapshot().slice().forEach((t) => toastStore.remove(t.id)) // old1 作为新会话本就该通知，先清干净

// 4) 后台任务结束 → 通知
jobsRows = { s1: [{ id: 'job-1', label: 'build', status: 'running' }] }
emitJobs() // 先记录为 running
jobsRows = { s1: [{ id: 'job-1', label: 'build', status: 'completed' }] }
emitJobs()
const jobToast = snapshot().find((t) => /后台任务完成/.test(bodyOf(t)))
assert(jobToast, '后台任务完成应通知')
assert.match(bodyOf(jobToast), /build/)
toastStore.remove(jobToast.id)

// 4b) SSE turn/end：普通会话通知，子代理不通知
const es = eventSources[0]
assert(es, '应已建立 SSE 连接')
es.onmessage({ data: JSON.stringify({ kind: 'turn-end', sessionId: 'sub1', title: 'proj', reason: 'completed' }) })
assert.equal(snapshot().length, 0, '子代理的 turn/end 不应通知')
es.onmessage({ data: JSON.stringify({ kind: 'turn-end', sessionId: 's1', title: 'proj', reason: 'completed' }) })
assert(snapshot().some((t) => /任务完成/.test(bodyOf(t))), '普通会话的 turn/end 应通知')
snapshot().slice().forEach((t) => toastStore.remove(t.id))

// 4b-2) turn/end 标题具体到会话 + 正文带本地时区短时间戳（YY/MM/DD HH:MM GMT±N）
{
  const fixedTime = new Date(2026, 11, 27, 17, 10, 0).getTime()
  es.onmessage({ data: JSON.stringify({ kind: 'turn-end', sessionId: 's1', title: '会话A', reason: 'completed', time: fixedTime }) })
  const t = snapshot().find((x) => /任务完成/.test(bodyOf(x)))
  assert(t, '应产生任务完成通知')
  assert.equal(t.title, 'DSH-会话A', '标题应具体到会话')
  assert.match(bodyOf(t), /^任务完成 · 26\/12\/27 17:10 GMT[+-]\d+(:\d{2})?$/, '正文应带 YY/MM/DD HH:MM GMT±N 时间戳')
  snapshot().slice().forEach((x) => toastStore.remove(x.id))
}

// 4c) 正在看这个会话时，turn/end 也必须通知（0.8.0 修复：旧焦点守卫会把通知直接丢掉）
setFocus(true)
setCurrent('s1')
es.onmessage({ data: JSON.stringify({ kind: 'turn-end', sessionId: 's1', title: 'proj', reason: 'completed' }) })
assert(snapshot().some((t) => /任务完成/.test(bodyOf(t))), '当前会话完成时也应通知，不能因为焦点在内而丢弃')
setCurrent(undefined)
snapshot().slice().forEach((t) => toastStore.remove(t.id))

// 5) 待审批（sessionStatus）→ 通知带 批准/拒绝
const approval = {
  sessionId: 's2', key: 'approval:1', kind: 'approval', toolName: 'pwsh',
  reason: '工具 pwsh 请求授权执行', answers: [],
  answer(outcome) { this.answers.push(outcome); return Promise.resolve() },
}
statusMap = new Map([['s2', { running: true, pendingInteraction: approval, completionUnread: false }]])
emitStatus()
const apprToast = snapshot().find((t) => t.kind === 'approval')
assert(apprToast, '待审批应通知')
assert.deepEqual(apprToast.actions.map((a) => a.label), ['批准', '拒绝'])

// 6) 批准 → answer('allowed-once') + 回执
apprToast.actions[0].onClick()
await new Promise((r) => setImmediate(r))
assert.deepEqual(approval.answers, ['allowed-once'], '应以 allowed-once 应答')
assert(snapshot().some((t) => /已批准执行/.test(bodyOf(t))), '应显示批准回执')

// 7) 待办在别处解决 → Toast 撤下
const q = { sessionId: 's2', key: 'question:1', kind: 'question', questions: [{ id: 'q', question: '选哪个？' }], answer: () => Promise.resolve() }
statusMap = new Map([['s2', { running: true, pendingInteraction: q, completionUnread: false }]])
emitStatus()
assert(snapshot().some((t) => t.toastKey === 'pending:question:1'), '待回答应通知')
statusMap = new Map()
emitStatus()
assert(!snapshot().some((t) => t.toastKey === 'pending:question:1'), '解决后应撤下 Toast')

// 7b) 问题卡片：选项 / 自由输入 / 提交 / 拒绝
//
// QuestionCard 是真正的函数组件（内部用 useState）。用一套极小的 hooks 桩
// 把它渲染成元素树，再按 className 找出输入框与按钮，模拟用户操作，
// 以此验证提交给 PendingQuestion.answer 的载荷形状与官方 QuestionComposer 一致。
function mountComponent(fn, props) {
  const stateSlots = []
  const effectSlots = []
  let stateIndex = 0
  let effectIndex = 0
  return {
    render() {
      const savedState = React.useState
      const savedEffect = React.useEffect
      React.useState = (init) => {
        const at = stateIndex++
        if (!(at in stateSlots)) stateSlots[at] = typeof init === 'function' ? init() : init
        return [stateSlots[at], (value) => { stateSlots[at] = typeof value === 'function' ? value(stateSlots[at]) : value }]
      }
      const pendingEffects = []
      React.useEffect = (cb) => {
        const at = effectIndex++
        if (!(at in effectSlots)) { effectSlots[at] = true; pendingEffects.push(cb) }
      }
      let tree
      try {
        stateIndex = 0
        effectIndex = 0
        tree = fn(props)
      } finally {
        React.useState = savedState
        React.useEffect = savedEffect
      }
      pendingEffects.forEach((cb) => { try { cb() } catch (e) { /* ignore */ } })
      return tree
    },
  }
}
function walk(node, visit) {
  if (node === null || node === undefined) return
  if (typeof node === 'string' || typeof node === 'number') { visit(node); return }
  if (typeof node !== 'object') return
  if (Array.isArray(node)) { node.forEach((n) => walk(n, visit)); return }
  visit(node)
  const kids = node.props && node.props.children
  if (kids !== undefined) walk(kids, visit)
}
function findAll(root, className) {
  const out = []
  walk(root, (n) => {
    if (typeof n !== 'object' || !n.props) return
    const cls = n.props.className
    if (typeof cls === 'string' && cls.split(/\s+/).includes(className)) out.push(n)
  })
  return out
}
function textOf(node) {
  let s = ''
  walk(node, (n) => { if (typeof n === 'string') s += n })
  return s
}
function byText(root, className, re) {
  return findAll(root, className).find((n) => re.test(textOf(n)))
}
// 模拟浏览器事件冒泡：从 target 一路向上调用 onClick，直到 stopPropagation 或到根
function clickBubble(root, target, ev = {}) {
  const path = []
  ;(function find(node, trail) {
    if (!node || typeof node !== 'object') return false
    const next = trail.concat([node])
    if (node === target) { path.push(...next); return true }
    const kids = node.props && node.props.children
    if (kids === undefined) return false
    const arr = Array.isArray(kids) ? kids : [kids]
    for (const k of arr) { if (find(k, next)) return true }
    return false
  })(root, [])
  assert(path.length > 0, '目标节点应在渲染树内')
  const event = Object.assign({ __stopped: false, stopPropagation() { this.__stopped = true } }, ev)
  for (let i = path.length - 1; i >= 0; i--) {
    const fn = path[i].props && path[i].props.onClick
    if (typeof fn === 'function') fn(event)
    if (event.__stopped) break
  }
  return event
}

const qCalls = []
const q2 = {
  sessionId: 's2', key: 'question:1', kind: 'question',
  questions: [{
    id: 'q1',
    question: '继续用哪个方案？',
    header: '选择',
    options: [
      { label: '方案A(推荐)', description: '稳妥' },
      { label: '方案B' },
    ],
  }],
  answer: (a) => { qCalls.push({ type: 'answer', payload: a }); return Promise.resolve() },
  dismiss: () => { qCalls.push({ type: 'dismiss' }); return Promise.resolve() },
}
statusMap = new Map([['s2', { running: true, pendingInteraction: q2, completionUnread: false }]])
emitStatus()
const qToast = snapshot().find((t) => t.toastKey === 'pending:question:1')
assert(qToast, '问题应产生一张卡片')
assert.equal(qToast.autoDismiss, false, '问题卡片不应自动消失')
assert.equal(typeof qToast.renderBody, 'function', '问题卡片应自定义渲染')

const cardEl = qToast.renderBody(qToast)
assert(cardEl && cardEl.props && typeof cardEl.props.onSubmit === 'function', '卡片应带 onSubmit')
const card = mountComponent(cardEl.type, cardEl.props)
assert(/继续用哪个方案/.test(textOf(card.render())), '卡片应显示题面')

// 选项标签去掉「(推荐)」后缀，但仍展示「（推荐）」提示
const optText = textOf(card.render())
assert(/方案A/.test(optText) && /推荐/.test(optText), '选项应展示推荐项')
assert(!/方案A\(推荐\)/.test(optText), '展示时应剥掉原始后缀')

// 直接点选项（未改动输入框）→ payload.selected 用**原始标签**
{
  qCalls.length = 0
  let tree = card.render()
  const optButtons = findAll(tree, 'dshn-q-opt')
  assert.equal(optButtons.length, 2, '应渲染两个选项')
  optButtons[1].props.onClick()
  tree = card.render()
  const submitBtn = byText(tree, 'dshn-btn', /提交/)
  assert(submitBtn, '应有提交按钮')
  submitBtn.props.onClick()
  await new Promise((r) => setTimeout(r, 0))
  const call = qCalls.find((c) => c.type === 'answer')
  assert(call, '点提交应调用 answer')
  assert.deepEqual(call.payload.answers[0].selected, ['方案B'], '提交应使用原始选项标签')
}

// 自由输入 → selected 清空、custom 承载答案
{
  qCalls.length = 0
  let tree = card.render()
  const input = findAll(tree, 'dshn-q-input')[0]
  assert(input, '应有自由输入框')
  input.props.onChange({ target: { value: '我自己写一个方案C' } })
  tree = card.render()
  byText(tree, 'dshn-btn', /提交/).props.onClick()
  await new Promise((r) => setTimeout(r, 0))
  const call = qCalls.find((c) => c.type === 'answer')
  assert(call, '自由输入也应调用 answer')
  assert.equal(call.payload.answers[0].custom, '我自己写一个方案C', '自由输入应写入 custom')
  assert.deepEqual(call.payload.answers[0].selected, [], '自由输入时 selected 应为空')
  assert.equal(call.payload.answers[0].id, 'q1', '答案应带题目 id')
}

// 回车提交（并忽略输入法组字中的回车）
{
  qCalls.length = 0
  let tree = card.render()
  findAll(tree, 'dshn-q-input')[0].props.onChange({ target: { value: '回车提交的答案' } })
  tree = card.render()
  let prevented = false
  findAll(tree, 'dshn-q-input')[0].props.onKeyDown({ key: 'Enter', shiftKey: false, nativeEvent: {}, preventDefault: () => { prevented = true } })
  await new Promise((r) => setTimeout(r, 0))
  assert(prevented, '回车应阻止默认换行')
  assert(qCalls.some((c) => c.type === 'answer'), '回车应提交')
}
{
  qCalls.length = 0
  let tree = card.render()
  findAll(tree, 'dshn-q-input')[0].props.onChange({ target: { value: '组字中' } })
  tree = card.render()
  findAll(tree, 'dshn-q-input')[0].props.onKeyDown({ key: 'Enter', shiftKey: false, nativeEvent: { isComposing: true }, preventDefault: () => {} })
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(qCalls.filter((c) => c.type === 'answer').length, 0, '输入法组字中的回车不应提交')
}

// 拒绝按钮 → interaction.dismiss()
{
  qCalls.length = 0
  const tree = card.render()
  const rejectBtn = byText(tree, 'dshn-btn', /拒绝/)
  assert(rejectBtn, '应有拒绝按钮')
  rejectBtn.props.onClick()
  await new Promise((r) => setTimeout(r, 0))
  assert(qCalls.some((c) => c.type === 'dismiss'), '拒绝应调用 dismiss')
}

// 7c) 系统通知文本：应包含题目 + 选项摘要
{
  nativeCalls.length = 0
  setFocus(false)
  statusMap = new Map([['s9', { running: true, pendingInteraction: {
    sessionId: 's9', key: 'question:9', kind: 'question',
    questions: [{ id: 'x', question: '要删除哪些文件？', options: [{ label: '旧日志(推荐)' }, { label: '缓存' }] }],
    answer: () => Promise.resolve(), dismiss: () => Promise.resolve(),
  }, completionUnread: false }]])
  listState = Object.assign({}, listState, {
    ids: listState.ids.concat('s9'),
    byId: Object.assign({}, listState.byId, { s9: { id: 's9', displayTitle: 'proj', blank: false, running: true, updatedAt: NOW } }),
  })
  emitList()
  emitStatus()
  const last = nativeCalls[nativeCalls.length - 1]
  assert(last, '后台应请求系统原生通知')
  assert(/要删除哪些文件/.test(last.body), '系统通知应包含题目')
  assert(/旧日志/.test(last.body) && /缓存/.test(last.body), '系统通知应列出选项')
  assert(!/\(推荐\)/.test(last.body), '系统通知文本应剥掉推荐后缀')
  assert(/回到 DSH 窗口|回到窗口/.test(last.body), '系统通知应提示回到窗口作答')
  setFocus(true)
  statusMap = new Map()
  emitStatus()
}

// 7d) 多题向导：非最后一题是「下一题」，最后一题才提交，两题答案都要带上
{
  qCalls.length = 0
  const multi = {
    sessionId: 's5', key: 'question:5', kind: 'question',
    questions: [
      { id: 'm1', question: '第一问：用哪种数据库？', options: [{ label: 'SQLite' }, { label: 'Postgres' }] },
      { id: 'm2', question: '第二问：要不要迁移？' },
    ],
    answer: (a) => { qCalls.push({ type: 'answer', payload: a }); return Promise.resolve() },
    dismiss: () => { qCalls.push({ type: 'dismiss' }); return Promise.resolve() },
  }
  statusMap = new Map([['s5', { running: true, pendingInteraction: multi, completionUnread: false }]])
  emitStatus()
  const mToast = snapshot().find((t) => t.toastKey === 'pending:question:5')
  assert(mToast, '多题也应产生卡片')
  const mCard = mountComponent(mToast.renderBody({}).type, mToast.renderBody({}).props)

  let tree = mCard.render()
  assert(/第 1 \/ 2 题/.test(textOf(tree)), '多题应显示进度')
  assert(byText(tree, 'dshn-btn', /下一题/), '非最后一题应显示「下一题」')
  findAll(tree, 'dshn-q-opt')[1].props.onClick()
  byText(mCard.render(), 'dshn-btn', /下一题/).props.onClick()

  tree = mCard.render()
  assert(/第 2 \/ 2 题/.test(textOf(tree)), '应进入第二题')
  assert(byText(tree, 'dshn-btn', /上一题/), '第二题应可回上一题')
  assert(byText(tree, 'dshn-btn', /提交/), '最后一题应显示「提交」')
  findAll(tree, 'dshn-q-input')[0].props.onChange({ target: { value: '先不迁移' } })
  byText(mCard.render(), 'dshn-btn', /提交/).props.onClick()
  await new Promise((r) => setTimeout(r, 0))

  const call = qCalls.find((c) => c.type === 'answer')
  assert(call, '多题提交应调用 answer')
  assert.equal(call.payload.answers.length, 2, '两题都要提交')
  assert.deepEqual(call.payload.answers[0].selected, ['Postgres'], '第一题保留所选项')
  assert.equal(call.payload.answers[1].custom, '先不迁移', '第二题用自由输入')
  statusMap = new Map()
  emitStatus()
}

// 7e) 没作答就提交 → 就地报错，不发请求
{
  qCalls.length = 0
  statusMap = new Map([['s6', { running: true, pendingInteraction: {
    sessionId: 's6', key: 'question:6', kind: 'question',
    questions: [{ id: 'e1', question: '选一个？', options: [{ label: '甲' }, { label: '乙' }] }],
    answer: (a) => { qCalls.push({ type: 'answer', payload: a }); return Promise.resolve() },
    dismiss: () => Promise.resolve(),
  }, completionUnread: false }]])
  emitStatus()
  const eToast = snapshot().find((t) => t.toastKey === 'pending:question:6')
  const eCard = mountComponent(eToast.renderBody({}).type, eToast.renderBody({}).props)
  // 单选默认可能预选推荐项，这里两个选项都不带推荐后缀 → 初始为空
  byText(eCard.render(), 'dshn-btn', /提交/).props.onClick()
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(qCalls.filter((c) => c.type === 'answer').length, 0, '未作答不应提交')
  assert(/请选择一个选项/.test(textOf(eCard.render())), '应就地提示未作答')
  statusMap = new Map()
  emitStatus()
}

// 7f) 常驻卡片不会被普通通知挤掉（store 有堆叠上限，但只裁会自己消失的）
{
  snapshot().slice().forEach((t) => toastStore.remove(t.id))
  toastStore.push({ title: 't', body: 'b', autoDismiss: false, toastKey: 'pending:keep' })
  for (let i = 0; i < 6; i++) toastStore.push({ title: 't' + i, body: 'b', kind: 'info' })
  assert(snapshot().some((t) => t.toastKey === 'pending:keep'), '常驻卡片不应被普通通知挤掉')
  assert(snapshot().filter((t) => t.autoDismiss !== false).length <= 4, '普通通知仍应有上限')
  snapshot().slice().forEach((t) => toastStore.remove(t.id))
}

// 8) 设置：应向 configForms.describe() 询问实际命名空间并绑定表单
const face = captured.sectionOpts.inject()
assert.equal(typeof face.scope.getSnapshot, 'function', '设置面板应注入设置门面')
assert.equal(typeof face.scope.subscribe, 'function', '设置门面应提供 subscribe')
assert.equal(typeof face.scope.set, 'function', '设置门面应提供 set')
assert.equal(face.scope.getSnapshot().status, 'ready', '门面应绑定到可用表单')
assert.equal(face.scope.getSnapshot().value.qqOpenIdType, 'group', '门面应返回表单快照值')
assert(requestedEntries.includes('include:dsh-notify'), "应按 describe 暴露的命名空间 include:dsh-notify 调 configForms.get")

// 8b) 提示音：前台在页面内发声，后台交给系统通知发声（各响一次，不重复）
//
// 前台：不应请求原生通知，且页面内应放音一次。
setFocus(true)
nativeCalls.length = 0
audioPlays.count = 0
listState = Object.assign({}, listState, {
  ids: listState.ids.concat('sfg'),
  byId: Object.assign({}, listState.byId, { sfg: { id: 'sfg', displayTitle: 'proj', blank: false, running: true, updatedAt: NOW } }),
})
emitList()
assert.equal(nativeCalls.length, 0, '前台不应请求系统原生通知')
assert.equal(audioPlays.count, 1, '前台应在页面内放音一次')
snapshot().slice().forEach((t) => toastStore.remove(t.id))

// 后台：应请求原生通知并带上 sound=true，页面内不应再放音（否则会响两次）。
setFocus(false)
nativeCalls.length = 0
audioPlays.count = 0
listState = Object.assign({}, listState, {
  ids: listState.ids.concat('sbg'),
  byId: Object.assign({}, listState.byId, { sbg: { id: 'sbg', displayTitle: 'proj', blank: false, running: true, updatedAt: NOW } }),
})
emitList()
assert.equal(nativeCalls.length, 1, '后台应请求一次系统原生通知')
assert.equal(nativeCalls[0].sound, true, '后台的系统通知应带 sound=true')
assert.equal(audioPlays.count, 0, '后台不应在页面内重复放音')
snapshot().slice().forEach((t) => toastStore.remove(t.id))

// 后台 + 关掉系统通知通道：只剩页面内发声这一条路，仍应放音。
setFocus(false)
nativeCalls.length = 0
audioPlays.count = 0
SETTINGS.native = false
listState = Object.assign({}, listState, {
  ids: listState.ids.concat('sbg2'),
  byId: Object.assign({}, listState.byId, { sbg2: { id: 'sbg2', displayTitle: 'proj', blank: false, running: true, updatedAt: NOW } }),
})
emitList()
assert.equal(nativeCalls.length, 0, '系统通知关闭时不应请求原生通知')
assert.equal(audioPlays.count, 1, '系统通知关闭时后台仍应尝试页面内放音')
SETTINGS.native = true
setFocus(true)
snapshot().slice().forEach((t) => toastStore.remove(t.id))

// 8c) 「查看」按钮必须真的跳转会话。
// DSH 0.2.x 的导航入口是 uiWorkspace.openSession(id)；旧的 sessions.open 已不存在，
// 这正是「点查看没反应」的成因，所以这里锁死这条路径。
openedSessions.length = 0
es.onmessage({ data: JSON.stringify({ kind: 'turn-end', sessionId: 's1', title: 'proj', reason: 'completed' }) })
const viewToast = snapshot().find((t) => (t.actions || []).some((a) => a.label === '查看'))
assert(viewToast, '任务完成通知应带「查看」按钮')
const viewAction = viewToast.actions.find((a) => a.label === '查看')
viewAction.onClick()
assert.deepEqual(openedSessions, ['s1'], '「查看」应调用 uiWorkspace.openSession(s1)')
snapshot().slice().forEach((t) => toastStore.remove(t.id))

// 8d) 点通知正文（onOpen）也应跳转
openedSessions.length = 0
es.onmessage({ data: JSON.stringify({ kind: 'turn-end', sessionId: 's2', title: 'proj', reason: 'completed' }) })
const bodyToast = snapshot().find((t) => t.onOpen)
assert(bodyToast, '通知正文应可点击')
bodyToast.onOpen()
assert.deepEqual(openedSessions, ['s2'], '点正文应调用 uiWorkspace.openSession(s2)')
snapshot().slice().forEach((t) => toastStore.remove(t.id))

// 8e) QQ 机器人通道：默认关闭 → 不请求 /dsh-notify/qq
qqCalls.length = 0
listState = Object.assign({}, listState, {
  ids: listState.ids.concat('sqq0'),
  byId: Object.assign({}, listState.byId, { sqq0: { id: 'sqq0', displayTitle: 'proj', blank: false, running: true, updatedAt: NOW } }),
})
emitList()
assert.equal(qqCalls.length, 0, 'QQ 通道默认关闭时不应请求 /dsh-notify/qq')
snapshot().slice().forEach((t) => toastStore.remove(t.id))

// 8f) 开启 QQ 通道 → 每条通知都推送一次；turn-end 由服务端直推，客户端不重复推
SETTINGS.qqEnabled = true
qqCalls.length = 0
listState = Object.assign({}, listState, {
  ids: listState.ids.concat('sqq1'),
  byId: Object.assign({}, listState.byId, { sqq1: { id: 'sqq1', displayTitle: 'proj', blank: false, running: true, updatedAt: NOW } }),
})
emitList()
assert.equal(qqCalls.length, 1, '开启 QQ 通道后通知应推送一次')
assert.match(qqCalls[0].title, /proj/, 'QQ 推送应带标题')
assert.match(qqCalls[0].body, /新会话已创建/, 'QQ 推送应带正文')
snapshot().slice().forEach((t) => toastStore.remove(t.id))

qqCalls.length = 0
es.onmessage({ data: JSON.stringify({ kind: 'turn-end', sessionId: 's1', title: 'proj', reason: 'completed' }) })
assert.equal(qqCalls.length, 0, 'turn-end 由服务端直推 QQ，客户端不应重复推送')
SETTINGS.qqEnabled = false
snapshot().slice().forEach((t) => toastStore.remove(t.id))

// 8f-2) 三通道内容一致：应用内 / 系统原生 / QQ 使用同一份正文（含本地时间戳）
{
  SETTINGS.qqEnabled = true
  setFocus(false)
  nativeCalls.length = 0
  qqCalls.length = 0
  listState = Object.assign({}, listState, {
    ids: listState.ids.concat('scons'),
    byId: Object.assign({}, listState.byId, { scons: { id: 'scons', displayTitle: '一致会话', blank: false, running: true, updatedAt: NOW } }),
  })
  emitList()
  const item = snapshot().find((t) => /新会话已创建/.test(bodyOf(t)))
  assert(item, '应产生新会话通知')
  assert.match(bodyOf(item), /GMT[+-]\d+/, '通知正文应带本地时区时间戳')
  assert.equal(nativeCalls.length, 1, '后台应请求系统原生通知')
  assert.equal(qqCalls.length, 1, '开启 QQ 通道应推送一次')
  assert.equal(nativeCalls[0].title, item.title, '系统原生通知标题应与应用内一致')
  assert.equal(nativeCalls[0].body, bodyOf(item), '系统原生通知正文应与应用内一致')
  assert.equal(qqCalls[0].title, item.title, 'QQ 推送标题应与应用内一致')
  assert.equal(qqCalls[0].body, bodyOf(item), 'QQ 推送正文应与应用内一致')
  setFocus(true)
  SETTINGS.qqEnabled = false
  snapshot().slice().forEach((t) => toastStore.remove(t.id))
}

// 8g) 设置面板：QQ 字段可编辑，secret 不回显；测试按钮走 /dsh-notify/qq
{
  configSets.length = 0
  qqCalls.length = 0
  const face = captured.sectionOpts.inject()
  const settingsCard = mountComponent(captured.sectionComp, face)
  const sectionTree = settingsCard.render()
  const text = textOf(sectionTree)
  assert(/启用 QQ 机器人通知/.test(text), '设置面板应有 QQ 总开关')
  assert(/附带 AI 最终输出/.test(text), '设置面板应有「附带 AI 最终输出」选项')
  // 开关行应是 role=switch 的按钮（现代化开关，而非原生 checkbox）
  {
    let switchRows = 0
    walk(sectionTree, (n) => {
      if (typeof n !== 'object' || !n.props) return
      if (n.props.role === 'switch' && typeof n.props.className === 'string' && n.props.className.includes('dshn-settings-row')) switchRows++
    })
    assert(switchRows >= 10, '设置面板的开关行应渲染为 role=switch 开关')
  }
  const fields = []
  walk(sectionTree, (n) => {
    if (typeof n !== 'object' || !n.props || typeof n.type !== 'function') return
    if ('onCommit' in n.props && 'label' in n.props) fields.push(n)
  })
  const appIdField = fields.find((f) => f.props.label === 'AppID')
  const secretField = fields.find((f) => f.props.label === 'AppSecret')
  const openIdField = fields.find((f) => f.props.label === 'OpenID')
  assert(appIdField && secretField && openIdField, '设置面板应渲染 AppID / AppSecret / OpenID 字段')
  assert.equal(secretField.props.type, 'password', 'AppSecret 应使用密码输入框')
  assert.equal(secretField.props.value, '', 'AppSecret 不应从 snapshot 回显')

  const appIdCard = mountComponent(appIdField.type, appIdField.props)
  const appIdInput = findAll(appIdCard.render(), 'dshn-settings-input')[0]
  appIdInput.props.onChange({ target: { value: '102000000' } })
  findAll(appIdCard.render(), 'dshn-settings-input')[0].props.onBlur()
  assert(configSets.some(([k, v]) => k === 'qqAppId' && v === '102000000'), 'AppID 失焦应写入配置')

  const secretCard = mountComponent(secretField.type, secretField.props)
  const secretInput = findAll(secretCard.render(), 'dshn-settings-input')[0]
  secretInput.props.onChange({ target: { value: 'sec-123' } })
  findAll(secretCard.render(), 'dshn-settings-input')[0].props.onBlur()
  assert(configSets.some(([k, v]) => k === 'qqAppSecret' && v === 'sec-123'), 'AppSecret 失焦应写入配置')
  assert.equal(findAll(secretCard.render(), 'dshn-settings-input')[0].props.value, '', '提交后输入框应清空')

  const testQQBtn = byText(sectionTree, 'dshn-settings-btn', /测试 QQ 通知/)
  assert(testQQBtn, '应提供测试 QQ 通知按钮')
  testQQBtn.props.onClick()
  assert.equal(qqCalls.length, 1, '测试 QQ 通知应请求 /dsh-notify/qq')
  assert.match(qqCalls[0].title, /通知测试/, '测试 QQ 推送应带测试标题')
}

// 8h) QQ OpenID 自动获取：点击按钮 → 调 /dsh-notify/qq/bind start → 轮询拿到 OpenID → 写回配置
{
  const saved = { qqAppId: SETTINGS.qqAppId, qqOpenId: SETTINGS.qqOpenId, qqOpenIdType: SETTINGS.qqOpenIdType }
  SETTINGS.qqAppId = '102000000'
  SETTINGS.qqOpenId = ''
  SETTINGS.qqOpenIdType = 'group'
  configSets.length = 0
  bindCalls.length = 0
  bindStatusResponse = { ok: true, state: { bindId: 'bind-1', kind: 'group', status: 'success', verifyCode: '', openid: 'GROUP_OPENID_1', message: '已获取 OpenID', elapsedSec: 2 } }
  const realSetInterval = windowStub.setInterval
  const realClearInterval = windowStub.clearInterval
  const intervals = []
  windowStub.setInterval = (fn, ms) => { intervals.push({ fn, ms }); return 9999 }
  windowStub.clearInterval = () => {}
  try {
    const face = captured.sectionOpts.inject()
    const card = mountComponent(captured.sectionComp, face)
    const tree = card.render()
    const bindBtn = byText(tree, 'dshn-settings-btn', /自动获取 OpenID/)
    assert(bindBtn, '应提供「自动获取 OpenID」按钮')
    bindBtn.props.onClick()
    await new Promise((r) => setTimeout(r, 0))
    assert(bindCalls.some((c) => c.action === 'start' && c.kind === 'group'), '点击应请求 /dsh-notify/qq/bind start')
    assert.equal(intervals.length, 1, '启动绑定后应开始轮询')
    const tree2 = card.render()
    assert(/4321/.test(textOf(tree2)), '等待中应显示 4 位验证码')
    intervals[0].fn()
    await new Promise((r) => setTimeout(r, 0))
    assert(bindCalls.some((c) => c.action === 'status' && c.bindId === 'bind-1'), '应轮询绑定状态')
    assert(configSets.some(([k, v]) => k === 'qqOpenId' && v === 'GROUP_OPENID_1'), '绑定成功后应把 OpenID 写回配置')
  } finally {
    windowStub.setInterval = realSetInterval
    windowStub.clearInterval = realClearInterval
    SETTINGS.qqAppId = saved.qqAppId
    SETTINGS.qqOpenId = saved.qqOpenId
    SETTINGS.qqOpenIdType = saved.qqOpenIdType
  }
}

// 8i) 提示音效：多路播放不会互相打断、选择 / 试听 / 导入 / 删除
{
  audioInstances.length = 0
  audioPlays.count = 0
  configSets.length = 0
  soundState.custom = []
  soundState.imports.length = 0
  soundState.deletes.length = 0
  SETTINGS.soundId = 'chime'
  const face = captured.sectionOpts.inject()
  const card = mountComponent(captured.sectionComp, face)
  card.render()
  await new Promise((r) => setTimeout(r, 0))
  let tree = card.render()
  let text = textOf(tree)
  assert(/内置音效/.test(text), '设置面板应有内置音效区域')
  assert(findAll(tree, 'dshn-sound-tile').length >= 8, '应渲染至少 8 个内置音效')
  assert(/MP3 \/ OGG \/ WAV \/ AAC \/ FLAC \/ WMA \/ AIFF/.test(text), '导入入口应展示支持的音频格式')
  assert(byText(tree, 'dshn-sound-importTitle', /导入音效/), '应提供导入音效入口')

  // 选择音效卡片并试听
  const dropTile = findAll(tree, 'dshn-sound-tile').find((t) => t.props['data-sound-id'] === 'drop')
  assert(dropTile, '应有清泉水滴音效')
  assert.equal(dropTile.props.role, 'radio', '音效卡片应为可键盘访问的 radio')
  assert.equal(dropTile.props.tabIndex, 0, '音效卡片应可 Tab 聚焦')
  // 防框选：mousedown 必须 preventDefault，卡片有 user-select:none
  let prevented = false
  dropTile.props.onMouseDown({ preventDefault() { prevented = true } })
  assert(prevented, '按下卡片应阻止默认文字选择行为（防双击框选）')
  // 点卡片文字区域（冒泡到卡片）一次单击即可切换并试听
  const dropName = findAll(dropTile, 'dshn-sound-name')[0]
  clickBubble(tree, dropName)
  assert(configSets.some(([k, v]) => k === 'soundId' && v === 'drop'), '点击音效卡片应写入 soundId')
  assert.equal(audioInstances.length, 1, '点击音效应播放一次试听')
  assert.equal(audioInstances[0].src, '/dsh-notify/sound?id=drop', '试听应请求所选音效')
  SETTINGS.soundId = 'drop'

  // 再验证：点卡片空白 / 图标（不点播放按钮）同样一次单击切换
  tree = card.render()
  const riseTile = findAll(tree, 'dshn-sound-tile').find((t) => t.props['data-sound-id'] === 'rise')
  configSets.length = 0
  clickBubble(tree, findAll(riseTile, 'dshn-sound-dot')[0])
  assert(configSets.some(([k, v]) => k === 'soundId' && v === 'rise'), '点卡片图标一次单击也应切换音效')
  // 键盘 Enter / 空格切换
  configSets.length = 0
  riseTile.props.onKeyDown({ key: 'Enter', preventDefault() {} })
  assert(configSets.some(([k, v]) => k === 'soundId' && v === 'rise'), '键盘 Enter 应切换音效')
  configSets.length = 0

  // 试听按钮单独试听另一个音效：不切换已选音效、不打断正在播放的实例
  audioInstances.length = 0
  tree = card.render()
  const dropTile2 = findAll(tree, 'dshn-sound-tile').find((t) => t.props['data-sound-id'] === 'drop')
  clickBubble(tree, findAll(dropTile2, 'dshn-sound-name')[0])
  SETTINGS.soundId = 'drop'
  configSets.length = 0
  tree = card.render()
  const bellTile = findAll(tree, 'dshn-sound-tile').find((t) => t.props['data-sound-id'] === 'bell')
  clickBubble(tree, findAll(bellTile, 'dshn-sound-play')[0])
  assert.equal(audioInstances.length, 2, '试听按钮应通过事件冒泡触发一次试听（且不被卡片重复触发）')
  assert.equal(audioInstances[1].src, '/dsh-notify/sound?id=bell', '试听按钮应播放对应音效')
  assert.equal(audioInstances[0].paused, false, '前一个音效实例不应被暂停')
  assert.equal(audioInstances[1].paused, false, '新音效应处于播放状态')
  assert(!configSets.some(([k]) => k === 'soundId'), '试听按钮不应改变已选音效')
  tree = card.render()
  assert.equal(findAll(tree, 'dshn-sound-play-on').length, 1, '正在试听的卡片应显示播放状态')
  audioInstances[1].listeners.ended.forEach((fn) => fn())
  tree = card.render()
  assert.equal(findAll(tree, 'dshn-sound-play-on').length, 0, '试听结束后应清除播放状态')

  // 导入自定义音效
  const fileInput = findAll(tree, 'dshn-sound-file')[0]
  assert(fileInput, '应有文件选择输入框')
  assert(fileInput.props.style && fileInput.props.style.display === 'none', '文件选择框即使 CSS 未生效也必须隐藏')
  const file = { name: '我的铃声.mp3', size: 4096, type: 'audio/mpeg', arrayBuffer: () => Promise.resolve(new ArrayBuffer(4096)) }
  fileInput.props.onChange({ target: { files: [file], value: '' } })
  await new Promise((r) => setTimeout(r, 0))
  await new Promise((r) => setTimeout(r, 0))
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(soundState.imports.length, 1, '应上传一次音频')
  assert.equal(soundState.imports[0].name, '我的铃声.mp3', '上传应带上文件名')
  assert.equal(soundState.imports[0].bytes, 4096, '上传应带原始音频内容')
  assert.equal(soundState.imports[0].contentType, 'application/octet-stream', '上传应以二进制流提交')
  assert(configSets.some(([k, v]) => k === 'soundId' && v === 'custom-1'), '导入成功后应设为当前音效')
  SETTINGS.soundId = 'custom-1'
  tree = card.render()
  text = textOf(tree)
  assert(/我的音效（1）/.test(text), '导入后应显示自定义音效分组')
  assert(/已导入/.test(text), '导入后应有成功提示')
  const customTile = findAll(tree, 'dshn-sound-tile-custom')[0]
  assert(customTile, '应渲染自定义音效卡片')

  // 非法格式：本地拦截，不上传
  const badFile = { name: 'notes.txt', size: 10, arrayBuffer: () => Promise.resolve(new ArrayBuffer(10)) }
  findAll(tree, 'dshn-sound-file')[0].props.onChange({ target: { files: [badFile], value: '' } })
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(soundState.imports.length, 1, '不支持的格式不应上传')
  tree = card.render()
  assert(/不支持的音频格式/.test(textOf(tree)), '不支持的格式应提示错误')

  // 删除自定义音效
  const delBtn = findAll(tree, 'dshn-sound-del')[0]
  const customTileNode = customTile
  configSets.length = 0
  clickBubble(tree, delBtn)
  tree = card.render()
  const yes = findAll(tree, 'dshn-sound-confirm-yes')[0]
  assert(yes, '删除应二次确认')
  clickBubble(tree, yes)
  assert(!configSets.some(([k, v]) => k === 'soundId' && v === (customTileNode.props['data-sound-id'])), '点删除按钮不应先切换到被删音效')
  await new Promise((r) => setTimeout(r, 0))
  assert.deepEqual(soundState.deletes, ['custom-1'], '应请求删除自定义音效')
  assert(configSets.some(([k, v]) => k === 'soundId' && v === 'chime'), '删除当前音效后应回退默认音效')
  SETTINGS.soundId = 'chime'
  tree = card.render()
  assert.equal(findAll(tree, 'dshn-sound-tile-custom').length, 0, '删除后不应再显示自定义音效')
  assert(/已删除/.test(textOf(tree)), '删除后应有提示')

  // 通知使用所选音效：系统通知 payload 带 soundId；前台播放对应音效
  SETTINGS.soundId = 'soft'
  setFocus(false)
  nativeCalls.length = 0
  listState = Object.assign({}, listState, {
    ids: listState.ids.concat('ssnd'),
    byId: Object.assign({}, listState.byId, { ssnd: { id: 'ssnd', displayTitle: 'proj', blank: false, running: true, updatedAt: NOW } }),
  })
  emitList()
  assert.equal(nativeCalls.length, 1, '后台应请求原生通知')
  assert.equal(nativeCalls[0].soundId, 'soft', '原生通知 payload 应携带所选音效 id')
  snapshot().slice().forEach((t) => toastStore.remove(t.id))
  setFocus(true)
  audioInstances.length = 0
  listState = Object.assign({}, listState, {
    ids: listState.ids.concat('ssnd2'),
    byId: Object.assign({}, listState.byId, { ssnd2: { id: 'ssnd2', displayTitle: 'proj', blank: false, running: true, updatedAt: NOW } }),
  })
  emitList()
  assert.equal(audioInstances.length, 1, '前台通知应播放一次提示音')
  assert.equal(audioInstances[0].src, '/dsh-notify/sound?id=soft', '前台通知应播放所选音效')
  assert.equal(audioInstances[0].paused, false, '前台提示音应处于播放状态')
  // 连续两条通知：各自独立实例，不会互相打断
  listState = Object.assign({}, listState, {
    ids: listState.ids.concat('ssnd3'),
    byId: Object.assign({}, listState.byId, { ssnd3: { id: 'ssnd3', displayTitle: 'proj', blank: false, running: true, updatedAt: NOW } }),
  })
  emitList()
  assert.equal(audioInstances.length, 2, '连续通知应各自创建 Audio 实例')
  assert.equal(audioInstances[0].paused, false, '连续通知不应打断上一条音效')
  snapshot().slice().forEach((t) => toastStore.remove(t.id))
  SETTINGS.soundId = 'chime'
}

// 9) 服务迟到：apply 执行时 uiSession / jobs 还没注册，之后才到位。
// 这是 0.7.0 在真实 DSH 上「待审批通知全静默」的根因——cordis 在 inject 依赖
// 就绪的瞬间同步跑 apply，而这两个服务是别的插件提供的，那时还不存在。
// 只要迟到的服务能被重新挂上订阅，这里就应当照常收到通知。
{
  const handlers = {}
  const late = { uiSession: null, jobs: null, configForms: null }
  captured.store = null
  mod.apply({
    effect(fn) { const d = fn(); return () => { if (typeof d === 'function') d() } },
    slots: slotsStub(),
    locale: { register() {}, bind: () => (k) => k },
    get(name) {
      if (name === 'sessions') return sessions
      if (name === 'slots') return slotsStub()
      if (name === 'uiWorkspace') return uiWorkspace
      if (name === 'locale') return { register() {}, bind: () => (k) => k }
      if (name in late) return late[name] || undefined
      return undefined
    },
    on(name, fn) { (handlers[name] = handlers[name] || []).push(fn); return () => {} },
  })
  const lateStore = captured.store
  assert(lateStore, '服务迟到时插件仍应加载')
  const lateSnap = () => lateStore.getSnapshot()

  // 服务此刻到位 → 派发 cordis 的 internal/service，插件应立刻挂上订阅
  late.uiSession = uiSession
  late.jobs = jobs
  ;(handlers['internal/service'] || []).forEach((fn) => { fn('uiSession'); fn('jobs') })

  // 订阅真的挂上了吗？用一个新的待审批来验证（不走 GET，直接改 sessionStatus）
  statusMap = new Map([['s2', {
    running: true, completionUnread: false,
    pendingInteraction: {
      sessionId: 's2', key: 'approval:late', kind: 'approval', toolName: 'pwsh',
      reason: '迟到的服务也应通知', answers: [], answer() { return Promise.resolve() },
    },
  }]])
  emitStatus()
  assert(
    lateSnap().some((t) => t.toastKey === 'pending:approval:late'),
    '迟到的 sessionStatus 服务也应挂上订阅并通知'
  )

  // jobs 迟到同样要生效
  jobsRows = { s1: [{ id: 'job-late', label: 'late-build', status: 'running' }] }
  emitJobs()
  jobsRows = { s1: [{ id: 'job-late', label: 'late-build', status: 'completed' }] }
  emitJobs()
  assert(
    lateSnap().some((t) => /late-build/.test(t.body || '')),
    '迟到的 jobs 服务也应挂上订阅并通知'
  )
}

// 9b) 真缺席：uiSession / jobs / configForms 全都没有，也要能加载且只降级一次
captured.store = null
mod.apply(makeCtx({
  get(name) {
    if (name === 'sessions') return sessions
    if (name === 'slots') return slotsStub()
    return undefined
  },
}))
assert(captured.store, '缺少可选服务时插件仍应加载')
assert(captured.sectionOpts, '设置分区仍应注册')


// 8j) 插件热重载 / 版本升级后，旧的 <style data-dsh-notify-css> 标签必须被覆盖为最新样式
{
  const oldTag = { attrs: { "data-dsh-notify-css": "1" }, textContent: ".dshn-root{top:0}", setAttribute(k, v) { this.attrs[k] = v } }
  const appended = []
  const doc = {
    head: { appendChild(el) { appended.push(el); return el } },
    createElement() { return { attrs: {}, textContent: "", setAttribute(k, v) { this.attrs[k] = v } } },
    querySelector(sel) { return sel === "style[data-dsh-notify-css]" ? oldTag : null },
    addEventListener() {}, removeEventListener() {},
  }
  const win = { __ModuleLoader__: { load(spec) { spec.factory((name) => name === 'react' ? React : ReactDOM) } }, addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout }
  new Function("window", "document", "localStorage", "Audio", "EventSource", "fetch", source)(
    win, doc, { getItem: () => null, setItem() {}, removeItem() {} }, function () {}, function () {}, () => Promise.resolve({ ok: true }))
  assert.equal(appended.length, 0, "已有样式标签时不应重复插入新的 style 标签")
  assert(oldTag.textContent.includes(".dshn-sound-tile"), "热重载后旧 style 标签应被写入新版音效样式")
  assert(oldTag.textContent.includes(".dshn-sound-file{display:none}"), "样式表应隐藏文件选择框")
}

// 10) DSH 0.3.x React 19 真实形态：require('react-dom') 没有 createRoot/render，
// createRoot 只在 require('react-dom/client') 上。0.9.1 因此 mounted=false，
// 应用内通知完全不弹、任务完成不响铃、测试按钮无反应。
{
  let store10 = null
  let mounted10 = 0
  const ReactDOMClient10 = {
    createRoot() {
      mounted10++
      return {
        render(el) { store10 = el.props.store },
        unmount() {},
      }
    },
  }
  const doc10 = {
    hasFocus: () => true, visibilityState: 'visible',
    head: { appendChild() {} }, body: { appendChild() {}, removeChild() {} },
    createElement: () => ({ setAttribute() {}, appendChild() {}, style: {} }),
    querySelector: () => null, addEventListener() {}, removeEventListener() {},
  }
  const win10 = { __ModuleLoader__: { load(spec) { win10.__factory = spec.factory } }, addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout }
  const esList10 = []
  function ES10(url) { this.url = url; esList10.push(this) }
  ES10.prototype.close = function () {}
  const audio10 = []
  function Audio10(src) { this.src = src; this.paused = true; audio10.push(this) }
  Audio10.prototype.play = function () { this.paused = false; return Promise.resolve() }
  Audio10.prototype.pause = function () { this.paused = true }
  Audio10.prototype.addEventListener = function () {}
  const ls10 = new Map()
  new Function('window', 'document', 'localStorage', 'Audio', 'EventSource', 'fetch', source)(
    win10, doc10, { getItem: (k) => (ls10.has(k) ? ls10.get(k) : null), setItem(k, v) { ls10.set(k, String(v)) }, removeItem(k) { ls10.delete(k) } }, Audio10, ES10, () => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) }))
  const mod10 = win10.__factory((name) => {
    if (name === 'react') return React
    if (name === 'react-dom') return ReactDOM19Only
    if (name === 'react-dom/client') return ReactDOMClient10
    throw new Error('unexpected require: ' + name)
  })
  mod10.apply(makeCtx())
  assert(mounted10 > 0, 'React 19（createRoot 在 react-dom/client）下应完成挂载')
  assert(store10, 'React 19 下 toast store 应存在')
  assert(store10.getSnapshot().length === 0, '基线不应补通知')
  esList10[0].onmessage({ data: JSON.stringify({ kind: 'turn-end', sessionId: 's1', title: '会话A', reason: 'completed', time: Date.now() }) })
  assert(store10.getSnapshot().some((t) => /任务完成/.test(t.body || '')), 'React 19 下前台 turn/end 应弹出应用内卡片')
  assert(audio10.some((a) => a.src === '/dsh-notify/sound?id=' + (SETTINGS.soundId || 'chime') && a.paused === false), 'React 19 下前台 turn/end 应播放所选音效')
  // 同一个 turn-end 在多个标签页重复收到（同 sessionId + time + reason）只弹/响一次
  const audioCountAfterFirst = audio10.length
  const fixedT = Date.now() + 100
  esList10[0].onmessage({ data: JSON.stringify({ kind: 'turn-end', sessionId: 's1', title: '会话A', reason: 'completed', time: fixedT }) })
  esList10[0].onmessage({ data: JSON.stringify({ kind: 'turn-end', sessionId: 's1', title: '会话A', reason: 'completed', time: fixedT }) })
  assert.equal(audio10.length, audioCountAfterFirst + 1, '同一轮结束重复广播不应重复响铃')
}

// 11) DSH 0.3.x 顶层服务 'uiSession.sessionStatus'：
// uiSession 实例上没有 .sessionStatus 属性，且 jobs 服务缺席，也不应拖死待审批通知。
{
  const subs11 = new Set()
  const statusMap11 = new Map()
  const statusSource11 = {
    getSnapshot: () => statusMap11,
    subscribe: (fn) => { subs11.add(fn); return () => subs11.delete(fn) },
  }
  const uiSessionNoProp = { adapter: { current: { getSnapshot: () => undefined, subscribe: () => () => {} } } }
  mod.apply({
    effect(fn) { const d = fn(); return () => { if (typeof d === 'function') d() } },
    slots: slotsStub(),
    locale: { register() {}, bind: () => (k) => k },
    get(name) {
      if (name === 'sessions') return sessions
      if (name === 'slots') return slotsStub()
      if (name === 'uiSession') return uiSessionNoProp
      if (name === 'uiSession.sessionStatus') return statusSource11
      // jobs 故意不提供
      if (name === 'jobs') return undefined
      if (name === 'configForms') return configForms
      return undefined
    },
    on() { return () => {} },
  })
  assert.equal(subs11.size, 1, '应直接通过顶层服务名 uiSession.sessionStatus 挂上订阅（无需 jobs 就绪）')
  const s11 = captured.store
  SETTINGS.sound = false
  statusMap11.set('s2', {
    running: true, completionUnread: false,
    pendingInteraction: { sessionId: 's2', key: 'approval:03x', kind: 'approval', toolName: 'pwsh', reason: '0.3.x 顶层服务', answers: [], answer() { return Promise.resolve() } },
  })
  subs11.forEach((fn) => fn())
  assert(s11.getSnapshot().some((t) => t.toastKey === 'pending:approval:03x'), 'jobs 缺席时待审批通知仍应弹出')
  s11.getSnapshot().slice().forEach((t) => s11.remove(t.id))
}

// 12) 提示音独立于应用内/系统卡片开关 + 原生通知下发失败时回退页面放音
{
  const saved = { inApp: SETTINGS.inApp, native: SETTINGS.native, sound: SETTINGS.sound, taskComplete: SETTINGS.taskComplete }
  SETTINGS.inApp = false
  SETTINGS.native = false
  SETTINGS.sound = true
  SETTINGS.taskComplete = true
  setFocus(true)
  audioInstances.length = 0
  nativeCalls.length = 0
  es.onmessage({ data: JSON.stringify({ kind: 'turn-end', sessionId: 's1', title: '纯声音', reason: 'completed', time: Date.now() + 5000 }) })
  assert.equal(nativeCalls.length, 0, '系统通知关闭时不请求原生通知')
  assert.equal(audioInstances.length, 1, '即使关闭应用内卡片与系统通知，只要提示音开着就应响铃')

  // 后台：原生通道返回 { ok:false, unsupported:true } 时回退页面放音
  SETTINGS.inApp = true
  SETTINGS.native = true
  nativeResponseState.body = { ok: false, unsupported: true }
  audioInstances.length = 0
  nativeCalls.length = 0
  setFocus(false)
  es.onmessage({ data: JSON.stringify({ kind: 'turn-end', sessionId: 's1', title: '后台回退', reason: 'completed', time: Date.now() + 6000 }) })
  assert.equal(nativeCalls.length, 1, '后台应请求系统通知')
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(audioInstances.length, 1, '系统通知不可用时（ok:false）应回退页面播放所选音效')

  // 后台：原生通道正常（ok:true）时不重复播放
  nativeResponseState.body = { ok: true }
  audioInstances.length = 0
  setFocus(false)
  es.onmessage({ data: JSON.stringify({ kind: 'turn-end', sessionId: 's1', title: '后台正常', reason: 'completed', time: Date.now() + 7000 }) })
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(audioInstances.length, 0, '系统通知已下发（ok:true）时页面不应重复放音')

  nativeResponseState.body = { ok: true }
  setFocus(true)
  Object.assign(SETTINGS, saved)
  snapshot().slice().forEach((t) => toastStore.remove(t.id))
}

console.log('OK: 客户端接线全部通过（sessionStatus / jobs 订阅有界 / configForms / 子代理过滤 / 前台后台提示音 / 查看跳转 / 优雅降级）')
