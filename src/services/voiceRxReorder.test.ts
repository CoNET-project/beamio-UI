import * as fs from 'fs'
import * as path from 'path'
import {
  VOICE_RX_FRAME_MS,
  VOICE_RX_HOLD_MS,
  VOICE_RX_REORDER_WINDOW,
  VoiceRxReorderBuffer,
  VoiceRxSerialQueue,
} from './voiceRxReorder'

const HOLD = VOICE_RX_HOLD_MS

function harness(window?: number) {
  const clock = { now: 0 }
  const released: number[] = []
  const releasedAt = new Map<number, number>()
  const buf = new VoiceRxReorderBuffer<number>((_seq, item) => {
    released.push(item)
    releasedAt.set(item, clock.now)
  }, window)
  // 以 10 ms 为步长推进，使定时器触发时 clock.now 与真实触发时刻一致（到达时刻均为 10 的倍数）。
  const advance = (ms: number) => {
    for (let t = 0; t < ms; t += 10) {
      clock.now += 10
      jest.advanceTimersByTime(10)
    }
  }
  return { buf, released, releasedAt, clock, advance }
}

function seededRandom(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffleInPlace<T>(arr: T[], rnd: () => number): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    const tmp = arr[i]
    arr[i] = arr[j]
    arr[j] = tmp
  }
  return arr
}

// 按块生成到达序：块长 ≤ N，块内随机排列，块间保持顺序；首块保持升序以确定原点。
function blockShuffledSeqs(rnd: () => number, total: number, window: number): number[] {
  const out: number[] = []
  let base = 1
  let first = true
  while (out.length < total) {
    const len = 1 + Math.floor(rnd() * window)
    const block: number[] = []
    for (let i = 0; i < len; i++) block.push(base + i)
    out.push(...(first ? block : shuffleInPlace(block, rnd)))
    first = false
    base += len
  }
  return out
}

async function settle(): Promise<void> {
  for (let i = 0; i < 64; i++) await Promise.resolve()
}

beforeEach(() => {
  jest.useFakeTimers()
})

afterEach(() => {
  jest.clearAllTimers()
  jest.useRealTimers()
})

describe('G3 窗口护栏与常量', () => {
  it('窗口常量默认 8（4..12），且 HOLD 由窗口派生为 640 ms', () => {
    expect(VOICE_RX_REORDER_WINDOW).toBe(8)
    expect(VOICE_RX_REORDER_WINDOW).toBeGreaterThanOrEqual(4)
    expect(VOICE_RX_REORDER_WINDOW).toBeLessThanOrEqual(12)
    expect(VOICE_RX_HOLD_MS).toBe(VOICE_RX_REORDER_WINDOW * VOICE_RX_FRAME_MS)
    expect(VOICE_RX_HOLD_MS).toBe(640)
  })

  it('窗口为 3 或 13 时构造抛出 RangeError；4、8、12 合法', () => {
    expect(() => new VoiceRxReorderBuffer<number>(() => {}, 3)).toThrow(RangeError)
    expect(() => new VoiceRxReorderBuffer<number>(() => {}, 13)).toThrow(RangeError)
    expect(() => new VoiceRxReorderBuffer<number>(() => {}, 4)).not.toThrow()
    expect(() => new VoiceRxReorderBuffer<number>(() => {}, 8)).not.toThrow()
    expect(() => new VoiceRxReorderBuffer<number>(() => {}, 12)).not.toThrow()
  })
})

describe('A 乱序窗口', () => {
  it('A1 按序到达：立即按序放行，无暂存，无定时器', () => {
    const h = harness()
    for (const s of [1, 2, 3, 4, 5]) expect(h.buf.accept(s, s)).toBe('released')
    expect(h.released).toEqual([1, 2, 3, 4, 5])
    expect(h.buf.stats.held).toBe(0)
    expect(jest.getTimerCount()).toBe(0)
  })

  it('A2 到达序 1,3,2,4：3 先暂存，2 到达后按序放行，三类计数均为 0', () => {
    const h = harness()
    expect(h.buf.accept(1, 1)).toBe('released')
    expect(h.buf.accept(3, 3)).toBe('held')
    expect(h.buf.accept(2, 2)).toBe('released')
    expect(h.buf.accept(4, 4)).toBe('released')
    expect(h.released).toEqual([1, 2, 3, 4])
    expect(h.buf.stats.duplicate).toBe(0)
    expect(h.buf.stats.lateBeyondWindow).toBe(0)
    expect(h.buf.stats.skippedHoles).toBe(0)
  })

  it('A3 1 后倒序 6,5,4,3,2：2 到达时一次放行 2..6', () => {
    const h = harness()
    h.buf.accept(1, 1)
    for (const s of [6, 5, 4, 3]) expect(h.buf.accept(s, s)).toBe('held')
    expect(h.buf.accept(2, 2)).toBe('released')
    expect(h.released).toEqual([1, 2, 3, 4, 5, 6])
    expect(h.buf.stats.held).toBe(0)
    expect(h.buf.stats.skippedHoles).toBe(0)
    expect(h.buf.stats.lateBeyondWindow).toBe(0)
    expect(h.buf.stats.duplicate).toBe(0)
  })

  describe.each([4, 5, 6])('A4 边界对（窗口 N=%i）', (n) => {
    it('可恢复侧：1 后只收 1+N，洞 2 迟到被找回', () => {
      const h = harness(n)
      h.buf.accept(1, 1)
      expect(h.buf.accept(1 + n, 1 + n)).toBe('held')
      expect(h.buf.accept(2, 2)).toBe('released')
      expect(h.released).toEqual([1, 2])
      expect(h.buf.stats.skippedHoles).toBe(0)
      expect(h.buf.stats.lateBeyondWindow).toBe(0)
    })

    it('越窗侧：1 后收 1+N+1，洞 2 迟到记为越窗', () => {
      const h = harness(n)
      h.buf.accept(1, 1)
      h.buf.accept(1 + n + 1, 1 + n + 1)
      expect(h.buf.accept(2, 2)).toBe('late')
      expect(h.released).toEqual([1])
      expect(h.buf.stats.lateBeyondWindow).toBe(1)
    })
  })

  it('A5 定时器：1,3 之后静默，HOLD-1 ms 未放行，HOLD ms 放行 3 并计一个跳过洞', () => {
    const h = harness()
    h.buf.accept(1, 1)
    h.buf.accept(3, 3)
    jest.advanceTimersByTime(HOLD - 1)
    expect(h.released).toEqual([1])
    jest.advanceTimersByTime(1)
    expect(h.released).toEqual([1, 3])
    expect(h.buf.stats.skippedHoles).toBe(1)
    expect(h.buf.stats.skippedByTimeout).toBe(1)
    expect(h.buf.stats.held).toBe(0)
    expect(jest.getTimerCount()).toBe(0)
  })

  it('A6 属性（无丢帧）：200 组固定种子，块长 ≤ N 的块内乱序全部放行，计数为 0，每帧等待 ≤ HOLD', () => {
    for (let trial = 0; trial < 200; trial++) {
      jest.clearAllTimers()
      const rnd = seededRandom(1000 + trial)
      const h = harness()
      const arrivals = blockShuffledSeqs(rnd, 60, VOICE_RX_REORDER_WINDOW)
      const arrivedAt = new Map<number, number>()
      arrivals.forEach((seq, i) => {
        if (i > 0) h.advance(VOICE_RX_FRAME_MS)
        arrivedAt.set(seq, h.clock.now)
        h.buf.accept(seq, seq)
      })
      h.advance(HOLD)
      expect(h.released).toEqual(Array.from({ length: arrivals.length }, (_, i) => i + 1))
      for (const s of h.released) {
        expect(h.releasedAt.get(s)! - arrivedAt.get(s)!).toBeLessThanOrEqual(HOLD)
      }
      const st = h.buf.stats
      expect(st.duplicate).toBe(0)
      expect(st.lateBeyondWindow).toBe(0)
      expect(st.skippedHoles).toBe(0)
      expect(st.invalid).toBe(0)
      expect(st.held).toBe(0)
      expect(jest.getTimerCount()).toBe(0)
    }
  })

  it('A6 属性（丢帧与重复）：200 组固定种子，守恒、严格递增、终态 held=0、定时器数 0；A-2 下尾帧等待可 > HOLD', () => {
    for (let trial = 0; trial < 200; trial++) {
      jest.clearAllTimers()
      const rnd = seededRandom(9000 + trial)
      const h = harness()
      const seqs = blockShuffledSeqs(rnd, 60, VOICE_RX_REORDER_WINDOW)
      const plan: number[] = []
      for (const s of seqs) {
        if (rnd() < 0.1) continue
        plan.push(s)
        if (rnd() < 0.05) plan.push(s)
      }
      const arrivedAt = new Map<number, number>()
      // Advance wall time only on first sighting of a seq. Exact retransmits share the
      // same arrival instant (window=8).
      plan.forEach((seq) => {
        if (!arrivedAt.has(seq)) {
          if (arrivedAt.size > 0) h.advance(VOICE_RX_FRAME_MS)
          arrivedAt.set(seq, h.clock.now)
        }
        h.buf.accept(seq, seq)
      })
      h.advance(HOLD + VOICE_RX_FRAME_MS)
      for (let i = 1; i < h.released.length; i++) {
        expect(h.released[i]).toBeGreaterThan(h.released[i - 1])
      }
      // A-2: HOLD bounds the *current head hole* (minHeld.arrivedAt), not every trailing
      // held frame. A frame that arrives while earlier holes are still open may wait
      // longer than HOLD before it becomes head / is released contiguously.
      const st = h.buf.stats
      expect(st.released).toBe(h.released.length)
      expect(st.released + st.duplicate + st.lateBeyondWindow + st.invalid + st.held).toBe(plan.length)
      expect(st.skippedHoles).toBe(st.skippedByWindow + st.skippedByTimeout)
      expect(st.held).toBe(0)
      expect(jest.getTimerCount()).toBe(0)
    }
  })
})

describe('B 重复与有界去重', () => {
  it('B1 已放行的帧再次到达：计为 duplicate，不重复放行', () => {
    const h = harness()
    h.buf.accept(1, 1)
    h.buf.accept(2, 2)
    expect(h.buf.accept(1, 1)).toBe('duplicate')
    expect(h.released).toEqual([1, 2])
    expect(h.buf.stats.duplicate).toBe(1)
  })

  it('B2 暂存中的帧重复到达：只放行一次，duplicate 为 1', () => {
    const h = harness()
    h.buf.accept(1, 1)
    h.buf.accept(3, 3)
    expect(h.buf.accept(3, 3)).toBe('duplicate')
    h.buf.accept(2, 2)
    expect(h.released).toEqual([1, 2, 3])
    expect(h.buf.stats.duplicate).toBe(1)
  })

  it('B3 越窗晚到帧的两份副本：第一份 late，第二份 duplicate，lateBeyondWindow 保持 1', () => {
    const h = harness()
    h.buf.accept(1, 1)
    h.buf.accept(1 + VOICE_RX_REORDER_WINDOW + 1, 1 + VOICE_RX_REORDER_WINDOW + 1)
    expect(h.buf.accept(2, 2)).toBe('late')
    expect(h.buf.stats.lateBeyondWindow).toBe(1)
    expect(h.buf.stats.duplicate).toBe(0)
    expect(h.buf.accept(2, 2)).toBe('duplicate')
    expect(h.buf.stats.lateBeyondWindow).toBe(1)
    expect(h.buf.stats.duplicate).toBe(1)
  })

  it('B4 有界：连续 2100 个按序帧后去重集合 tracked ≤ 1024，且近期重复仍可识别', () => {
    const h = harness()
    for (let s = 0; s < 2100; s++) {
      h.buf.accept(s, s)
      expect(h.buf.stats.tracked).toBeLessThanOrEqual(1024)
    }
    expect(h.released.length).toBe(2100)
    expect(h.buf.accept(2099, 2099)).toBe('duplicate')
  })
})

describe('C 越窗与控制帧占位', () => {
  it('C1 跳过洞后原帧到达：不放行，lateBeyondWindow 加一，skippedHoles 单独计数', () => {
    const h = harness()
    h.buf.accept(1, 1)
    h.buf.accept(1 + VOICE_RX_REORDER_WINDOW + 1, 1 + VOICE_RX_REORDER_WINDOW + 1)
    expect(h.buf.stats.skippedHoles).toBe(1)
    expect(h.buf.accept(2, 2)).toBe('late')
    expect(h.released).toEqual([1])
    expect(h.buf.stats.lateBeyondWindow).toBe(1)
    expect(h.buf.stats.skippedHoles).toBe(1)
  })

  it('C2 混合序列：recv = released + duplicate + late + invalid，末尾 held 为 0', () => {
    const h = harness()
    const arrivals: number[] = [1, 3, 2, 2, 9, 4, 3, 20, 21, 9]
    for (const s of arrivals) h.buf.accept(s, s)
    h.buf.accept(Number.NaN, 0)
    h.advance(HOLD + VOICE_RX_FRAME_MS)
    const st = h.buf.stats
    expect(st.held).toBe(0)
    expect(st.released + st.duplicate + st.lateBeyondWindow + st.invalid).toBe(arrivals.length + 1)
    expect(st.invalid).toBe(1)
  })

  it('C3 控制帧占位：音频 1,2、控制 3、音频 4 → 4 立即放行且无跳过洞；对照不标记时 4 被暂存', () => {
    const marked = harness()
    marked.buf.accept(1, 1)
    marked.buf.accept(2, 2)
    marked.buf.markNonAudio(3)
    expect(marked.buf.accept(4, 4)).toBe('released')
    expect(marked.released).toEqual([1, 2, 4])
    expect(marked.buf.stats.skippedHoles).toBe(0)
    expect(jest.getTimerCount()).toBe(0)

    const unmarked = harness()
    unmarked.buf.accept(1, 1)
    unmarked.buf.accept(2, 2)
    expect(unmarked.buf.accept(4, 4)).toBe('held')
    jest.advanceTimersByTime(HOLD)
    expect(unmarked.released).toEqual([1, 2, 4])
    expect(unmarked.buf.stats.skippedHoles).toBe(1)
  })
})

describe('D 序号边界', () => {
  it('D1 回绕边界：原点 0xfffffffc，乱序到达 0xfffffffe 与 0xfffffffd，顺序正确且不溢出', () => {
    const h = harness()
    h.buf.accept(0xfffffffc, 0xfffffffc)
    expect(h.buf.accept(0xfffffffe, 0xfffffffe)).toBe('held')
    expect(h.buf.accept(0xfffffffd, 0xfffffffd)).toBe('released')
    expect(h.released).toEqual([0xfffffffc, 0xfffffffd, 0xfffffffe])
    expect(h.buf.stats.invalid).toBe(0)
  })

  it('D2 非法序号：0xffffffff、2**32、2**53、NaN、-1、1.5 全部 invalid，不抛错', () => {
    const h = harness()
    const bad = [0xffffffff, 2 ** 32, 2 ** 53, Number.NaN, -1, 1.5]
    for (const s of bad) {
      expect(() => h.buf.accept(s, 0)).not.toThrow()
      expect(h.buf.accept(s, 0)).toBe('invalid')
    }
    expect(h.buf.stats.invalid).toBe(bad.length * 2)
    expect(h.released).toEqual([])
  })

  it('D3 钉死语义：到 0xfffffffe 之后再来 seq=0 记为 late，不放行、不抛错（本层不做模运算）', () => {
    const h = harness()
    h.buf.accept(0xfffffffd, 0xfffffffd)
    h.buf.accept(0xfffffffe, 0xfffffffe)
    expect(h.buf.accept(0, 0)).toBe('late')
    expect(h.released).toEqual([0xfffffffd, 0xfffffffe])
    expect(h.buf.stats.lateBeyondWindow).toBe(1)
  })

  it('D4 大跳：1 之后直接来 999_999_999，即时完成，跳过数正确，定时器后放行', () => {
    const h = harness()
    h.buf.accept(1, 1)
    expect(h.buf.accept(999_999_999, 999_999_999)).toBe('held')
    // 窗口 8：target = highest - window + 1 = 999_999_992；跳过 2..999_999_991
    expect(h.buf.stats.skippedHoles).toBe(999_999_990)
    expect(h.buf.stats.skippedByWindow).toBe(999_999_990)
    expect(h.buf.stats.held).toBe(1)
    jest.advanceTimersByTime(HOLD)
    expect(h.released).toEqual([1, 999_999_999])
    expect(h.buf.stats.skippedHoles).toBe(999_999_997)
    expect(h.buf.stats.released).toBe(2)
    expect(h.buf.stats.held).toBe(0)
  })
})

describe('E 重置', () => {
  it('E1 暂存中 reset：暂存清空、定时器取消、计数清零、generation 加一，老帧不再放行', () => {
    const h = harness()
    h.buf.accept(1, 1)
    h.buf.accept(3, 3)
    const gen = h.buf.generation
    h.buf.reset()
    expect(h.buf.stats.held).toBe(0)
    expect(jest.getTimerCount()).toBe(0)
    expect(h.buf.stats.released).toBe(0)
    expect(h.buf.stats.skippedHoles).toBe(0)
    expect(h.buf.generation).toBe(gen + 1)
    jest.advanceTimersByTime(HOLD * 2)
    expect(h.released).toEqual([1])
  })

  it('E2 通话切换：第一通到 5000 后 reset，第二通从 0 开始全部放行；不 reset 时全部记为越窗', () => {
    const withReset = harness()
    for (let s = 5000; s <= 5005; s++) withReset.buf.accept(s, s)
    withReset.buf.reset()
    for (let s = 0; s <= 5; s++) expect(withReset.buf.accept(s, s)).toBe('released')
    expect(withReset.released.slice(-6)).toEqual([0, 1, 2, 3, 4, 5])
    expect(withReset.buf.stats.lateBeyondWindow).toBe(0)

    const withoutReset = harness()
    for (let s = 5000; s <= 5005; s++) withoutReset.buf.accept(s, s)
    for (let s = 0; s <= 5; s++) expect(withoutReset.buf.accept(s, s)).toBe('late')
    expect(withoutReset.buf.stats.lateBeyondWindow).toBe(6)
  })

  it('E3 reset 前后同一 seq：视为新通话首帧，不记 duplicate', () => {
    const h = harness()
    h.buf.accept(10, 10)
    h.buf.reset()
    expect(h.buf.accept(10, 10)).toBe('released')
    expect(h.buf.stats.duplicate).toBe(0)
  })

  it('E4 作废在途：排队未开始的 job 在 reset 与 clear 后不再运行；generation 不匹配的 job 开头即返回', async () => {
    const h = harness()
    const queue = new VoiceRxSerialQueue()
    const ran: string[] = []
    let finishJob1: () => void = () => {}
    queue.push(() => new Promise<void>((resolve) => {
      ran.push('job1')
      finishJob1 = resolve
    }))
    const gen = h.buf.generation
    queue.push(async () => {
      if (gen !== h.buf.generation) return
      ran.push('job2')
    })
    h.buf.reset()
    queue.clear()
    finishJob1()
    await settle()
    expect(ran).toEqual(['job1'])

    const queue2 = new VoiceRxSerialQueue()
    const ran2: string[] = []
    const staleGen = h.buf.generation
    h.buf.reset()
    queue2.push(async () => {
      if (staleGen !== h.buf.generation) return
      ran2.push('stale')
    })
    await settle()
    expect(ran2).toEqual([])
  })
})

describe('F 串行队列', () => {
  it('F1 慢 job 结束前快 job 不开始：完成顺序 1,2，任意时刻至多一个在途', async () => {
    const q = new VoiceRxSerialQueue()
    const order: number[] = []
    let inFlight = 0
    let maxInFlight = 0
    let finishFirst: () => void = () => {}
    q.push(async () => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise<void>((resolve) => {
        finishFirst = resolve
      })
      order.push(1)
      inFlight--
    })
    q.push(async () => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      order.push(2)
      inFlight--
    })
    await settle()
    expect(order).toEqual([])
    finishFirst()
    await settle()
    expect(order).toEqual([1, 2])
    expect(maxInFlight).toBe(1)
  })

  it('F2 job 抛错后，后续 job 继续执行', async () => {
    const q = new VoiceRxSerialQueue()
    const order: string[] = []
    q.push(async () => {
      throw new Error('boom')
    })
    q.push(async () => {
      order.push('after')
    })
    await settle()
    expect(order).toEqual(['after'])
  })

  it('F3 clear：未开始的 job 丢弃；在途 job 结束后，新 push 的 job 照常运行', async () => {
    const q = new VoiceRxSerialQueue()
    const ran: string[] = []
    let finishJob1: () => void = () => {}
    q.push(() => new Promise<void>((resolve) => {
      ran.push('j1')
      finishJob1 = resolve
    }))
    q.push(async () => {
      ran.push('j2')
    })
    q.clear()
    expect(q.pending).toBe(0)
    finishJob1()
    await settle()
    expect(ran).toEqual(['j1'])
    q.push(async () => {
      ran.push('j3')
    })
    await settle()
    expect(ran).toEqual(['j1', 'j3'])
  })
})

describe('G 护栏', () => {
  it('G1 onRelease 抛错：状态已推进、不重复放行、后续帧不受影响', () => {
    const released: number[] = []
    const buf = new VoiceRxReorderBuffer<number>((_seq, item) => {
      if (item === 2) throw new Error('boom')
      released.push(item)
    })
    buf.accept(1, 1)
    expect(() => buf.accept(2, 2)).not.toThrow()
    expect(buf.accept(3, 3)).toBe('released')
    expect(buf.accept(2, 2)).toBe('duplicate')
    expect(released).toEqual([1, 3])
    expect(buf.stats.released).toBe(3)
  })

  it('G2 markNonAudio 护栏：NaN、负数、过远（≥ next+64）忽略，不污染占位集合', () => {
    const h = harness()
    h.buf.accept(1, 1)
    h.buf.markNonAudio(Number.NaN)
    h.buf.markNonAudio(-1)
    h.buf.markNonAudio(2 + 64)
    expect(h.buf.accept(3, 3)).toBe('held')
    jest.advanceTimersByTime(HOLD)
    expect(h.released).toEqual([1, 3])
    expect(h.buf.stats.skippedHoles).toBe(1)
  })
})

describe('H1 静态站点核对（chat.tsx 文本）', () => {
  const chatSource = fs.readFileSync(path.join(__dirname, '../pages/chat/chat.tsx'), 'utf8')
  const lines = chatSource.split('\n')

  it('不再出现旧的 voiceReceivedSeqRef 与 voiceReceivedSeqsRef', () => {
    expect(chatSource).not.toMatch(/voiceReceivedSeqRef|voiceReceivedSeqsRef/)
  })

  it('resetVoiceRx() 调用点恰为 6 处，且各自落在约定锚点附近', () => {
    const hits: number[] = []
    lines.forEach((line, i) => {
      if (/\bresetVoiceRx\(\)/.test(line)) hits.push(i)
    })
    expect(hits).toHaveLength(6)
    const anchors = [
      'sameCallId(',
      'voiceCallKeyRef.current = key',
      'voiceReceiveSessionRef.current = null',
      'playback.destroy()',
    ]
    for (const i of hits) {
      const context = lines.slice(Math.max(0, i - 4), i + 1).join('\n')
      expect(anchors.some((a) => context.includes(a))).toBe(true)
    }
  })
})

describe('L1 接收端联动', () => {
  it('混有控制帧、乱序、重复、越窗的序列：假播放器严格按序各收一次，计数守恒，终态 held 为 0、队列为空', async () => {
    const player: number[] = []
    const queue = new VoiceRxSerialQueue()
    const buf = new VoiceRxReorderBuffer<number>((_seq, item) => {
      queue.push(async () => {
        player.push(item)
      })
    })
    buf.accept(1, 1)
    buf.accept(2, 2)
    buf.markNonAudio(3)
    buf.accept(5, 5)
    buf.accept(4, 4)
    buf.accept(4, 4)
    buf.accept(5, 5)
    buf.accept(6, 6)
    buf.accept(12, 12)
    buf.accept(20, 20)
    buf.accept(9, 9)
    buf.accept(9, 9)
    buf.accept(Number.NaN, 0)
    jest.advanceTimersByTime(HOLD)
    await settle()
    expect(player).toEqual([1, 2, 4, 5, 6, 12, 20])
    expect(new Set(player).size).toBe(player.length)
    expect(buf.stats).toMatchObject({
      released: 7,
      duplicate: 3,
      lateBeyondWindow: 1,
      invalid: 1,
      held: 0,
      skippedHoles: 12,
    })
    expect(queue.pending).toBe(0)
  })
})

describe('A-2 回归：定时器重置与按帧超时', () => {
  it('头洞到期锚定全局最早暂存帧，而非最低序号帧', () => {
    const h = harness()
    expect(h.buf.accept(0, 0)).toBe('released')
    expect(h.buf.accept(5, 5)).toBe('held') // t=0
    h.advance(300)
    expect(h.buf.accept(2, 2)).toBe('held') // t=300; lower sequence, later arrival
    h.advance(HOLD - 310)
    expect(h.released).toEqual([0])
    h.advance(10)
    expect(h.released).toEqual([0, 2])
    expect(h.buf.stats.skippedByTimeout).toBe(1)
  })

  it('头洞补齐后重置定时器：后方新洞不被旧定时器提前杀掉', () => {
    const h = harness()
    h.buf.accept(1, 1)
    expect(h.buf.accept(3, 3)).toBe('held')
    // 旧洞已等 HOLD/2；若定时器不重置，再 HOLD/2 就会误杀后方新洞
    jest.advanceTimersByTime(HOLD / 2)
    expect(h.buf.accept(2, 2)).toBe('released')
    expect(h.released).toEqual([1, 2, 3])
    expect(h.buf.accept(5, 5)).toBe('held')
    jest.advanceTimersByTime(HOLD / 2)
    // 新洞 4 才等了 HOLD/2，不得被旧定时器跳过
    expect(h.released).toEqual([1, 2, 3])
    expect(h.buf.stats.skippedByTimeout).toBe(0)
    expect(h.buf.stats.held).toBe(1)
    jest.advanceTimersByTime(HOLD / 2)
    expect(h.released).toEqual([1, 2, 3, 5])
    expect(h.buf.stats.skippedByTimeout).toBe(1)
    expect(h.buf.stats.skippedHoles).toBe(1)
  })

  it('按帧 arrivedAt 超时：只跳过头洞，不整批清后方未到期帧', () => {
    const h = harness()
    h.buf.accept(1, 1)
    expect(h.buf.accept(3, 3)).toBe('held')
    jest.advanceTimersByTime(HOLD / 2)
    expect(h.buf.accept(5, 5)).toBe('held')
    // 再等 HOLD/2：头洞 2（帧 3 已满 HOLD）超时；帧 5 只等了 HOLD/2，须保留
    jest.advanceTimersByTime(HOLD / 2)
    expect(h.released).toEqual([1, 3])
    expect(h.buf.stats.skippedByTimeout).toBe(1)
    expect(h.buf.stats.held).toBe(1)
    expect(h.buf.accept(4, 4)).toBe('released')
    expect(h.released).toEqual([1, 3, 4, 5])
    expect(h.buf.stats.held).toBe(0)
    expect(h.buf.stats.skippedByWindow).toBe(0)
  })
})

describe('首帧起窗（可选 initialNext=1，默认构造行为不变）', () => {
  it('initialNext=1 时 2,1,3 与 3,2,1 在窗内均按 1,2,3 放行', () => {
    const relA: number[] = []
    const bufA = new VoiceRxReorderBuffer<number>((_seq, item) => relA.push(item), VOICE_RX_REORDER_WINDOW, 1)
    expect(bufA.accept(2, 2)).toBe('held')
    expect(bufA.accept(1, 1)).toBe('released')
    expect(bufA.accept(3, 3)).toBe('released')
    expect(relA).toEqual([1, 2, 3])

    const relB: number[] = []
    const bufB = new VoiceRxReorderBuffer<number>((_seq, item) => relB.push(item), VOICE_RX_REORDER_WINDOW, 1)
    expect(bufB.accept(3, 3)).toBe('held')
    expect(bufB.accept(2, 2)).toBe('held')
    expect(bufB.accept(1, 1)).toBe('released')
    expect(relB).toEqual([1, 2, 3])
  })

  it('initialNext=1 时首个 1 立即放行且不启定时器', () => {
    const rel: number[] = []
    const buf = new VoiceRxReorderBuffer<number>((_seq, item) => rel.push(item), VOICE_RX_REORDER_WINDOW, 1)
    expect(buf.accept(1, 1)).toBe('released')
    expect(rel).toEqual([1])
    expect(jest.getTimerCount()).toBe(0)
  })

  it('initialNext=1 时控制占 1（markNonAudio）后音频 2 正常放行', () => {
    const rel1: number[] = []
    const buf1 = new VoiceRxReorderBuffer<number>((_seq, item) => rel1.push(item), VOICE_RX_REORDER_WINDOW, 1)
    buf1.markNonAudio(1)
    expect(buf1.accept(2, 2)).toBe('released')
    expect(rel1).toEqual([2])

    const rel2: number[] = []
    const buf2 = new VoiceRxReorderBuffer<number>((_seq, item) => rel2.push(item), VOICE_RX_REORDER_WINDOW, 1)
    expect(buf2.accept(2, 2)).toBe('held')
    buf2.markNonAudio(1)
    expect(rel2).toEqual([2])
  })

  it('initialNext=1 时真实缺 1 按原 8 帧窗口与 640ms HOLD 跳洞，过期 1 判 late 不得强行恢复', () => {
    const relW: number[] = []
    const bufW = new VoiceRxReorderBuffer<number>((_seq, item) => relW.push(item), VOICE_RX_REORDER_WINDOW, 1)
    for (let s = 2; s <= 9; s++) bufW.accept(s, s)
    expect(relW).toEqual([2, 3, 4, 5, 6, 7, 8, 9])
    expect(bufW.stats.skippedByWindow).toBe(1)
    expect(bufW.accept(1, 1)).toBe('late')
    expect(relW).toEqual([2, 3, 4, 5, 6, 7, 8, 9])

    const relT: number[] = []
    const bufT = new VoiceRxReorderBuffer<number>((_seq, item) => relT.push(item), VOICE_RX_REORDER_WINDOW, 1)
    expect(bufT.accept(2, 2)).toBe('held')
    jest.advanceTimersByTime(HOLD)
    expect(relT).toEqual([2])
    expect(bufT.stats.skippedByTimeout).toBe(1)
    expect(bufT.accept(1, 1)).toBe('late')
    expect(relT).toEqual([2])
  })

  it('reset(1) 切换新会话起窗并递增 generation；默认构造器仍按首到音频起窗', () => {
    const relDefault: number[] = []
    const bufDefault = new VoiceRxReorderBuffer<number>((_seq, item) => relDefault.push(item))
    expect(bufDefault.accept(2, 2)).toBe('released')
    expect(bufDefault.accept(1, 1)).toBe('late')

    const gen0 = bufDefault.generation
    bufDefault.reset(1)
    expect(bufDefault.generation).toBe(gen0 + 1)
    expect(bufDefault.accept(2, 2)).toBe('held')
    expect(bufDefault.accept(1, 1)).toBe('released')
    expect(relDefault).toEqual([2, 1, 2])
  })
})
