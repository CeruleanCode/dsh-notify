// ============================================================================
// dsh-notify —— DSH 通知插件（服务端半部）
//
// 职责：
//   1. 提供 /dsh-notify/audio.wav  —— 应用内通知提示音（随包自带）
//   2. 提供 /dsh-notify/events      —— SSE 下行：服务端检测到的事件推给网页
//   3. 提供 POST /dsh-notify/native —— 客户端失焦时调用，触发系统原生通知：
//        * Windows 10+  → scripts/dsh-toast.ps1（内置 WinRT Toast API）
//        * macOS         → osascript「display notification」（系统原生通知中心）
//   4. 提供 POST /dsh-notify/qq     —— QQ 机器人通知通道（可选，默认关闭）：
//        客户端把每条通知 POST 过来，由服务端用配置里的 AppID/AppSecret 换取 token 后发送
//   5. 监听 session/event：turn/end（任务完成/中断/失败）。开启 QQ 通道时，
//        turn/end 由服务端直接推送 QQ（不依赖网页是否还连着 SSE）
//
// 待审批 / 待回答 / 计划审阅不走这里：客户端本地就有权威事实源
// （ctx.uiSession.sessionStatus），服务端再广播一份只会造成重复通知。
//
// 原生通知只做「通知」，不再做点击回调 / 一键审批 / 带回前台：
// 已移除 wscript.exe + dsh-activate.vbs + dsh-notify:// 自定义协议激活链路，
// 避免被 360 等安全软件误报为木马。
// ============================================================================
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import z from '@deepseek-ai/schemastery'

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TOAST_SCRIPT = path.join(PACKAGE_ROOT, 'scripts', 'dsh-toast.ps1')
const AUDIO_FILE = path.join(PACKAGE_ROOT, 'assets', 'notify.wav')

const name = 'dsh-notify'
const inject = ['webServer', 'settings']

// DSH 0.1.7 起，插件的设置不再用 ctx.settings.register(ns, schema) 单独注册命名空间，
// 而是以模块导出的 Config schema 声明，并成为 Loader 里本插件条目的配置。
// 客户端通过 ctx.configForms.describe() 解析 Host 实际服务的命名空间
// （DSH 0.3.x 桌面端为 `include:dsh-notify`）后再绑定表单读写。
//
// 所有字段都是 `.volatile()`：`@deepseek-ai/dsh-settings` 只把 volatile 字段投影成
// 可编辑的表单（没有 volatile 字段时写入会直接报 "has no volatile fields"），
// 而且面板修改后无需重挂插件即可生效。AppSecret 用 `.role('secret')` 标记：
// 跨 wire 时会被剥离，客户端永远拿不到明文，只有服务端发送时读取。
const Config = z.object({
  enabled: z.boolean().default(true).description('总开关：关闭后不再发出任何通知').volatile(),
  inApp: z.boolean().default(true).description('在 DSH 界面右上角显示应用内通知').volatile(),
  sound: z.boolean().default(true).description('提示音：前台在页面内发声，后台由系统通知发声').volatile(),
  native: z.boolean().default(true).description('焦点在应用外时弹出系统原生通知（Windows / macOS）').volatile(),
  newSession: z.boolean().default(true).description('新会话通知').volatile(),
  approval: z.boolean().default(true).description('待审批通知').volatile(),
  question: z.boolean().default(true).description('待回答 / 计划审阅通知').volatile(),
  taskComplete: z.boolean().default(true).description('任务完成通知').volatile(),
  taskInterrupted: z.boolean().default(true).description('任务中断 / 失败通知').volatile(),
  jobs: z.boolean().default(true).description('后台任务通知').volatile(),
  qqEnabled: z.boolean().default(false).description('QQ 机器人通知通道：开启后所有通知都会同时推送到 QQ（默认关闭）').volatile(),
  qqAppId: z.string().default('').description('QQ 开放平台机器人的 AppID').volatile(),
  qqAppSecret: z.string().role('secret').default('').description('QQ 开放平台机器人的 AppSecret（只保存在本机，不会回显到页面）').volatile(),
  qqOpenIdType: z.union([z.const('group'), z.const('user'), z.const('channel')]).default('group').description('OpenID 类型：group 群聊 / user 私聊 / channel 频道').volatile(),
  qqOpenId: z.string().default('').description('接收通知的群 / 用户 / 频道的 OpenID').volatile(),
})

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
}

// 与 @deepseek-ai/cosmokit 的 isVolatile 等价：volatile 容器是带 write 符号属性的冻结对象
const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write')
function isVolatile(value) {
  return typeof value === 'object' && value !== null && VOLATILE_WRITE in value
}

/** 递归解包 volatile 容器成普通值（面板写入会原地更新容器，所以每次都现读） */
function plain(value) {
  if (isVolatile(value)) return plain(value.get())
  if (Array.isArray(value)) return value.map(plain)
  if (value === null || typeof value !== 'object') return value
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return value
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, plain(child)]))
}

function projectName(session) {
  try {
    const cwd = session && session.header && session.header.cwd
    if (!cwd || typeof cwd !== 'string') return 'DeepSeek Harness'
    const base = cwd.split(/[\\/]/).filter(Boolean).pop()
    return base || 'DeepSeek Harness'
  } catch (err) {
    return 'DeepSeek Harness'
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > 1024 * 1024) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

// macOS AppleScript 字符串转义：转义反斜杠与双引号，折叠换行/制表符，剔除其他控制字符
function appleEscape(value) {
  return String(value == null ? '' : value)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, '')
}

// ---------------------------------------------------------------------------
// QQ 机器人（参考 microsoft-rewards-docker-main/src/core/notifier.js）
// ---------------------------------------------------------------------------
/** QQ 消息正文长度上限，超长会被平台直接拒绝，先截断并保留可读的结尾 */
const QQ_CONTENT_LIMIT = 1200
/** QQ OpenAPI 两套入口：统一地址 api.bot.qq.com，以及历史地址 api.sgroup.qq.com */
const QQ_API_HOSTS = ['https://api.sgroup.qq.com', 'https://api.bot.qq.com']
const QQ_TOKEN_URL = 'https://bots.qq.com/app/getAppAccessToken'
const QQ_TIMEOUT_MS = 15000
/** access_token 缓存：按 AppID 缓存到过期前 60 秒（同 AppID 频繁换取会被限频） */
const qqTokenCache = new Map()

function truncateForQQ(text) {
  const value = String(text || '')
  return value.length > QQ_CONTENT_LIMIT ? value.slice(0, QQ_CONTENT_LIMIT) + '…（内容过长已截断）' : value
}

async function fetchJson(url, options) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), QQ_TIMEOUT_MS)
  try {
    const res = await fetch(url, Object.assign({}, options, { signal: controller.signal }))
    const text = await res.text()
    let data = null
    try { data = text ? JSON.parse(text) : {} } catch (err) { data = { raw: text } }
    if (!res.ok) {
      const detail = data && (data.message || data.msg || data.raw) || text || ''
      const code = data && (data.err_code || data.code)
      const error = new Error('HTTP ' + res.status + (code ? ' (code ' + code + ')' : '') + (detail ? ': ' + detail : ''))
      error.status = res.status
      throw error
    }
    return data || {}
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error('请求 QQ 接口超时（' + QQ_TIMEOUT_MS + 'ms）')
    throw err
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 换取 QQ 机器人 access_token。
 * 官方接口：POST https://bots.qq.com/app/getAppAccessToken { appId, clientSecret }
 * 返回 { access_token, expires_in }，有效期通常 7200 秒。
 */
async function getQQBotToken(appId, clientSecret, forceRefresh = false) {
  const key = String(appId)
  const cached = qqTokenCache.get(key)
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) return cached.token

  let data = null
  try {
    data = await fetchJson(QQ_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: key, clientSecret: String(clientSecret) }),
    })
  } catch (err) {
    throw new Error('获取 QQ 机器人 access_token 失败：' + String((err && err.message) || err) + '（请检查 AppID / AppSecret 是否正确）')
  }

  if (!data.access_token) {
    const reason = data.message || data.msg || data.code || '未返回 access_token'
    throw new Error('获取 QQ 机器人 access_token 失败：' + reason + '（请检查 AppID / AppSecret 是否正确）')
  }

  const expiresIn = Number(data.expires_in) || 7200
  qqTokenCache.set(key, {
    token: data.access_token,
    // 提前 60 秒过期，避免踩在边界上被平台判 401
    expiresAt: Date.now() + Math.max(60, expiresIn - 60) * 1000,
  })
  return data.access_token
}

/**
 * 发送 QQ 机器人消息（msg_type 0 = 纯文本）。
 * 群聊 / 私聊接口要求 msg_type；频道接口没有这个字段，按类型区分。
 * token 失效（401 / token 相关报错）时换一次新 token 再试；额度、权限类错误不重试。
 */
async function sendQQBot(cfg, title, text) {
  const appId = String(cfg.qqAppId || '').trim()
  const clientSecret = String(cfg.qqAppSecret || '').trim()
  const openidType = ['group', 'user', 'channel'].includes(cfg.qqOpenIdType) ? cfg.qqOpenIdType : 'group'
  const openid = String(cfg.qqOpenId || '').trim()
  if (!appId || !clientSecret || !openid) {
    throw new Error('QQ 机器人配置不完整：需要 AppID、AppSecret 与 OpenID')
  }

  const pathPrefix = openidType === 'group' ? 'groups' : (openidType === 'user' ? 'users' : 'channels')
  const pathSuffix = openidType === 'channel' ? '' : '/messages'
  const content = truncateForQQ('【' + title + '】\n' + text)
  const body = openidType === 'channel' ? { content } : { content, msg_type: 0 }

  let lastError = null
  for (const attempt of [0, 1]) {
    const token = await getQQBotToken(appId, clientSecret, attempt > 0)
    try {
      let data = null
      let lastHostError = null
      for (const host of QQ_API_HOSTS) {
        try {
          data = await fetchJson(host + '/v2/' + pathPrefix + '/' + encodeURIComponent(openid) + pathSuffix, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Authorization': 'QQBot ' + token,
            },
            body: JSON.stringify(body),
          })
          lastHostError = null
          break
        } catch (err) {
          lastHostError = err
        }
      }
      if (data === null) throw lastHostError || new Error('QQ 接口不可达')
      if (data.err_code && data.err_code !== 0) {
        throw new Error('QQ 机器人返回错误 ' + data.err_code + ': ' + (data.message || ''))
      }
      return true
    } catch (err) {
      lastError = err
      const retriable = /401|token|access_token/i.test(String((err && err.message) || err))
      if (attempt === 0 && retriable) {
        qqTokenCache.delete(appId)
        continue
      }
      break
    }
  }
  throw lastError || new Error('QQ 机器人推送失败')
}

// turn/end 的 reason → 通知文案（服务端直推 QQ 时复用；客户端使用同一套文案）
const TURN_END_LABELS = {
  completed: '任务完成',
  aborted: '任务被中断',
  error: '任务失败',
  blocked: '任务受阻',
  interrupted: '任务被中断',
  'max-tokens': '回答达到输出上限',
}

function apply(ctx, config) {
  // 本插件在 Web UI 里有自己的设置页，关掉 DSH 的自动生成页，避免出现两个「通知」页。
  try {
    ctx.settings.configure({ auto: false })
  } catch (err) { /* 设置服务不可用或该 API 不存在时忽略 */ }

  // 解析后的配置（0.1.7 由 Loader 按 Config schema 校验后传入）。字段是 volatile 容器，
  // 每次读取现解包：设置面板保存后无需重启 / 重挂插件即可生效。
  const live = config && typeof config === 'object' ? config : {}
  const resolveConfig = () => plain(live)
  const settingsGet = (field, fallback) => {
    const value = resolveConfig()[field]
    return value !== undefined ? value : fallback
  }

  const sseClients = new Set()
  const recentNative = new Map() // tag -> timestamp（防多标签页/高频重复）
  const recentQQ = new Map()      // tag -> timestamp（同上，QQ 通道）
  const disposers = []

  function broadcast(msg) {
    const data = 'data: ' + JSON.stringify(msg) + '\n\n'
    for (const res of sseClients) {
      try { res.write(data) } catch (err) { /* ignore */ }
    }
  }

  // ---- 音频 ----
  disposers.push(ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-notify/audio.wav',
    handler: (req, res) => {
      try {
        const bytes = fs.readFileSync(AUDIO_FILE)
        res.writeHead(200, {
          'Content-Type': 'audio/wav',
          'Cache-Control': 'no-store',
          'Content-Length': String(bytes.length),
        })
        res.end(bytes)
      } catch (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('audio unavailable: ' + String((err && err.message) || err))
      }
    },
  }))

  // ---- SSE 下行 ----
  disposers.push(ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-notify/events',
    handler: (req, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      })
      res.write('retry: 3000\n\n')
      sseClients.add(res)
      const heartbeat = setInterval(() => {
        try { res.write(': ping\n\n') } catch (err) { /* closed */ }
      }, 25000)
      const onClose = () => {
        clearInterval(heartbeat)
        sseClients.delete(res)
      }
      req.on('close', onClose)
      res.on('error', onClose)
    },
  }))

  // ---- Windows 原生 Toast（纯通知，无按钮/无激活） ----
  function showWindowsToast(title, text, tag, sound) {
    const tmpFile = path.join(os.tmpdir(), 'dsh-notify-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.json')
    const cleanup = () => { try { fs.unlinkSync(tmpFile) } catch (err) { /* ignore */ } }
    try {
      fs.writeFileSync(tmpFile, JSON.stringify({ title, body: text, tag, sound }), 'utf8')
      const ps = spawn('powershell.exe', [
        '-NoProfile',
        '-ExecutionPolicy', 'Bypass',
        '-WindowStyle', 'Hidden',
        '-File', TOAST_SCRIPT,
        '-Show', tmpFile,
      ], { windowsHide: true, stdio: 'ignore' })
      ps.on('error', cleanup)
      ps.on('exit', cleanup)
    } catch (err) {
      cleanup()
    }
  }

  // ---- macOS 原生通知（osascript，零第三方依赖） ----
  // 「提示音」开关也作用到系统通知：osascript 不写 sound name 时通知中心是静音的。
  function showMacToast(title, text, sound) {
    const tail = sound ? ' sound name "default"' : ''
    const script = 'display notification "' + appleEscape(text) + '" with title "' + appleEscape(title) + '"' + tail
    const ps = spawn('osascript', ['-e', script], { stdio: 'ignore' })
    ps.on('error', () => { /* osascript 不可用（如非 macOS） */ })
  }

  // ---- 客户端请求系统原生通知 ----
  disposers.push(ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-notify/native',
    handler: async (req, res) => {
      try {
        const body = await readBody(req)
        const payload = JSON.parse(body || '{}')
        const title = String(payload.title || 'DSH-DeepSeek Harness').slice(0, 64)
        const text = String(payload.body || '').slice(0, 200)
        const tag = String(payload.tag || 'dsh-notify').slice(0, 64)
        // 提示音：客户端在后台不再自己发声，改由系统通知发声，避免同一条通知响两次。
        // 未传时默认开启，兼容旧客户端。
        const sound = payload.sound !== false

        // 设置开关：总开关或系统通知被关闭时不再弹原生通知
        if (settingsGet('enabled', true) === false || settingsGet('native', true) === false) {
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, disabled: true }))
          return
        }

        // 简单去重：同一 tag 短时间内只弹一次
        const now = Date.now()
        const last = recentNative.get(tag)
        if (last && now - last < 800) {
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify({ ok: true, deduped: true }))
          return
        }
        recentNative.set(tag, now)
        if (recentNative.size > 256) {
          const oldest = [...recentNative.entries()].sort((a, b) => a[1] - b[1])[0]
          if (oldest) recentNative.delete(oldest[0])
        }

        const platform = process.platform
        if (platform === 'win32') {
          showWindowsToast(title, text, tag, sound)
        } else if (platform === 'darwin') {
          showMacToast(title, text, sound)
        }

        res.writeHead(200, JSON_HEADERS)
        res.end(JSON.stringify({ ok: true, platform }))
      } catch (err) {
        res.writeHead(400, JSON_HEADERS)
        res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 200) }))
      }
    },
  }))

  // ---- 客户端请求 QQ 机器人推送 ----
  disposers.push(ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-notify/qq',
    handler: async (req, res) => {
      try {
        const body = await readBody(req)
        const payload = JSON.parse(body || '{}')
        const cfg = resolveConfig()
        if (cfg.enabled === false || cfg.qqEnabled !== true) {
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, disabled: true }))
          return
        }
        const title = String(payload.title || 'DSH-DeepSeek Harness').slice(0, 64)
        const text = String(payload.body || '').slice(0, 1000)
        const tag = String(payload.tag || 'dsh-notify').slice(0, 64)

        // 同一 tag 短时间内只发一次（多标签页 / 重复事件）
        const now = Date.now()
        const last = recentQQ.get(tag)
        if (last && now - last < 800) {
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify({ ok: true, deduped: true }))
          return
        }
        recentQQ.set(tag, now)
        if (recentQQ.size > 256) {
          const oldest = [...recentQQ.entries()].sort((a, b) => a[1] - b[1])[0]
          if (oldest) recentQQ.delete(oldest[0])
        }

        try {
          await sendQQBot(cfg, title, text)
        } catch (err) {
          const message = String((err && err.message) || err).slice(0, 300)
          try { console.warn('[dsh-notify] QQ 通知发送失败：' + message) } catch (e) { /* ignore */ }
          res.writeHead(/配置不完整/.test(message) ? 400 : 502, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: message }))
          return
        }

        res.writeHead(200, JSON_HEADERS)
        res.end(JSON.stringify({ ok: true }))
      } catch (err) {
        res.writeHead(400, JSON_HEADERS)
        res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 200) }))
      }
    },
  }))

  // ---- 会话事件检测：任务完成/中断/失败 ----
  disposers.push(ctx.on('session/event', (session, event) => {
    try {
      const cfg = resolveConfig()
      if (cfg.enabled === false) return
      const type = event && event.type
      if (type === 'turn/end') {
        // 子代理各自拥有独立会话（header.origin === 'subagent'）。它们的每一轮都会
        // turn/end，一次 fan-out 工作流能刷出几十条通知，直接在这里拦掉。
        if (session && session.header && session.header.origin === 'subagent') return
        const reason = event.data && event.data.reason
        const kind = reason && reason.kind ? reason.kind : 'completed'
        const title = projectName(session)
        broadcast({
          kind: 'turn-end',
          sessionId: session && session.id,
          title,
          reason: kind,
        })
        // QQ 通道：turn/end 由服务端直接推送 —— 即使网页端已关闭 / SSE 断开，
        // 任务完成也能通过 QQ 提醒到人。客户端对 turn-end 不再重复请求 /dsh-notify/qq。
        const scene = kind === 'completed' ? 'taskComplete' : 'taskInterrupted'
        if (cfg.qqEnabled === true && cfg[scene] !== false) {
          const body = TURN_END_LABELS[kind] || '任务结束'
          void sendQQBot(cfg, 'DSH-' + title, body).catch((err) => {
            try { console.warn('[dsh-notify] QQ 通知发送失败：' + String((err && err.message) || err)) } catch (e) { /* ignore */ }
          })
        }
      }
    } catch (err) { /* 通知失败不影响主流程 */ }
  }))

  ctx.effect(() => () => {
    for (const d of disposers) {
      try { d() } catch (err) { /* ignore */ }
    }
    for (const res of sseClients) {
      try { res.end() } catch (err) { /* ignore */ }
    }
  }, 'dsh-notify: server')
}

export { apply, Config, inject, name }
