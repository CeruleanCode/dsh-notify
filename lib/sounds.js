// ============================================================================
// dsh-notify —— 通知音效仓库
//
// 负责：
//   * 内置音效（assets/sounds/*.wav，随包分发）
//   * 用户导入的自定义音效（存放在 $DSH_HOME/dsh-notify/sounds/，带 index.json 索引）
//   * 统一校验 / 转换（ffmpeg 优先，AIFF 内置纯 JS 转换兜底），保证浏览器与
//     Windows 原生通知都能播放
//
// 本模块不依赖 DSH 运行时，可单独用 tools/smoke-sounds.mjs 测试。
// ============================================================================
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** 单个音效文件大小上限：15 MB */
export const MAX_SOUND_BYTES = 15 * 1024 * 1024
/** 自定义音效数量上限 */
export const MAX_CUSTOM_SOUNDS = 50

/** 支持导入的扩展名（按用户要求覆盖主流格式） */
export const SUPPORTED_EXTENSIONS = [
  'mp3', 'ogg', 'oga', 'opus', 'wav', 'aac', 'm4a', 'flac', 'wma', 'aiff', 'aif', 'aifc',
]

const MIME_BY_EXT = {
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  wav: 'audio/wav',
  aac: 'audio/aac',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  wma: 'audio/x-ms-wma',
  aiff: 'audio/aiff',
  aif: 'audio/aiff',
  aifc: 'audio/aiff',
}

/** 浏览器原生可播放、但后台系统通道仍可能需要的格式（有 ffmpeg 时也统一转 WAV） */
const BROWSER_PLAYABLE = new Set(['mp3', 'ogg', 'oga', 'opus', 'wav', 'aac', 'm4a', 'flac'])

/** 内置音效元数据：id 全局唯一，file 相对于 assets/sounds/ */
export const BUILTIN_SOUNDS = [
  { id: 'chime', name: '清脆叮咚', desc: '经典双音铃铛，余韵自然', file: 'chime.wav' },
  { id: 'bell', name: '明亮铃音', desc: '清亮的小铃铛，短促醒目', file: 'bell.wav' },
  { id: 'glass', name: '玻璃风铃', desc: '三声错落的高频轻响', file: 'glass.wav' },
  { id: 'marimba', name: '木琴轻敲', desc: '温暖的木质音色', file: 'marimba.wav' },
  { id: 'bubble', name: '气泡轻弹', desc: '俏皮的上升泡泡音', file: 'bubble.wav' },
  { id: 'drop', name: '清泉水滴', desc: '两滴清脆的水滴声', file: 'drop.wav' },
  { id: 'rise', name: '上行三音', desc: '三连音上行提醒', file: 'rise.wav' },
  { id: 'soft', name: '柔和提示', desc: '轻柔和弦，安静不打扰', file: 'soft.wav' },
]

export const DEFAULT_SOUND_ID = 'chime'

const BUILTIN_BY_ID = new Map(BUILTIN_SOUNDS.map((s) => [s.id, s]))

/** 用户可读的错误（会被服务端原样返回给前端，中文） */
export class SoundError extends Error {
  constructor(message) {
    super(message)
    this.name = 'SoundError'
  }
}

export function defaultSoundDataDir() {
  const home = process.env.DSH_HOME && process.env.DSH_HOME.trim()
    ? process.env.DSH_HOME.trim()
    : path.join(os.homedir(), '.dsh')
  return path.join(home, 'dsh-notify', 'sounds')
}

function publicBuiltin(item) {
  return {
    id: item.id,
    name: item.name,
    desc: item.desc,
    custom: false,
    url: '/dsh-notify/sound?id=' + encodeURIComponent(item.id),
  }
}

function publicCustom(entry) {
  const fmt = String(entry.sourceExt || entry.ext || '').toUpperCase()
  return {
    id: entry.id,
    name: entry.name,
    desc: fmt ? '自定义音效 · ' + fmt : '自定义音效',
    custom: true,
    url: '/dsh-notify/sound?id=' + encodeURIComponent(entry.id),
    size: entry.size,
    createdAt: entry.createdAt,
  }
}

function basenameOf(input) {
  const raw = String(input == null ? '' : input).replace(/\\/g, '/')
  const parts = raw.split('/').filter(Boolean)
  return parts.length ? parts[parts.length - 1] : ''
}

function splitName(input) {
  const base = basenameOf(input).replace(/[\u0000-\u001f\u007f]/g, '').trim()
  const dot = base.lastIndexOf('.')
  if (dot <= 0) return { stem: base, ext: '' }
  return { stem: base.slice(0, dot), ext: base.slice(dot + 1).toLowerCase() }
}

function sniffExt(buffer) {
  if (!buffer || buffer.length < 4) return ''
  const head = buffer.subarray(0, 16)
  const ascii = head.toString('latin1')
  if (head.length >= 12 && ascii.slice(0, 4) === 'RIFF' && ascii.slice(8, 12) === 'WAVE') return 'wav'
  if (ascii.slice(0, 4) === 'OggS') return 'ogg'
  if (ascii.slice(0, 4) === 'fLaC') return 'flac'
  if (ascii.slice(0, 3) === 'ID3') return 'mp3'
  if (head.length >= 12 && ascii.slice(0, 4) === 'FORM' && (ascii.slice(8, 12) === 'AIFF' || ascii.slice(8, 12) === 'AIFC')) return 'aiff'
  if (head.length >= 8 && ascii.slice(4, 8) === 'ftyp') return 'm4a'
  if (head[0] === 0xff && (head[1] & 0xe0) === 0xe0) {
    // MPEG 帧同步：0xFF 0xFB/FA/F3/F2 常见于 MP3，0xFF 0xF1/F9 常见于 AAC (ADTS)
    const b1 = head[1]
    if (b1 === 0xf1 || b1 === 0xf9) return 'aac'
    return 'mp3'
  }
  if (head.length >= 8 &&
      head[0] === 0x30 && head[1] === 0x26 && head[2] === 0xb2 && head[3] === 0x75 &&
      head[4] === 0x8e && head[5] === 0x66 && head[6] === 0xcf && head[7] === 0x11) return 'wma'
  return ''
}

function isWav(buffer) {
  return buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('latin1') === 'RIFF' &&
    buffer.subarray(8, 12).toString('latin1') === 'WAVE'
}

// ---------------------------------------------------------------------------
// ffmpeg 探测与转换
// ---------------------------------------------------------------------------
function findFfmpeg() {
  const candidates = []
  if (process.env.DSH_NOTIFY_FFMPEG) candidates.push(process.env.DSH_NOTIFY_FFMPEG)
  candidates.push('ffmpeg')
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    candidates.push(path.join(local, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe'))
    candidates.push('C:\\ffmpeg\\bin\\ffmpeg.exe')
    candidates.push(path.join(process.env.ProgramFiles || 'C:\\Program Files', 'ffmpeg', 'bin', 'ffmpeg.exe'))
  }
  for (const bin of candidates) {
    try {
      const probe = spawnSync(bin, ['-version'], { windowsHide: true, timeout: 5000, stdio: 'ignore' })
      if (probe && probe.status === 0) return bin
    } catch (err) { /* try next */ }
  }
  return ''
}

function convertWithFfmpeg(ffmpegBin, buffer, ext) {
  const tag = Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex')
  const inFile = path.join(os.tmpdir(), 'dsh-notify-sound-' + tag + '.' + ext)
  const outFile = path.join(os.tmpdir(), 'dsh-notify-sound-' + tag + '.wav')
  try {
    fs.writeFileSync(inFile, buffer)
    const result = spawnSync(ffmpegBin, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-i', inFile,
      '-t', '30',
      '-vn', '-map_metadata', '-1',
      '-acodec', 'pcm_s16le', '-ar', '44100', '-ac', '1',
      outFile,
    ], { windowsHide: true, timeout: 40000, maxBuffer: 4 * 1024 * 1024 })
    if (!result || result.error || result.status !== 0) {
      const detail = result && result.error ? result.error.message : (result && result.stderr ? String(result.stderr).trim().slice(0, 200) : '')
      throw new SoundError('音频转换失败' + (detail ? '：' + detail : '，请确认文件未损坏'))
    }
    if (!fs.existsSync(outFile)) throw new SoundError('音频转换失败：未生成输出文件')
    const out = fs.readFileSync(outFile)
    if (!out.length) throw new SoundError('音频转换失败：输出为空')
    return out
  } finally {
    try { fs.unlinkSync(inFile) } catch (err) { /* ignore */ }
    try { fs.unlinkSync(outFile) } catch (err) { /* ignore */ }
  }
}

// ---------------------------------------------------------------------------
// AIFF（未压缩 PCM）→ WAV 的纯 JS 转换（没有 ffmpeg 时的兜底）
// ---------------------------------------------------------------------------
function readExtended80(buf) {
  const sign = (buf[0] & 0x80) ? -1 : 1
  const exponent = ((buf[0] & 0x7f) << 8) | buf[1]
  const hi = buf.readUInt32BE(2)
  const lo = buf.readUInt32BE(6)
  const mantissa = hi * 4294967296 + lo
  if (exponent === 0 && mantissa === 0) return 0
  return sign * mantissa * Math.pow(2, exponent - 16383 - 63)
}

function writeWavFromPcm(samples, channels, sampleRate) {
  const dataSize = samples.length * 2
  const out = Buffer.alloc(44 + dataSize)
  out.write('RIFF', 0)
  out.writeUInt32LE(36 + dataSize, 4)
  out.write('WAVE', 8)
  out.write('fmt ', 12)
  out.writeUInt32LE(16, 16)
  out.writeUInt16LE(1, 20)
  out.writeUInt16LE(channels, 22)
  out.writeUInt32LE(sampleRate, 24)
  out.writeUInt32LE(sampleRate * channels * 2, 28)
  out.writeUInt16LE(channels * 2, 32)
  out.writeUInt16LE(16, 34)
  out.write('data', 36)
  out.writeUInt32LE(dataSize, 40)
  for (let i = 0; i < samples.length; i++) out.writeInt16LE(samples[i], 44 + i * 2)
  return out
}

export function aiffToWav(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12 ||
      buffer.subarray(0, 4).toString('latin1') !== 'FORM') {
    throw new SoundError('不是有效的 AIFF 文件')
  }
  const formType = buffer.subarray(8, 12).toString('latin1')
  if (formType !== 'AIFF' && formType !== 'AIFC') throw new SoundError('不是有效的 AIFF 文件')

  let comm = null
  let ssnd = null
  let pos = 12
  while (pos + 8 <= buffer.length) {
    const id = buffer.subarray(pos, pos + 4).toString('latin1')
    const size = buffer.readUInt32BE(pos + 4)
    const start = pos + 8
    const end = Math.min(buffer.length, start + size)
    if (id === 'COMM' && end - start >= 18) comm = buffer.subarray(start, end)
    if (id === 'SSND' && end - start >= 8) ssnd = buffer.subarray(start, end)
    pos = start + size + (size % 2)
  }
  if (!comm || !ssnd) throw new SoundError('AIFF 文件缺少音频数据')

  const channels = comm.readUInt16BE(0)
  const frames = comm.readUInt32BE(2)
  const sampleBits = comm.readUInt16BE(6)
  const sampleRate = Math.round(readExtended80(comm.subarray(8, 18)))
  let compression = 'NONE'
  if (comm.length >= 22 && formType === 'AIFC') compression = comm.subarray(18, 22).toString('latin1')
  if (!channels || !frames || !sampleRate) throw new SoundError('AIFF 文件头无效')
  if (compression !== 'NONE' && compression !== 'twos' && compression !== 'sowt') {
    throw new SoundError('不支持该 AIFF 压缩格式（' + compression + '），请转换为 WAV 或安装 ffmpeg')
  }
  if (![8, 16, 24, 32].includes(sampleBits)) {
    throw new SoundError('不支持的 AIFF 采样位深（' + sampleBits + ' bit）')
  }

  const offset = ssnd.readUInt32BE(0)
  const dataStart = 8 + offset
  const bytesPerSample = sampleBits / 8
  const totalSamples = frames * channels
  const available = Math.floor((ssnd.length - dataStart) / bytesPerSample)
  const count = Math.min(totalSamples, available)
  if (count <= 0) throw new SoundError('AIFF 文件没有可读取的采样')

  const littleEndian = compression === 'sowt'
  const samples = new Int16Array(count)
  for (let i = 0; i < count; i++) {
    const p = dataStart + i * bytesPerSample
    let v
    if (sampleBits === 8) {
      v = ssnd.readInt8(p) << 8
    } else if (sampleBits === 16) {
      v = littleEndian ? ssnd.readInt16LE(p) : ssnd.readInt16BE(p)
    } else if (sampleBits === 24) {
      if (littleEndian) {
        v = (ssnd[p + 1] << 8) | (ssnd[p + 2] << 8) | 0 // 取高 16 位：LE 高位在 p+1,p+2
        v = ssnd.readInt16LE(p + 1)
      } else {
        v = ssnd.readInt16BE(p)
      }
    } else {
      v = littleEndian ? Math.max(-32768, Math.min(32767, ssnd.readInt32LE(p) >> 16))
        : Math.max(-32768, Math.min(32767, ssnd.readInt32BE(p) >> 16))
    }
    samples[i] = v
  }
  return writeWavFromPcm(samples, channels, sampleRate)
}

// ---------------------------------------------------------------------------
// 音效仓库
// ---------------------------------------------------------------------------
export function createSoundStore(options = {}) {
  const packageRoot = options.packageRoot || PACKAGE_ROOT
  const dataDir = options.dataDir || defaultSoundDataDir()
  const builtinDir = path.join(packageRoot, 'assets', 'sounds')
  const indexFile = path.join(dataDir, 'index.json')
  let ffmpegCache

  function ffmpeg() {
    if (ffmpegCache === undefined) ffmpegCache = findFfmpeg()
    return ffmpegCache
  }

  function readIndex() {
    let raw
    try {
      raw = JSON.parse(fs.readFileSync(indexFile, 'utf8'))
    } catch (err) {
      return []
    }
    const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.sounds) ? raw.sounds : [])
    const out = []
    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      const id = typeof item.id === 'string' ? item.id : ''
      const file = typeof item.file === 'string' ? item.file : ''
      if (!/^[a-z0-9_-]{1,40}$/.test(id)) continue
      // 只允许数据目录下的纯文件名，杜绝路径穿越
      if (!/^[a-zA-Z0-9._-]{1,80}$/.test(file) || file.includes('..')) continue
      const filePath = path.join(dataDir, file)
      let size = 0
      try {
        const st = fs.statSync(filePath)
        if (!st.isFile() || st.size <= 0) continue
        size = st.size
      } catch (err) { continue }
      out.push({
        id,
        name: typeof item.name === 'string' && item.name ? item.name.slice(0, 40) : '自定义音效',
        file,
        ext: typeof item.ext === 'string' && item.ext ? item.ext : 'wav',
        sourceExt: typeof item.sourceExt === 'string' ? item.sourceExt : '',
        size,
        createdAt: typeof item.createdAt === 'number' ? item.createdAt : 0,
      })
    }
    return out
  }

  function writeIndex(list) {
    fs.mkdirSync(dataDir, { recursive: true })
    const tmp = indexFile + '.tmp-' + process.pid
    const payload = { version: 1, sounds: list.map((e) => ({
      id: e.id, name: e.name, file: e.file, ext: e.ext, sourceExt: e.sourceExt,
      size: e.size, originalName: e.originalName || '', createdAt: e.createdAt || 0,
    })) }
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8')
    fs.renameSync(tmp, indexFile)
  }

  function builtinList() {
    const out = []
    for (const item of BUILTIN_SOUNDS) {
      const file = path.join(builtinDir, item.file)
      try {
        if (!fs.statSync(file).isFile()) continue
      } catch (err) { continue }
      out.push(publicBuiltin(item))
    }
    return out
  }

  function customList() {
    return readIndex().map(publicCustom)
  }

  function list() {
    return { builtin: builtinList(), custom: customList() }
  }

  function resolve(id) {
    if (typeof id !== 'string' || !id) return null
    const built = BUILTIN_BY_ID.get(id)
    if (built) {
      const filePath = path.join(builtinDir, built.file)
      try {
        if (!fs.statSync(filePath).isFile()) return null
      } catch (err) { return null }
      return { id, name: built.name, filePath, mime: 'audio/wav', custom: false }
    }
    const entry = readIndex().find((e) => e.id === id)
    if (!entry) return null
    return {
      id: entry.id,
      name: entry.name,
      filePath: path.join(dataDir, entry.file),
      mime: MIME_BY_EXT[entry.ext] || 'application/octet-stream',
      custom: true,
    }
  }

  function exists(id) {
    return !!resolve(id)
  }

  function importSound(buffer, originalName) {
    let buf
    try {
      buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
    } catch (err) {
      throw new SoundError('无法读取上传的音频数据')
    }
    if (!buf.length) throw new SoundError('音频文件为空')
    if (buf.length > MAX_SOUND_BYTES) throw new SoundError('音频文件不能超过 15 MB')

    const { stem, ext: nameExt } = splitName(originalName)
    let ext = nameExt
    if (!SUPPORTED_EXTENSIONS.includes(ext)) {
      ext = sniffExt(buf)
    }
    if (!SUPPORTED_EXTENSIONS.includes(ext)) {
      throw new SoundError('不支持的音频格式，请选择 MP3 / OGG / WAV / AAC / FLAC / WMA / AIFF 文件')
    }
    const name = (stem || '自定义音效')
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim()
      .slice(0, 40) || '自定义音效'

    const existing = readIndex()
    if (existing.length >= MAX_CUSTOM_SOUNDS) {
      throw new SoundError('自定义音效数量已达上限（最多 ' + MAX_CUSTOM_SOUNDS + ' 个），请先删除不用的音效')
    }

    let outBuf = buf
    let outExt = ext
    const ff = ffmpeg()
    if (ext === 'wav') {
      if (!isWav(buf)) throw new SoundError('不是有效的 WAV 文件')
    } else if (ext === 'aiff' || ext === 'aif' || ext === 'aifc') {
      if (ff) {
        outBuf = convertWithFfmpeg(ff, buf, ext)
        outExt = 'wav'
      } else {
        try {
          outBuf = aiffToWav(buf)
          outExt = 'wav'
        } catch (err) {
          throw err instanceof SoundError ? err : new SoundError('AIFF 转换失败：' + String((err && err.message) || err))
        }
      }
    } else if (ext === 'wma') {
      if (!ff) {
        throw new SoundError('本机未找到 ffmpeg，无法转换 WMA 音频；请安装 ffmpeg 后重试，或先转换为 WAV / MP3 再导入')
      }
      outBuf = convertWithFfmpeg(ff, buf, ext)
      outExt = 'wav'
    } else if (ff) {
      // 有 ffmpeg 时统一转成 WAV：浏览器与系统原生通道都能可靠播放
      outBuf = convertWithFfmpeg(ff, buf, ext)
      outExt = 'wav'
    } else if (!BROWSER_PLAYABLE.has(ext)) {
      throw new SoundError('当前环境无法播放该格式，请转换为 WAV / MP3 后重试')
    }

    fs.mkdirSync(dataDir, { recursive: true })
    const id = 's' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex')
    const file = id + '.' + outExt
    const filePath = path.join(dataDir, file)
    const entry = {
      id,
      name,
      file,
      ext: outExt,
      sourceExt: ext,
      size: outBuf.length,
      originalName: basenameOf(originalName).slice(0, 80),
      createdAt: Date.now(),
    }
    fs.writeFileSync(filePath, outBuf)
    try {
      writeIndex(existing.concat([entry]))
    } catch (err) {
      try { fs.unlinkSync(filePath) } catch (e) { /* ignore */ }
      throw new SoundError('保存音效索引失败：' + String((err && err.message) || err))
    }
    return publicCustom(entry)
  }

  function remove(id) {
    if (typeof id !== 'string' || !id) return false
    const listNow = readIndex()
    const at = listNow.findIndex((e) => e.id === id)
    if (at < 0) return false
    const [entry] = listNow.splice(at, 1)
    try { fs.unlinkSync(path.join(dataDir, entry.file)) } catch (err) { /* ignore */ }
    writeIndex(listNow)
    return true
  }

  return {
    dataDir,
    indexFile,
    list,
    resolve,
    exists,
    importSound,
    remove,
    defaultSound: () => resolve(DEFAULT_SOUND_ID),
    hasFfmpeg: () => !!ffmpeg(),
  }
}
