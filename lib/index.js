// ============================================================================
// dsh-notify —— DSH 通知插件（服务端半部）
//
// 职责：
//   1. 提供 /dsh-notify/audio.wav  —— 应用内通知提示音（随包自带）
//      以及 /dsh-notify/sounds、/dsh-notify/sound、/dsh-notify/sound/import、
//      /dsh-notify/sound/delete —— 音效列表 / 播放 / 导入 / 删除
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
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import z from '@deepseek-ai/schemastery'
import { createSoundStore, SoundError, MAX_SOUND_BYTES, SUPPORTED_EXTENSIONS, DEFAULT_SOUND_ID } from './sounds.js'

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
  soundId: z.string().default('chime').description('通知音效：内置音效或导入的自定义音效 ID').volatile(),
  native: z.boolean().default(true).description('焦点在应用外时弹出系统原生通知（Windows / macOS）').volatile(),
  newSession: z.boolean().default(true).description('新会话通知').volatile(),
  approval: z.boolean().default(true).description('待审批通知').volatile(),
  question: z.boolean().default(true).description('待回答 / 计划审阅通知').volatile(),
  taskComplete: z.boolean().default(true).description('任务完成通知').volatile(),
  taskInterrupted: z.boolean().default(true).description('任务中断 / 失败通知').volatile(),
  jobs: z.boolean().default(true).description('后台任务通知').volatile(),
  qqEnabled: z.boolean().default(false).description('QQ 机器人通知通道：开启后所有通知都会同时推送到 QQ（默认关闭）').volatile(),
  qqIncludeOutput: z.boolean().default(false).description('QQ 通道附带 AI 最终输出：任务完成时在 QQ 消息末尾附带 AI 的最终输出内容（默认关闭）').volatile(),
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

function pad2(n) {
  return n < 10 ? '0' + n : String(n)
}

/**
 * 通知正文里的短时间戳：YY/MM/DD HH:MM GMT+本地时区（如 26/12/27 17:10 GMT+8）。
 * 与客户端 lib/client.js 的 formatShortTime 保持同一格式，保证各通道内容一致。
 */
function formatShortTime(ts) {
  try {
    const d = new Date(typeof ts === 'number' ? ts : Date.now())
    if (Number.isNaN(d.getTime())) return ''
    const off = -d.getTimezoneOffset()
    const sign = off >= 0 ? '+' : '-'
    const abs = Math.abs(off)
    const hours = Math.floor(abs / 60)
    const mins = abs % 60
    const tz = 'GMT' + sign + hours + (mins ? ':' + pad2(mins) : '')
    return pad2(d.getFullYear() % 100) + '/' + pad2(d.getMonth() + 1) + '/' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ' ' + tz
  } catch (err) {
    return ''
  }
}

/** 会话标题：优先 sessionTitle 服务的折叠投影，其次事件日志里的 session/title，最后回退目录名 */
function sessionTitleOf(ctx, session) {
  try {
    const service = typeof ctx.get === 'function' ? ctx.get('sessionTitle') : undefined
    if (service && typeof service.get === 'function') {
      const snap = service.get(session)
      if (snap && typeof snap.title === 'string' && snap.title.trim()) return snap.title.trim()
    }
  } catch (err) { /* 服务不可用或会话不在线时回退 */ }
  try {
    const events = session && typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i]
      if (ev && ev.type === 'session/title' && ev.data && typeof ev.data.title === 'string' && ev.data.title.trim()) {
        return ev.data.title.trim()
      }
    }
  } catch (err) { /* ignore */ }
  return projectName(session)
}

/** 取会话里最后一条 assistant 消息的文本内容（用于 QQ 可选附带 AI 最终输出） */
function lastAssistantText(session) {
  try {
    const events = session && typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i]
      if (!ev || ev.type !== 'assistant/message') continue
      const message = ev.data && ev.data.message
      const content = message && Array.isArray(message.content) ? message.content : []
      const parts = []
      for (const block of content) {
        if (block && block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
          parts.push(block.text)
        }
      }
      const text = parts.join('\n').trim()
      if (text) return text
    }
  } catch (err) { /* ignore */ }
  return ''
}

function readRawBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let settled = false
    const fail = (err) => {
      if (settled) return
      settled = true
      reject(err)
    }
    req.on('data', (c) => {
      if (settled) return
      size += c.length
      if (size > limit) {
        const err = new Error('body too large')
        err.code = 'BODY_TOO_LARGE'
        err.statusCode = 413
        fail(err)
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      if (settled) return
      settled = true
      resolve(Buffer.concat(chunks))
    })
    req.on('error', (err) => fail(err))
  })
}

function readBody(req) {
  return readRawBody(req, 1024 * 1024).then((buf) => buf.toString('utf8'))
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
  if (value.length <= QQ_CONTENT_LIMIT) return value
  const suffix = '…（内容过长已截断）'
  return value.slice(0, Math.max(0, QQ_CONTENT_LIMIT - suffix.length)) + suffix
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

// ---------------------------------------------------------------------------
// QQ 机器人 OpenID 自动获取（参考 microsoft-rewards-docker-main/src/core/qqBind.js）
// ---------------------------------------------------------------------------
// QQ 没有查询 OpenID 的接口，只能被动接收事件：
//   私聊：用户给机器人发消息 → C2C_MESSAGE_CREATE 的 author.user_openid
//   群聊：群里 @机器人 → GROUP_AT_MESSAGE_CREATE / GROUP_MESSAGE_CREATE 的 group_openid
// 流程：生成 4 位验证码 → 连官方网关 → 用户把验证码发过来 → 从事件里取 OpenID。
const QQ_BIND_TIMEOUT_MS = 60 * 1000
const QQ_GATEWAY_INTENTS = 1 << 25
const qqBindSessions = new Map()

function bindCode() {
  return String(crypto.randomInt(0, 10000)).padStart(4, '0')
}

function closeBindSession(session) {
  if (!session) return
  if (session.heartbeat) { clearInterval(session.heartbeat); session.heartbeat = null }
  if (session.timeout) { clearTimeout(session.timeout); session.timeout = null }
  const socket = session.socket
  session.socket = null
  if (socket) {
    try {
      if (typeof socket.close === 'function') socket.close()
      else if (typeof socket.removeAllListeners === 'function') socket.removeAllListeners()
    } catch (err) { /* ignore */ }
  }
}

// 同时兼容浏览器/undici 的 WebSocket（addEventListener + MessageEvent.data）与 ws 包（on + 原始值）
function onGatewayEvent(socket, event, handler) {
  if (typeof socket.addEventListener === 'function') {
    socket.addEventListener(event, (ev) => {
      handler(ev && typeof ev === 'object' && 'data' in ev ? ev.data : ev)
    })
  } else if (typeof socket.on === 'function') {
    socket.on(event, handler)
  }
}

function sendGateway(socket, payload) {
  try {
    if (typeof socket.send !== 'function') return
    socket.send(JSON.stringify(payload))
  } catch (err) { /* ignore */ }
}

function socketText(data) {
  if (typeof data === 'string') return data
  try {
    if (typeof Buffer !== 'undefined' && data != null) return Buffer.from(data).toString('utf8')
  } catch (err) { /* ignore */ }
  return String(data == null ? '' : data)
}

function failBind(session, message) {
  if (!session || session.status !== 'waiting') return
  session.status = 'failed'
  session.message = message
  closeBindSession(session)
}

function succeedBind(session, openid) {
  if (!session || session.status !== 'waiting' || !openid) return
  session.status = 'success'
  session.openid = String(openid)
  session.message = '已获取 OpenID'
  closeBindSession(session)
}

function pruneBindSessions() {
  const cutoff = Date.now() - 5 * 60 * 1000
  for (const [id, session] of qqBindSessions) {
    if (session.status !== 'waiting' && session.startedAt < cutoff) {
      closeBindSession(session)
      qqBindSessions.delete(id)
    }
  }
}

async function getQQGatewayUrl(token) {
  let lastError = null
  for (const host of QQ_API_HOSTS) {
    try {
      const data = await fetchJson(host + '/gateway', {
        headers: { Authorization: 'QQBot ' + token },
      })
      if (data && data.url) return data.url
      lastError = new Error('QQ 网关地址响应缺少 url')
    } catch (err) {
      lastError = err
    }
  }
  throw new Error('获取 QQ 网关地址失败：' + String((lastError && lastError.message) || lastError || '未知错误'))
}

async function runQQBind(session, appId, clientSecret, kind) {
  session.timeout = setTimeout(() => {
    failBind(session, '绑定超时（' + (QQ_BIND_TIMEOUT_MS / 1000) + ' 秒内没收到验证码），请重试')
  }, QQ_BIND_TIMEOUT_MS)
  if (session.timeout && typeof session.timeout.unref === 'function') session.timeout.unref()

  const token = await getQQBotToken(appId, clientSecret)
  const gateway = await getQQGatewayUrl(token)

  if (typeof WebSocket !== 'function') {
    throw new Error('当前运行环境不支持 WebSocket，无法自动获取 OpenID')
  }
  const socket = new WebSocket(gateway)
  session.socket = socket

  let seq = 0
  onGatewayEvent(socket, 'message', (data) => {
    if (session.status !== 'waiting') return
    const text = socketText(data)
    let payload = null
    try { payload = JSON.parse(text) } catch (err) { return }
    if (!payload || typeof payload !== 'object') return
    if (typeof payload.s === 'number') seq = payload.s
    const op = payload.op
    const t = payload.t

    if (op === 10) {
      // Hello：拿到心跳间隔后先发 Identify，再开始心跳
      const interval = Number(payload.d && payload.d.heartbeat_interval) || 45000
      sendGateway(socket, { op: 2, d: { token: 'QQBot ' + token, intents: QQ_GATEWAY_INTENTS, shard: [0, 1] } })
      session.heartbeat = setInterval(() => {
        sendGateway(socket, { op: 1, d: seq || null })
      }, interval)
      if (session.heartbeat && typeof session.heartbeat.unref === 'function') session.heartbeat.unref()
      return
    }

    if (op === 9) {
      failBind(session, 'QQ 机器人鉴权失败：请检查 AppID / AppSecret，以及在开放平台是否开通了「群聊」或「单聊」事件权限')
      return
    }

    if (op !== 0) return

    if (t === 'READY') {
      session.message = kind === 'user'
        ? '请用 QQ 私聊机器人，发送验证码 ' + session.verifyCode
        : '请在群里 @机器人，发送验证码 ' + session.verifyCode + '（也可以把机器人拉进群）'
      return
    }

    if (kind === 'user') {
      if (t === 'C2C_MESSAGE_CREATE') {
        const openid = payload.d && payload.d.author && payload.d.author.user_openid
        const content = String((payload.d && payload.d.content) || '')
        if (openid && content.includes(session.verifyCode)) succeedBind(session, openid)
      } else if (t === 'FRIEND_ADD') {
        const openid = payload.d && payload.d.openid
        if (openid) succeedBind(session, openid)
      }
      return
    }

    if (t === 'GROUP_AT_MESSAGE_CREATE' || t === 'GROUP_MESSAGE_CREATE') {
      const groupOpenid = payload.d && payload.d.group_openid
      const content = String((payload.d && payload.d.content) || '')
      if (groupOpenid && content.includes(session.verifyCode)) {
        succeedBind(session, groupOpenid)
      } else if (groupOpenid) {
        session.message = '收到群消息但验证码不匹配，请发送当前显示的验证码'
      }
    } else if (t === 'GROUP_ADD_ROBOT') {
      const groupOpenid = payload.d && payload.d.group_openid
      if (groupOpenid) succeedBind(session, groupOpenid)
    }
  })

  onGatewayEvent(socket, 'error', (event) => {
    let detail = '连接错误'
    if (event && event.error && event.error.message) detail = event.error.message
    else if (event && event.message) detail = event.message
    failBind(session, 'QQ 网关连接失败：' + String(detail))
  })
  onGatewayEvent(socket, 'close', () => {
    if (session.status === 'waiting') failBind(session, 'QQ 网关连接已断开，请重试')
  })
}

function startQQBind(cfg, kind) {
  const appId = String(cfg.qqAppId || '').trim()
  const clientSecret = String(cfg.qqAppSecret || '').trim()
  if (!appId || !clientSecret) {
    throw new Error('请先填写并保存 QQ 机器人的 AppID 与 AppSecret')
  }
  const target = kind === 'user' ? 'user' : kind === 'group' ? 'group' : ''
  if (!target) {
    throw new Error('频道无法自动获取 OpenID，请直接填写 channel_id')
  }

  pruneBindSessions()
  for (const session of qqBindSessions.values()) {
    if (session.status === 'waiting') {
      session.status = 'cancelled'
      session.message = '被新的绑定请求取代'
      closeBindSession(session)
    }
  }

  const bindId = crypto.randomUUID()
  const session = {
    bindId,
    kind: target,
    status: 'waiting',
    verifyCode: bindCode(),
    openid: '',
    message: '正在连接 QQ 网关…',
    startedAt: Date.now(),
    socket: null,
    heartbeat: null,
    timeout: null,
  }
  qqBindSessions.set(bindId, session)
  Promise.resolve()
    .then(() => runQQBind(session, appId, clientSecret, target))
    .catch((err) => { failBind(session, String((err && err.message) || err || '绑定失败')) })

  return { bindId, verifyCode: session.verifyCode, kind: target, timeoutSec: QQ_BIND_TIMEOUT_MS / 1000 }
}

function readQQBind(bindId) {
  pruneBindSessions()
  const s = qqBindSessions.get(String(bindId || ''))
  if (!s) return null
  return {
    bindId: s.bindId,
    kind: s.kind,
    status: s.status,
    verifyCode: s.status === 'waiting' ? s.verifyCode : '',
    openid: s.openid || '',
    message: s.message || '',
    elapsedSec: Math.max(0, Math.round((Date.now() - s.startedAt) / 1000)),
  }
}

function cancelQQBind(bindId) {
  const s = qqBindSessions.get(String(bindId || ''))
  if (!s) return false
  if (s.status === 'waiting') {
    s.status = 'cancelled'
    s.message = '已取消'
  }
  closeBindSession(s)
  return true
}

function disposeQQBinds() {
  for (const [id, session] of qqBindSessions) {
    if (session.status === 'waiting') {
      session.status = 'cancelled'
      session.message = '服务已关闭'
    }
    closeBindSession(session)
    qqBindSessions.delete(id)
  }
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

  // 音效仓库：内置音效随包分发，导入的音效存到 $DSH_HOME/dsh-notify/sounds/
  const soundStore = createSoundStore()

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
  // /dsh-notify/audio.wav 保留给旧客户端（以及设置了 soundId 时作为默认音），
  // /dsh-notify/sound?id=<id> 播放任意内置或自定义音效。
  function serveSound(req, res, forcedId) {
    try {
      let id = forcedId
      if (!id) {
        try {
          const url = new URL(req.url || '/', 'http://localhost')
          id = url.searchParams.get('id') || ''
        } catch (err) { id = '' }
      }
      if (!id) id = String(settingsGet('soundId', DEFAULT_SOUND_ID) || DEFAULT_SOUND_ID)
      let snd = soundStore.resolve(id)
      if (!snd) snd = soundStore.defaultSound()
      if (!snd) {
        // 最终兜底：随包自带的旧版默认提示音
        try {
          const legacy = fs.readFileSync(AUDIO_FILE)
          res.writeHead(200, {
            'Content-Type': 'audio/wav',
            'Cache-Control': 'no-store',
            'Content-Length': String(legacy.length),
          })
          res.end(legacy)
          return
        } catch (err) { /* ignore */ }
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('sound not found')
        return
      }
      const bytes = fs.readFileSync(snd.filePath)
      res.writeHead(200, {
        'Content-Type': snd.mime,
        'Cache-Control': 'no-store',
        'Content-Length': String(bytes.length),
      })
      res.end(bytes)
    } catch (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('audio unavailable: ' + String((err && err.message) || err))
    }
  }

  disposers.push(ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-notify/audio.wav',
    handler: (req, res) => serveSound(req, res, ''),
  }))

  disposers.push(ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-notify/sound',
    handler: (req, res) => serveSound(req, res, ''),
  }))

  // 音效列表（内置 + 自定义 + 支持格式 + 是否具备 ffmpeg 转换能力）
  disposers.push(ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-notify/sounds',
    handler: (req, res) => {
      res.writeHead(200, JSON_HEADERS)
      res.end(JSON.stringify({
        ok: true,
        sounds: soundStore.list(),
        formats: SUPPORTED_EXTENSIONS,
        maxBytes: MAX_SOUND_BYTES,
        ffmpeg: soundStore.hasFfmpeg(),
        defaultSoundId: DEFAULT_SOUND_ID,
        selected: settingsGet('soundId', DEFAULT_SOUND_ID),
      }))
    },
  }))

  // 导入自定义音效：请求体是音频原始字节（≤ 15 MB），文件名放在 x-sound-name 头里
  disposers.push(ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-notify/sound/import',
    handler: async (req, res) => {
      if (req.method !== 'POST') {
        res.writeHead(405, JSON_HEADERS)
        res.end(JSON.stringify({ ok: false, error: '仅支持 POST' }))
        return
      }
      let raw
      try {
        raw = await readRawBody(req, MAX_SOUND_BYTES + 64 * 1024)
      } catch (err) {
        const tooLarge = !!(err && err.code === 'BODY_TOO_LARGE')
        res.writeHead(tooLarge ? 413 : 400, JSON_HEADERS)
        res.end(JSON.stringify({ ok: false, error: tooLarge ? '音频文件不能超过 15 MB' : '读取上传数据失败' }))
        return
      }
      let fileName = ''
      try { fileName = decodeURIComponent(String(req.headers['x-sound-name'] || '')) } catch (err) { fileName = '' }
      try {
        const sound = soundStore.importSound(raw, fileName)
        res.writeHead(200, JSON_HEADERS)
        res.end(JSON.stringify({ ok: true, sound, sounds: soundStore.list() }))
      } catch (err) {
        res.writeHead(err instanceof SoundError ? 400 : 500, JSON_HEADERS)
        res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 300) }))
      }
    },
  }))

  // 删除自定义音效（内置音效不可删除）
  disposers.push(ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-notify/sound/delete',
    handler: async (req, res) => {
      if (req.method !== 'POST') {
        res.writeHead(405, JSON_HEADERS)
        res.end(JSON.stringify({ ok: false, error: '仅支持 POST' }))
        return
      }
      try {
        const body = await readBody(req)
        const payload = JSON.parse(body || '{}')
        const id = String(payload.id || '')
        if (!id) {
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: '缺少音效 ID' }))
          return
        }
        const builtin = soundStore.list().builtin.some((b) => b.id === id)
        if (builtin) {
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: '内置音效不能删除' }))
          return
        }
        const removed = soundStore.remove(id)
        if (!removed) {
          res.writeHead(404, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: '音效不存在或已删除' }))
          return
        }
        res.writeHead(200, JSON_HEADERS)
        res.end(JSON.stringify({ ok: true, removed: true, sounds: soundStore.list() }))
      } catch (err) {
        res.writeHead(400, JSON_HEADERS)
        res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 200) }))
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
  function showWindowsToast(title, text, tag, sound, soundFile) {
    const tmpFile = path.join(os.tmpdir(), 'dsh-notify-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.json')
    const cleanup = () => { try { fs.unlinkSync(tmpFile) } catch (err) { /* ignore */ } }
    try {
      fs.writeFileSync(tmpFile, JSON.stringify({ title, body: text, tag, sound, soundFile: soundFile || '' }), 'utf8')
      const ps = spawn('powershell.exe', [
        '-NoProfile',
        '-ExecutionPolicy', 'Bypass',
        '-WindowStyle', 'Hidden',
        '-File', TOAST_SCRIPT,
        '-Show', tmpFile,
        ], { windowsHide: true, stdio: 'ignore' })
      ps.on('error', cleanup)
      ps.on('exit', cleanup)
      return true
    } catch (err) {
      cleanup()
      return false
    }
  }

  // ---- macOS 原生通知（osascript，零第三方依赖） ----
  // 「提示音」开关也作用到系统通知：osascript 不写 sound name 时通知中心是静音的。
  function showMacToast(title, text, sound, soundFile) {
    if (sound && soundFile) {
      // 自定义音效走 afplay；通知本身静音，避免响两次
      try {
        const ap = spawn('afplay', [soundFile], { stdio: 'ignore' })
        ap.on('error', () => { /* afplay 不可用 */ })
      } catch (err) { /* ignore */ }
      sound = false
    }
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
        // 选中的音效：payload 优先（测试/最新选择），否则读已保存设置；
        // 找不到时回退到默认内置音效。
        const wantedId = typeof payload.soundId === 'string' && payload.soundId
          ? payload.soundId
          : String(settingsGet('soundId', DEFAULT_SOUND_ID) || DEFAULT_SOUND_ID)
        let soundFile = ''
        if (sound) {
          const chosen = soundStore.resolve(wantedId) || soundStore.defaultSound()
          if (chosen) soundFile = chosen.filePath
        }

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
        let delivered = false
        if (platform === 'win32') {
          delivered = showWindowsToast(title, text, tag, sound, soundFile)
        } else if (platform === 'darwin') {
          showMacToast(title, text, sound, soundFile)
          delivered = true
        }
        if (!delivered) {
          // 平台不支持系统通知或 PowerShell 启动失败：返回 ok:false，
          // 客户端会回退到页面内播放提示音，避免「开了提示音却没声音」。
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, unsupported: true, platform }))
          return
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

  // ---- QQ OpenID 自动获取（验证码经网关事件回传） ----
  // 单一入口，用 action 区分：start（生成验证码并连网关）/ status（轮询进度）/ cancel（取消）
  disposers.push(ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-notify/qq/bind',
    handler: async (req, res) => {
      try {
        const body = await readBody(req)
        const payload = JSON.parse(body || '{}')
        const action = String(payload.action || 'status')
        const cfg = resolveConfig()
        if (action === 'start') {
          let started = null
          try {
            started = startQQBind(cfg, payload.kind)
          } catch (err) {
            res.writeHead(400, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 200) }))
            return
          }
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify(Object.assign({ ok: true }, started)))
          return
        }
        if (action === 'cancel') {
          const cancelled = cancelQQBind(payload.bindId)
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify({ ok: true, cancelled }))
          return
        }
        const state = readQQBind(payload.bindId)
        if (!state) {
          res.writeHead(404, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: '绑定会话不存在或已过期' }))
          return
        }
        res.writeHead(200, JSON_HEADERS)
        res.end(JSON.stringify({ ok: true, state }))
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
        const title = sessionTitleOf(ctx, session)
        const time = typeof event.time === 'number' ? event.time : Date.now()
        const timeText = formatShortTime(time)
        const label = TURN_END_LABELS[kind] || '任务结束'
        // 正文统一为「事件 + 本地时间」，各通道共用同一份内容
        const body = timeText ? label + ' · ' + timeText : label
        broadcast({
          kind: 'turn-end',
          sessionId: session && session.id,
          title,
          reason: kind,
          time,
          body,
        })
        // QQ 通道：turn/end 由服务端直接推送 —— 即使网页端已关闭 / SSE 断开，
        // 任务完成也能通过 QQ 提醒到人。客户端对 turn-end 不再重复请求 /dsh-notify/qq。
        const scene = kind === 'completed' ? 'taskComplete' : 'taskInterrupted'
        if (cfg.qqEnabled === true && cfg[scene] !== false) {
          let qqBody = body
          // 可选：附带 AI 最终输出（默认关闭，仅任务完成时附加）
          if (cfg.qqIncludeOutput === true && kind === 'completed') {
            const output = lastAssistantText(session)
            if (output) qqBody += '\n\n' + output
          }
          void sendQQBot(cfg, 'DSH-' + title, qqBody).catch((err) => {
            try { console.warn('[dsh-notify] QQ 通知发送失败：' + String((err && err.message) || err)) } catch (e) { /* ignore */ }
          })
        }
      }
    } catch (err) { /* 通知失败不影响主流程 */ }
  }))

  ctx.effect(() => () => {
    disposeQQBinds()
    for (const d of disposers) {
      try { d() } catch (err) { /* ignore */ }
    }
    for (const res of sseClients) {
      try { res.end() } catch (err) { /* ignore */ }
    }
  }, 'dsh-notify: server')
}

export { apply, Config, inject, name }
