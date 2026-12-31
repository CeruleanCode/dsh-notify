// 生成 dsh-notify 的内置通知音效（无版权、纯合成、自包含）。
// 用法：node tools/generate-audio.mjs
// 输出：assets/sounds/<id>.wav（44.1kHz / 16bit / 单声道），
//       同时把默认的 chime 写一份到旧的 assets/notify.wav 以兼容旧路径。
import { writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'assets', 'sounds')
const LEGACY_OUT = path.join(ROOT, 'assets', 'notify.wav')
const SAMPLE_RATE = 44100

function make(durationSec) {
  return new Float32Array(Math.floor(SAMPLE_RATE * durationSec))
}

// 单个乐音：可指定泛音列、衰减、起音、滑音、颤音。
function addTone(buf, opts) {
  const freq = opts.freq
  const start = opts.start || 0
  const dur = opts.dur
  const amp = opts.amp === undefined ? 1 : opts.amp
  const decay = opts.decay === undefined ? 3 : opts.decay
  const attack = opts.attack === undefined ? 0.005 : opts.attack
  const harmonics = opts.harmonics || [[1, 1]]
  const sweepTo = opts.sweepTo
  const sweepTime = opts.sweepTime || 0.12
  const vibrato = opts.vibrato || 0
  const s0 = Math.floor(start * SAMPLE_RATE)
  const n = Math.floor(dur * SAMPLE_RATE)
  let phase = 0
  for (let i = 0; i < n; i++) {
    const idx = s0 + i
    if (idx >= buf.length) break
    const t = i / SAMPLE_RATE
    if (idx < 0) continue
    let f = freq
    if (sweepTo != null) {
      const k = Math.min(1, t / Math.max(sweepTime, 0.001))
      f = freq * Math.pow(sweepTo / freq, k)
    }
    if (vibrato) f *= 1 + vibrato * Math.sin(2 * Math.PI * 5.2 * t) * Math.min(1, t / 0.08)
    phase += (2 * Math.PI * f) / SAMPLE_RATE
    const env = Math.exp(-decay * t / Math.max(dur, 0.01)) * Math.min(1, t / Math.max(attack, 0.0005))
    let v = 0
    for (let h = 0; h < harmonics.length; h++) {
      v += harmonics[h][1] * Math.sin(phase * harmonics[h][0])
    }
    buf[idx] += v * env * amp
  }
}

// 简单的回声余韵（逐层叠加，避免递归爆炸）
function addEcho(buf, delaySec, gain, repeats = 2) {
  const d = Math.floor(delaySec * SAMPLE_RATE)
  if (d <= 0) return
  let g = gain
  for (let r = 0; r < repeats; r++) {
    for (let i = buf.length - 1; i >= d; i--) {
      buf[i] += buf[i - d] * g * 0.55
    }
    g *= gain
  }
}

// 归一化到目标峰值，并在尾部做淡出，防止爆音
function finalize(buf, peakTarget = 0.6) {
  const fade = Math.floor(0.025 * SAMPLE_RATE)
  for (let i = 0; i < fade; i++) {
    const k = i / fade
    buf[buf.length - 1 - i] *= k
  }
  let peak = 0
  for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i]))
  if (peak > 0) {
    const g = peakTarget / peak
    for (let i = 0; i < buf.length; i++) buf[i] *= g
  }
  return buf
}

function wavBytes(pcm) {
  const dataSize = pcm.length * 2
  const buffer = Buffer.alloc(44 + dataSize)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + dataSize, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20) // PCM
  buffer.writeUInt16LE(1, 22) // mono
  buffer.writeUInt32LE(SAMPLE_RATE, 24)
  buffer.writeUInt32LE(SAMPLE_RATE * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(dataSize, 40)
  for (let i = 0; i < pcm.length; i++) {
    const s = Math.max(-1, Math.min(1, pcm[i]))
    buffer.writeInt16LE(Math.round(s * 32767), 44 + i * 2)
  }
  return buffer
}

const SOUNDS = {
  // 经典叮咚：原有的双音提示，保留默认音色
  chime() {
    const b = make(1.15)
    addTone(b, { freq: 880, start: 0, dur: 0.42, amp: 1, decay: 2.6, attack: 0.008, harmonics: [[1, 1], [2, 0.32], [3, 0.1]] })
    addTone(b, { freq: 1318.5, start: 0.14, dur: 0.62, amp: 0.9, decay: 2.5, attack: 0.008, harmonics: [[1, 1], [2, 0.28], [3, 0.08]] })
    addEcho(b, 0.28, 0.34)
    return finalize(b, 0.55)
  },
  // 清脆铃音：明亮的小铃铛，带一点非谐泛音
  bell() {
    const b = make(1.05)
    addTone(b, { freq: 1568, start: 0, dur: 0.95, amp: 1, decay: 3.4, attack: 0.004, harmonics: [[1, 1], [2.02, 0.36], [3.01, 0.18], [4.07, 0.1]] })
    addTone(b, { freq: 2352, start: 0.004, dur: 0.5, amp: 0.16, decay: 6, attack: 0.004, harmonics: [[1, 1]] })
    addEcho(b, 0.19, 0.28)
    return finalize(b, 0.58)
  },
  // 玻璃风铃：三声错落的高频轻响
  glass() {
    const b = make(1.35)
    addTone(b, { freq: 2093, start: 0, dur: 0.95, amp: 0.8, decay: 4.2, attack: 0.006, harmonics: [[1, 1], [2, 0.12], [3, 0.04]] })
    addTone(b, { freq: 2637, start: 0.09, dur: 0.9, amp: 0.7, decay: 4.4, attack: 0.006, harmonics: [[1, 1], [2, 0.1], [3, 0.03]] })
    addTone(b, { freq: 3136, start: 0.18, dur: 0.95, amp: 0.75, decay: 4.0, attack: 0.006, harmonics: [[1, 1], [2, 0.1]] })
    addEcho(b, 0.16, 0.22)
    return finalize(b, 0.5)
  },
  // 木琴轻敲：温暖的木质音色，快速衰减
  marimba() {
    const b = make(0.95)
    addTone(b, { freq: 523.25, start: 0, dur: 0.6, amp: 1, decay: 5.5, attack: 0.003, harmonics: [[1, 1], [4.0, 0.26], [10.0, 0.05]] })
    addTone(b, { freq: 659.25, start: 0.14, dur: 0.66, amp: 0.85, decay: 5.5, attack: 0.003, harmonics: [[1, 1], [4.0, 0.24], [10.0, 0.04]] })
    addEcho(b, 0.17, 0.18)
    return finalize(b, 0.6)
  },
  // 气泡轻弹：两枚上升的气泡音
  bubble() {
    const b = make(0.78)
    addTone(b, { freq: 320, sweepTo: 920, sweepTime: 0.09, start: 0, dur: 0.17, amp: 0.9, decay: 4, attack: 0.004, harmonics: [[1, 1], [2, 0.12]] })
    addTone(b, { freq: 430, sweepTo: 1220, sweepTime: 0.08, start: 0.16, dur: 0.55, amp: 0.8, decay: 7, attack: 0.004, harmonics: [[1, 1], [2, 0.1]] })
    addEcho(b, 0.1, 0.2)
    return finalize(b, 0.6)
  },
  // 清泉水滴：两滴清脆水滴 + 柔和低音尾韵
  drop() {
    const b = make(0.95)
    addTone(b, { freq: 620, sweepTo: 1500, sweepTime: 0.05, start: 0, dur: 0.12, amp: 0.9, decay: 5, attack: 0.002, harmonics: [[1, 1], [2, 0.1]] })
    addTone(b, { freq: 520, sweepTo: 500, sweepTime: 0.2, start: 0.01, dur: 0.35, amp: 0.25, decay: 8, attack: 0.004, harmonics: [[1, 1], [0.5, 0.5]] })
    addTone(b, { freq: 760, sweepTo: 1720, sweepTime: 0.045, start: 0.3, dur: 0.11, amp: 0.5, decay: 6, attack: 0.002, harmonics: [[1, 1]] })
    addEcho(b, 0.17, 0.28)
    return finalize(b, 0.58)
  },
  // 上行三音：C6-E6-G6 三连上行
  rise() {
    const b = make(1.08)
    addTone(b, { freq: 1046.5, start: 0, dur: 0.45, amp: 0.8, decay: 3.0, attack: 0.006, harmonics: [[1, 1], [2, 0.25], [3, 0.1]] })
    addTone(b, { freq: 1318.5, start: 0.11, dur: 0.5, amp: 0.85, decay: 3.0, attack: 0.006, harmonics: [[1, 1], [2, 0.24], [3, 0.09]] })
    addTone(b, { freq: 1568, start: 0.22, dur: 0.75, amp: 1, decay: 2.6, attack: 0.006, harmonics: [[1, 1], [2, 0.24], [3, 0.09]] })
    addEcho(b, 0.2, 0.22)
    return finalize(b, 0.58)
  },
  // 柔和提示：轻柔的大三和弦，不打扰
  soft() {
    const b = make(1.55)
    addTone(b, { freq: 440, start: 0, dur: 1.25, amp: 0.5, decay: 2.2, attack: 0.07, harmonics: [[1, 1], [2, 0.12]] })
    addTone(b, { freq: 554.37, start: 0, dur: 1.25, amp: 0.45, decay: 2.2, attack: 0.07, harmonics: [[1, 1], [2, 0.1]] })
    addTone(b, { freq: 659.25, start: 0, dur: 1.25, amp: 0.48, decay: 2.2, attack: 0.07, harmonics: [[1, 1], [2, 0.1]] })
    addTone(b, { freq: 220, start: 0, dur: 1.2, amp: 0.16, decay: 2.4, attack: 0.08, harmonics: [[1, 1]] })
    addEcho(b, 0.24, 0.16)
    return finalize(b, 0.52)
  },
}

mkdirSync(OUT_DIR, { recursive: true })
for (const [id, synth] of Object.entries(SOUNDS)) {
  const bytes = wavBytes(synth())
  const out = path.join(OUT_DIR, id + '.wav')
  writeFileSync(out, bytes)
  console.log('wrote', out, bytes.length, 'bytes')
  if (id === 'chime') {
    writeFileSync(LEGACY_OUT, bytes)
    console.log('wrote', LEGACY_OUT, bytes.length, 'bytes')
  }
}
