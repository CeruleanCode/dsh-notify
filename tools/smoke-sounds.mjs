// 音效仓库离线回归：不依赖 DSH 运行时，也不发真实通知。
// 运行：node tools/smoke-sounds.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import {
  createSoundStore,
  SoundError,
  aiffToWav,
  BUILTIN_SOUNDS,
  DEFAULT_SOUND_ID,
  MAX_SOUND_BYTES,
  MAX_CUSTOM_SOUNDS,
  SUPPORTED_EXTENSIONS,
} from '../lib/sounds.js'

const packageRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-notify-sounds-'))
const dataDir = path.join(tmpRoot, 'data')
const store = createSoundStore({ packageRoot, dataDir })

function tinyWav(samples = [0, 1000, -1000, 0]) {
  const dataSize = samples.length * 2
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(44100, 24)
  buf.writeUInt32LE(44100 * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(dataSize, 40)
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(samples[i], 44 + i * 2)
  return buf
}

function extended80(value) {
  // 仅用于构造测试 AIFF：value = (mantissa / 2^63) * 2^(exponent - 16383)
  let exponent = 0
  let mantissa = value
  if (mantissa !== 0) {
    while (mantissa >= 1) { mantissa /= 2; exponent += 1 }
    while (mantissa < 0.5) { mantissa *= 2; exponent -= 1 }
    exponent += 16382
  }
  const hi = Math.floor(mantissa * 2 ** 32)
  const lo = Math.floor((mantissa * 2 ** 32 - hi) * 2 ** 32)
  const buf = Buffer.alloc(10)
  buf.writeUInt16BE(exponent & 0x7fff, 0)
  buf.writeUInt32BE(hi >>> 0, 2)
  buf.writeUInt32BE(lo >>> 0, 6)
  return buf
}

function tinyAiff(samples = [0, 1000, -1000, 0], sampleRate = 8000) {
  const comm = Buffer.alloc(18)
  comm.writeUInt16BE(1, 0) // channels
  comm.writeUInt32BE(samples.length, 2) // frames
  comm.writeUInt16BE(16, 6) // bits per sample
  extended80(sampleRate).copy(comm, 8)
  const ssnd = Buffer.alloc(8 + samples.length * 2)
  for (let i = 0; i < samples.length; i++) ssnd.writeInt16BE(samples[i], 8 + i * 2)
  const total = 12 + (8 + comm.length) + (8 + ssnd.length)
  const out = Buffer.alloc(total)
  out.write('FORM', 0)
  out.writeUInt32BE(total - 8, 4)
  out.write('AIFF', 8)
  out.write('COMM', 12)
  out.writeUInt32BE(comm.length, 16)
  comm.copy(out, 20)
  const ssndPos = 20 + comm.length
  out.write('SSND', ssndPos)
  out.writeUInt32BE(ssnd.length, ssndPos + 4)
  ssnd.copy(out, ssndPos + 8)
  return out
}

function expectSoundError(fn, re) {
  assert.throws(fn, (err) => {
    assert(err instanceof SoundError, '应抛出 SoundError，实际：' + err)
    if (re) assert.match(err.message, re)
    return true
  })
}

try {
  // 1) 内置音效随包齐全，默认音效可解析
  assert.equal(SUPPORTED_EXTENSIONS.length, 12)
  for (const ext of ['mp3', 'ogg', 'wav', 'aac', 'flac', 'wma', 'aiff']) {
    assert(SUPPORTED_EXTENSIONS.includes(ext), '应支持 ' + ext)
  }
  const initial = store.list()
  assert.equal(initial.builtin.length, BUILTIN_SOUNDS.length, '内置音效应全部可列出')
  assert(initial.builtin.length >= 8, '至少 8 个内置音效')
  assert.equal(initial.custom.length, 0)
  for (const s of initial.builtin) {
    assert.equal(s.url, '/dsh-notify/sound?id=' + encodeURIComponent(s.id))
    const resolved = store.resolve(s.id)
    assert(resolved && fs.existsSync(resolved.filePath), '内置音效文件应存在：' + s.id)
    assert.equal(resolved.mime, 'audio/wav')
    const bytes = fs.readFileSync(resolved.filePath)
    assert.equal(bytes.subarray(0, 4).toString('latin1'), 'RIFF', '内置音效应为 WAV：' + s.id)
    assert.equal(bytes.subarray(8, 12).toString('latin1'), 'WAVE')
  }
  assert.equal(store.defaultSound().id, DEFAULT_SOUND_ID)

  // 2) 导入自定义 WAV：保留原样、写入索引、可解析、可删除
  const wav = tinyWav()
  const imported = store.importSound(wav, '我的铃声.wav')
  assert.match(imported.id, /^[a-z0-9_-]+$/)
  assert.equal(imported.custom, true)
  assert.equal(imported.name, '我的铃声')
  assert.match(imported.desc, /WAV/)
  const listed = store.list()
  assert.equal(listed.custom.length, 1)
  assert.equal(listed.custom[0].id, imported.id)
  const resolvedCustom = store.resolve(imported.id)
  assert(resolvedCustom && resolvedCustom.custom)
  assert.equal(resolvedCustom.mime, 'audio/wav')
  assert.deepEqual(fs.readFileSync(resolvedCustom.filePath), wav, 'WAV 应原样保存')
  assert(fs.existsSync(store.indexFile), '应写入 index.json')
  const indexJson = JSON.parse(fs.readFileSync(store.indexFile, 'utf8'))
  assert.equal(indexJson.version, 1)
  assert.equal(indexJson.sounds.length, 1)
  assert.equal(indexJson.sounds[0].originalName, '我的铃声.wav')

  // 3) 校验：空文件 / 超限 / 非音频 / 伪 WAV / 非法扩展名
  expectSoundError(() => store.importSound(Buffer.alloc(0), 'a.wav'), /为空/)
  expectSoundError(() => store.importSound(Buffer.alloc(MAX_SOUND_BYTES + 1), 'a.wav'), /15 MB/)
  expectSoundError(() => store.importSound(Buffer.from('not audio at all'), 'a.txt'), /不支持的音频格式/)
  expectSoundError(() => store.importSound(Buffer.from('not a wav file'), 'bad.wav'), /不是有效的 WAV/)
  // 扩展名缺失或不在列表，但内容可嗅探为 WAV：仍可导入
  const sniffed = store.importSound(wav, 'siren.dat')
  assert.equal(sniffed.name, 'siren')
  assert.match(sniffed.desc, /WAV/)
  const sniffedFile = store.resolve(sniffed.id).filePath
  assert.equal(path.extname(sniffedFile), '.wav', '嗅探得到的 WAV 应保存为 .wav')

  // 4) 文件名清洗：路径片段不会逃出数据目录
  const evil = store.importSound(wav, '../../evil.wav')
  assert.equal(evil.name, 'evil')
  const customCountBefore = store.list().custom.length
  assert.equal(customCountBefore, 3)
  assert.equal(fs.existsSync(path.join(dataDir, '..', 'evil.wav')), false, '不得写到数据目录之外')
  assert.equal(store.resolve('../../etc/passwd'), null, '解析 ID 不得接受路径')
  assert.equal(store.exists('chime'), true)
  assert.equal(store.exists('nope'), false)

  // 5) 删除：自定义可删，内置不可删，未知 ID 返回 false
  assert.equal(store.remove(imported.id), true)
  assert.equal(store.resolve(imported.id), null)
  assert.equal(store.remove(imported.id), false)
  assert.equal(store.remove('chime'), false, '内置音效不应可删除')
  assert.equal(store.list().custom.length, 2)

  // 6) AIFF 转换（纯 JS）：PCM 采样正确转成 WAV
  {
    const samples = [0, 1000, -1000, 32767, -32768]
    const aiff = tinyAiff(samples, 8000)
    const wavOut = aiffToWav(aiff)
    assert.equal(wavOut.subarray(0, 4).toString('latin1'), 'RIFF')
    assert.equal(wavOut.subarray(8, 12).toString('latin1'), 'WAVE')
    assert.equal(wavOut.readUInt16LE(22), 1, '声道数')
    assert.equal(wavOut.readUInt32LE(24), 8000, '采样率')
    assert.equal(wavOut.readUInt16LE(34), 16, '位深')
    for (let i = 0; i < samples.length; i++) {
      assert.equal(wavOut.readInt16LE(44 + i * 2), samples[i], '采样 ' + i + ' 应一致')
    }
    assert.throws(() => aiffToWav(Buffer.from('RIFFxxxxWAVE')), SoundError)
  }
  // 自定义 AIFF 导入后一律落成 WAV（有 ffmpeg 用 ffmpeg，没有则用内置转换）
  {
    const aiff = tinyAiff([100, -100, 200, -200], 22050)
    const entry = store.importSound(aiff, '采样.aiff')
    assert.match(entry.desc, /AIFF/, '应记录原始格式 AIFF')
    const r = store.resolve(entry.id)
    assert.equal(r.mime, 'audio/wav', 'AIFF 导入后应为 WAV')
    const bytes = fs.readFileSync(r.filePath)
    assert.equal(bytes.subarray(0, 4).toString('latin1'), 'RIFF')
    assert.equal(bytes.subarray(8, 12).toString('latin1'), 'WAVE')
  }
  // WMA：没有 ffmpeg 时应明确报错；有 ffmpeg 时坏文件应报转换失败（同样是 SoundError）
  {
    const fakeWma = Buffer.from([0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, 0, 0, 0, 0])
    expectSoundError(() => store.importSound(fakeWma, 'clip.wma'), store.hasFfmpeg() ? /音频转换失败/ : /ffmpeg/)
  }

  // 7) 损坏索引不崩溃：越界文件名条目应被忽略
  {
    const otherDir = path.join(tmpRoot, 'corrupt')
    const other = createSoundStore({ packageRoot, dataDir: otherDir })
    fs.mkdirSync(otherDir, { recursive: true })
    fs.writeFileSync(other.indexFile, JSON.stringify({
      version: 1,
      sounds: [
        { id: 'bad1', name: 'bad', file: '../evil.wav', ext: 'wav' },
        { id: 'Bad Id', name: 'bad2', file: 'ok.wav', ext: 'wav' },
        { id: 'gone', name: 'gone', file: 'missing.wav', ext: 'wav' },
        null,
        'oops',
      ],
    }))
    assert.equal(other.list().custom.length, 0, '损坏/越界索引条目应被忽略')
    fs.writeFileSync(other.indexFile, '{ not json')
    assert.equal(other.list().custom.length, 0, '索引 JSON 损坏时按空列表处理')
  }

  // 8) 数量上限
  {
    const limitDir = path.join(tmpRoot, 'limit')
    const limitStore = createSoundStore({ packageRoot, dataDir: limitDir })
    for (let i = 0; i < MAX_CUSTOM_SOUNDS; i++) {
      limitStore.importSound(wav, 'sound' + i + '.wav')
    }
    expectSoundError(() => limitStore.importSound(wav, 'one-more.wav'), /上限/)
    assert.equal(limitStore.remove(limitStore.list().custom[0].id), true)
    assert(limitStore.importSound(wav, 'freed.wav').id, '删除后可继续导入')
  }

  console.log('OK: 音效仓库全部通过（内置 8 个音效 / 导入导出 / 格式校验 / AIFF 转换 / 路径安全 / 数量上限）')
} finally {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch (err) { /* ignore */ }
}
