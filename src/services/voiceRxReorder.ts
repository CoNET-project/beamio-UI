// 页内语音接收的有界乱序窗口与串行投递队列（纯函数，不依赖 React 或 DOM）。
//
// 作用：V4 音频帧在进入播放器之前按序号放行。序号缺口之内最多暂存 N−1 帧，
// 缺口补齐、窗口满或超时后再放行；超时或窗口满时跳过仍缺的槽位并计数。
// 控制帧与音频帧共用序号空间，页面可见的控制帧须通过 markNonAudio 占位，否则会形成永久空洞。
//
// A-2 (0.53.84)：默认窗口 8（640ms）、上限 12；held 记 arrivedAt；头洞变化时重置定时器；
// 超时只跳过已到期头洞（flushHeadGap），不整批清后方新洞。

export const VOICE_RX_REORDER_WINDOW = 8
export const VOICE_RX_FRAME_MS = 80
export const VOICE_RX_HOLD_MS = VOICE_RX_REORDER_WINDOW * VOICE_RX_FRAME_MS
export const VOICE_RX_SEQ_MAX = 0xfffffffe

const VOICE_RX_WINDOW_MIN = 4
const VOICE_RX_WINDOW_MAX = 12
const FILLER_SPAN = 64
const DONE_LIMIT = 1024
const DONE_KEEP = 512

export type VoiceRxVerdict = 'released' | 'held' | 'duplicate' | 'late' | 'invalid'

export interface VoiceRxStats {
  released: number
  duplicate: number
  lateBeyondWindow: number
  skippedHoles: number
  skippedByWindow: number
  skippedByTimeout: number
  invalid: number
  held: number
  tracked: number
}

type HeldSlot<T> = { item: T; arrivedAt: number }

function isValidSeq(seq: number): boolean {
  return Number.isSafeInteger(seq) && seq >= 0 && seq <= VOICE_RX_SEQ_MAX
}

export class VoiceRxReorderBuffer<T> {
  private readonly onRelease: (seq: number, item: T) => void
  private readonly windowN: number
  private readonly holdMs: number
  private next: number | null = null
  private highest = -1
  private readonly held = new Map<number, HeldSlot<T>>()
  private readonly fillers = new Set<number>()
  private readonly done = new Set<number>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private gen = 0
  private releasedCount = 0
  private duplicateCount = 0
  private lateCount = 0
  private skippedByWindowCount = 0
  private skippedByTimeoutCount = 0
  private invalidCount = 0

  constructor(
    onRelease: (seq: number, item: T) => void,
    window: number = VOICE_RX_REORDER_WINDOW,
    initialNext?: number,
  ) {
    if (!Number.isInteger(window) || window < VOICE_RX_WINDOW_MIN || window > VOICE_RX_WINDOW_MAX) {
      throw new RangeError(`voice rx reorder window must be an integer in ${VOICE_RX_WINDOW_MIN}..${VOICE_RX_WINDOW_MAX}`)
    }
    if (initialNext !== undefined && !isValidSeq(initialNext)) {
      throw new RangeError(`voice rx initial seq must be an integer in 0..${VOICE_RX_SEQ_MAX}`)
    }
    this.onRelease = onRelease
    this.windowN = window
    this.holdMs = window * VOICE_RX_FRAME_MS
    if (initialNext !== undefined) {
      this.next = initialNext
      this.highest = initialNext - 1
    }
  }

  get generation(): number {
    return this.gen
  }

  get stats(): VoiceRxStats {
    const skippedByWindow = this.skippedByWindowCount
    const skippedByTimeout = this.skippedByTimeoutCount
    return {
      released: this.releasedCount,
      duplicate: this.duplicateCount,
      lateBeyondWindow: this.lateCount,
      skippedByWindow,
      skippedByTimeout,
      skippedHoles: skippedByWindow + skippedByTimeout,
      invalid: this.invalidCount,
      held: this.held.size,
      tracked: this.done.size,
    }
  }

  accept(seq: number, item: T): VoiceRxVerdict {
    if (!isValidSeq(seq)) {
      this.invalidCount++
      return 'invalid'
    }
    if (this.next === null) {
      this.next = seq
      this.highest = seq
      for (const f of Array.from(this.fillers)) {
        if (f < seq || f - seq >= FILLER_SPAN) this.fillers.delete(f)
      }
    }
    const next = this.next
    if (seq < next) {
      if (this.done.has(seq)) {
        this.duplicateCount++
        return 'duplicate'
      }
      this.done.add(seq)
      this.lateCount++
      this.pruneDone()
      return 'late'
    }
    if (this.held.has(seq)) {
      this.duplicateCount++
      return 'duplicate'
    }
    this.held.set(seq, { item, arrivedAt: Date.now() })
    if (seq > this.highest) this.highest = seq
    this.drain()
    this.pruneDone()
    return seq < (this.next as number) ? 'released' : 'held'
  }

  markNonAudio(seq: number): void {
    if (!isValidSeq(seq)) return
    if (this.next === null) {
      if (this.fillers.size < FILLER_SPAN) this.fillers.add(seq)
      return
    }
    if (seq < this.next || seq - this.next >= FILLER_SPAN) return
    this.fillers.add(seq)
    this.drain()
  }

  reset(initialNext?: number): void {
    if (initialNext !== undefined && !isValidSeq(initialNext)) {
      throw new RangeError(`voice rx initial seq must be an integer in 0..${VOICE_RX_SEQ_MAX}`)
    }
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (initialNext !== undefined) {
      this.next = initialNext
      this.highest = initialNext - 1
    } else {
      this.next = null
      this.highest = -1
    }
    this.held.clear()
    this.fillers.clear()
    this.done.clear()
    this.releasedCount = 0
    this.duplicateCount = 0
    this.lateCount = 0
    this.skippedByWindowCount = 0
    this.skippedByTimeoutCount = 0
    this.invalidCount = 0
    this.gen++
  }

  private drain(): void {
    for (;;) {
      const n = this.next as number
      if (this.held.has(n)) {
        const slot = this.held.get(n) as HeldSlot<T>
        this.held.delete(n)
        this.done.add(n)
        this.next = n + 1
        this.releasedCount++
        this.safeRelease(n, slot.item)
        continue
      }
      if (this.fillers.has(n)) {
        this.fillers.delete(n)
        this.done.add(n)
        this.next = n + 1
        continue
      }
      if (this.highest - n >= this.windowN) {
        const target = Math.min(this.highest - this.windowN + 1, this.minHeldKey())
        this.skipHoles(n, target, 'window')
        this.next = target
        continue
      }
      break
    }
    this.syncTimer()
  }

  private skipHoles(from: number, to: number, reason: 'window' | 'timeout'): void {
    let filled = 0
    for (const f of Array.from(this.fillers)) {
      if (f >= from && f < to) {
        this.fillers.delete(f)
        this.done.add(f)
        filled++
      }
    }
    const skipped = (to - from) - filled
    if (reason === 'window') this.skippedByWindowCount += skipped
    else this.skippedByTimeoutCount += skipped
  }

  private minHeldKey(): number {
    let min = Number.POSITIVE_INFINITY
    for (const k of this.held.keys()) {
      if (k < min) min = k
    }
    return min
  }

  private earliestHeldAt(): number {
    let earliest = Number.POSITIVE_INFINITY
    for (const slot of this.held.values()) {
      if (slot.arrivedAt < earliest) earliest = slot.arrivedAt
    }
    return earliest
  }

  /**
   * Align the timeout to the earliest held frame's arrivedAt + holdMs.
   * Always clear and reschedule so a filled head gap does not leave a stale timer
   * that would kill a newer trailing hole early.
   */
  private syncTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.held.size === 0 || this.next === null) return
    const earliestHeldAt = this.earliestHeldAt()
    if (!Number.isFinite(earliestHeldAt)) return
    const delay = Math.max(0, earliestHeldAt + this.holdMs - Date.now())
    this.timer = setTimeout(() => this.flushHeadGap(), delay)
  }

  /** Skip only the expired head gap (next → first held); do not clear later holes. */
  private flushHeadGap(): void {
    this.timer = null
    if (this.held.size === 0 || this.next === null) return
    const minHeld = this.minHeldKey()
    const earliestHeldAt = this.earliestHeldAt()
    if (!Number.isFinite(earliestHeldAt)) return
    if (Date.now() < earliestHeldAt + this.holdMs) {
      this.syncTimer()
      return
    }
    const n = this.next
    if (minHeld > n) this.skipHoles(n, minHeld, 'timeout')
    this.next = minHeld
    this.drain()
    this.pruneDone()
  }

  private safeRelease(seq: number, item: T): void {
    try {
      this.onRelease(seq, item)
    } catch {
      // 状态已先推进；消费者的错误不回流到缓冲内部。
    }
  }

  private pruneDone(): void {
    if (this.done.size <= DONE_LIMIT) return
    const floor = (this.next as number) - DONE_KEEP
    for (const v of Array.from(this.done)) {
      if (v < floor) this.done.delete(v)
    }
  }
}

export class VoiceRxSerialQueue {
  private queue: Array<() => Promise<void>> = []
  private busy = false

  get pending(): number {
    return this.queue.length
  }

  push(job: () => Promise<void>): void {
    this.queue.push(job)
    if (!this.busy) void this.pump()
  }

  clear(): void {
    this.queue.length = 0
  }

  private async pump(): Promise<void> {
    this.busy = true
    try {
      while (this.queue.length > 0) {
        const job = this.queue.shift()
        if (!job) break
        try {
          await job()
        } catch {
          // 单个 job 失败不阻塞后续 job
        }
      }
    } finally {
      this.busy = false
    }
  }
}
