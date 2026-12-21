import { MAX_DEVICE_TEXT } from '../../shared/bounded'
import { annexB, type H264Setup, readAvcC } from './h264'
import { Fingers, keyFor, SHIFT, type TouchCall, type TouchPhase } from './iphone-input'
import type { FromHelper, HelperInput } from './iphone-protocol'

// What the helper process (iphone-helper.ts) does with a simulator: reads its screen, touches
// it and types, through serve-sim's native code.

/** The part of serve-sim's native code used here (its src/native.ts). */
export interface Native {
  SimCapture: new (
    udid: string,
    mjpegFps: number,
    mjpegQuality: number,
    maxDimension: number,
    h264Fps: number,
    h264Bitrate: number,
    screen: number,
  ) => {
    start(): Promise<void>
    subscribe(
      codec: number,
      frame: (data: Uint8Array, width: number, height: number) => Promise<void>,
    ): Promise<unknown>
    updateStreamSettings(
      mjpegFps: number,
      mjpegQuality: number,
      maxDimension: number,
      h264Fps: number,
      h264Bitrate: number,
    ): Promise<void>
    screenshot(screen: number, maxWidth: number): Promise<Uint8Array>
  }
  /** The accessibility tree of the simulator's screen, as JSON */
  axDescribe?(udid: string): Promise<string>
  SimHID: new (
    udid: string,
  ) => {
    setScreen(screen: number): Promise<boolean>
    touch(
      phase: TouchPhase,
      x: number,
      y: number,
      w: number,
      h: number,
      edge: number,
    ): Promise<void>
    multiTouch(
      phase: TouchPhase,
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      w: number,
      h: number,
    ): Promise<void>
    key(phase: 'down' | 'up', usage: number): Promise<void>
  }
}

const AVCC = 1
/** A packet: its length in four bytes, what it is in one, and what it holds. */
const HEADER = 5
const SETUP = 1
const KEY = 2
const DELTA = 3
const MAIN_SCREEN = 1
const FPS = 60
const BITRATE = 20_000_000
/** Toggled with 0 on refresh() to force a key frame without rebuilding the encoder session. */
const MAX_DIM_TOGGLE = 4096
/** Retry interval for key frame requests until a KEY packet actually arrives. */
const KEY_RETRY_MS = 150
/** Keys sent before the keyboard of a field just tapped is up may be lost. */
const KEYBOARD_UP_MS = 1000
/** Travel beyond this many device pixels (~16 pt at 3x) is a drag or scroll, not a tap opening the keyboard. */
const TAP_SLOP_PX = 48
/**
 * A key is sent in a moment, but a phone takes about 10 ms over each: sent faster, they pile up
 * in it, where a touch overtakes them.
 */
const KEY_MS = 20
/** Until the page has the last key sent: some 50 ms, 110 on a busy Mac. */
const KEY_LANDS_MS = 300
/** How long the native code has to take a touch or a key: it takes moments. */
const ANSWER_MS = 5000
const RETRY_MS = 250
/** Enough for a phone's first boot on a slow Mac. */
const READY_MS = 60_000

type Hid = InstanceType<Native['SimHID']>

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const notDone = () => Promise.reject(new Error('Not done'))
const said = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Until it works, or time is up and the last error is thrown. */
async function retry<T>(attempt: () => Promise<T>): Promise<T> {
  const until = Date.now() + READY_MS
  for (;;) {
    try {
      return await attempt()
    } catch (error) {
      if (Date.now() > until) throw error
      await wait(RETRY_MS)
    }
  }
}

export class Phone {
  private readonly capture: InstanceType<Native['SimCapture']>
  private hid: Hid | null = null
  private screen: { width: number; height: number } | null = null
  private setup: H264Setup | null = null
  private maxDimension = 0
  private keyRetry: NodeJS.Timeout | null = null
  private stopped = false
  private readonly fingers = new Fingers()
  /** Touches and keys, one after another, in the order they came. */
  private queue: Promise<unknown> = Promise.resolve()
  /** Some of it didn't reach the phone, since `settle` last said. */
  private missed = false
  /** How often it went home: what was to be typed before isn't for the Home Screen. */
  private homes = 0
  /** Characters in the queue */
  private typing = 0
  /** Where a single-finger gesture began, while it still looks like a tap. */
  private tapStart: { x: number; y: number } | null = null
  /** When the last tap lifted, and the last key was sent */
  private touched = 0
  private keyed = 0
  /** How long this gesture waited in the queue: the rest of it keeps its pace. */
  private late = 0

  constructor(
    private readonly native: Native,
    private readonly udid: string,
    private readonly send: (message: FromHelper) => void,
    private readonly keyMs = KEY_MS,
    private readonly answerMs = ANSWER_MS,
    private readonly keyRetryMs = KEY_RETRY_MS,
  ) {
    this.capture = new native.SimCapture(udid, FPS, 0.7, 0, FPS, BITRATE, 0)
  }

  async start() {
    try {
      // Right after it boots, a phone has no screen yet.
      await retry(() => this.capture.start())
      await this.capture.subscribe(AVCC, (...frame) => this.frame(...frame))
    } catch (error) {
      return this.fail('screen', said(error))
    }
    try {
      this.hid = await retry(async () => {
        // Its setup is kept per instance, failed or not.
        const hid = new this.native.SimHID(this.udid)
        if ((await hid.setScreen(MAIN_SCREEN)) === false) throw new Error('No keyboard')
        return hid
      })
      this.send({ is: 'ready' })
    } catch (error) {
      this.fail('input', said(error))
    }
  }

  /**
   * A key frame: toggling maxDimension requests one without rebuilding the VideoToolbox session.
   * serve-sim drops a request arriving mid-encode (and concurrent async updates can race), so
   * keep toggling until a KEY packet actually arrives.
   */
  refresh() {
    if (this.stopped) return
    this.requestKey()
    if (!this.keyRetry) {
      this.keyRetry = setInterval(() => this.requestKey(), this.keyRetryMs)
      this.keyRetry.unref?.()
    }
  }

  /** Stops any pending timers so the helper or a test can exit cleanly. */
  stop() {
    this.stopped = true
    this.clearKeyRetry()
  }

  private requestKey() {
    this.maxDimension = this.maxDimension === 0 ? MAX_DIM_TOGGLE : 0
    this.capture
      .updateStreamSettings(FPS, 0.7, this.maxDimension, FPS, BITRATE)
      .catch(() => undefined)
  }

  private clearKeyRetry() {
    if (!this.keyRetry) return
    clearInterval(this.keyRetry)
    this.keyRetry = null
  }

  private fail(stage: 'screen' | 'input', detail: string) {
    this.clearKeyRetry()
    this.send({ is: 'failed', stage, detail })
  }

  async screenshot(id: number) {
    const png = await this.capture.screenshot(MAIN_SCREEN, 0).catch(() => null)
    this.send({ is: 'picture', id, png: png && new Uint8Array(png) })
  }

  async describe(id: number) {
    const json = (await this.native.axDescribe?.(this.udid).catch(() => null)) ?? null
    this.send({ is: 'described', id, json })
  }

  input(input: HelperInput) {
    const { hid } = this
    if (!hid) return
    if (input.kind === 'text') {
      for (const char of input.text) {
        if (this.typing >= MAX_DEVICE_TEXT) {
          this.missed = true
          return
        }
        this.typing++
        const { homes } = this
        this.enqueue(() => this.type(hid, char, homes)).finally(() => this.typing--)
      }
      return
    }
    const call = this.fingers.touch(input)
    const came = Date.now()
    // With none, another finger's gesture is under way, or was ended by one.
    this.enqueue(call ? () => this.touch(hid, call, came) : notDone)
  }

  /** Home was pressed: the keys still queued are dropped. */
  dropKeys() {
    this.homes++
  }

  /** Answers once what came before it is done. */
  settle(id: number) {
    this.queue = this.queue.then(async () => {
      await this.keysLanded()
      this.send({ is: 'settled', id, ok: !this.missed })
      this.missed = false
    })
  }

  private enqueue(act: () => Promise<void>) {
    const done = this.queue.then(act).catch(() => {
      this.missed = true
    })
    this.queue = done
    return done
  }

  /** `came`: when it was asked for. A tap that waited is as long as it was, not a blink. */
  private async touch(hid: Hid, { phase, points }: TouchCall, came: number) {
    const { screen } = this
    if (!screen) return
    if (phase === 'begin') {
      await this.keysLanded()
      this.late = Date.now() - came
      this.tapStart = points.length === 1 ? (points[0] ?? null) : null
    }
    const early = came + this.late - Date.now()
    if (early > 0) await wait(early)
    const [first, second] = points
    if (phase === 'move' && this.tapStart) {
      if (
        !first ||
        second ||
        Math.hypot(first.x - this.tapStart.x, first.y - this.tapStart.y) > TAP_SLOP_PX
      ) {
        this.tapStart = null
      }
    }
    if (phase === 'end') {
      if (
        this.tapStart &&
        first &&
        !second &&
        Math.hypot(first.x - this.tapStart.x, first.y - this.tapStart.y) <= TAP_SLOP_PX
      ) {
        this.touched = Date.now()
      }
      this.tapStart = null
    }
    const { width, height } = screen
    const [a, b] = points.map(({ x, y }) => ({ x: x / width, y: y / height }))
    if (a && b) await this.answered(hid.multiTouch(phase, a.x, a.y, b.x, b.y, width, height))
    else if (a) await this.answered(hid.touch(phase, a.x, a.y, width, height, 0))
  }

  /** A native call that never answers would hold up all input after it: the phone fails. */
  private async answered(call: Promise<void>) {
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        this.fail('input', 'No answer')
        reject(new Error('No answer'))
      }, this.answerMs)
    })
    await Promise.race([call, late]).finally(() => clearTimeout(timer))
  }

  /** Characters with no key are left out: a simulator takes no paste from its keyboard. */
  private async type(hid: Hid, char: string, homes: number) {
    const key = keyFor(char)
    if (!key) return
    const early = this.touched + KEYBOARD_UP_MS - Date.now()
    if (early > 0) await wait(early)
    if (homes !== this.homes) return notDone()
    if (key.shift) await this.answered(hid.key('down', SHIFT))
    try {
      await this.answered(hid.key('down', key.usage))
      await this.answered(hid.key('up', key.usage))
    } finally {
      if (key.shift) await this.answered(hid.key('up', SHIFT))
    }
    this.keyed = Date.now()
    if (this.keyMs) await wait(this.keyMs)
  }

  private async keysLanded() {
    const early = this.keyed + KEY_LANDS_MS - Date.now()
    if (early > 0) await wait(early)
  }

  private async frame(data: Uint8Array, width: number, height: number) {
    const kind = data[HEADER - 1]
    const held = data.subarray(HEADER)
    try {
      if (kind === SETUP) this.setup = readAvcC(held)
      else if (kind === KEY || kind === DELTA) this.packet(held, kind === KEY, width, height)
    } catch (error) {
      this.fail('screen', said(error))
    }
  }

  /** `annexB` copies: the native code reuses the packet's memory. */
  private packet(data: Uint8Array, key: boolean, width: number, height: number) {
    const { setup } = this
    if (!setup) return
    if (!this.screen) {
      this.screen = { width, height }
      this.send({ is: 'screen', width, height })
    }
    if (key) {
      this.clearKeyRetry()
      const config = { codec: setup.codec, width, height }
      const whole = annexB(data, setup.parameterSets)
      this.send({ is: 'frame', frame: { kind: 'h264', key: true, data: whole, config } })
    } else {
      this.send({ is: 'frame', frame: { kind: 'h264', key: false, data: annexB(data) } })
    }
  }
}
