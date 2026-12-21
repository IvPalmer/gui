import { randomUUID } from 'node:crypto'
import type { DevicePoint } from '../../shared/coords'
import {
  DEVICE_NAMES,
  type DeviceInput,
  type DeviceKind,
  type DeviceProblem,
  type DeviceState,
  type RunningDevice,
} from '../../shared/device'
import type { track } from '../analytics'
import type { ProjectResources } from '../project-resources'
import { type DeviceDriver, DeviceError, type DeviceEvents, type DeviceIdentity } from './driver'
import { FramePipe, type FramePort } from './frames'
import { deviceUrl } from './url'

/** Counts a usage event (analytics.ts, which needs Electron). */
type Track = typeof track

/** The phone, to what opens the app on it. */
export interface Opening {
  /** Aborts once the phone is over. */
  signal: AbortSignal
  /**
   * The phone isn't to be seen until this opening is over: ever, if it hasn't been yet, or
   * because of `doing` (shared/device.ts).
   */
  busy(doing?: string): void
  /** The phone, once it runs; null when the app's address is another by then. */
  ready(): Promise<DeviceDriver | null>
}

/** Opens the app at `url` on a phone, afresh. */
export type OpenApp = (url: string, phone: Opening) => Promise<void>

/** In the phone's browser. */
export const openPage: OpenApp = async (url, phone) => {
  await (await phone.ready())?.open(deviceUrl(url))
}

/**
 * One phone in one project's opening: started once, over when it's disposed or it fails.
 * Choosing the phone again makes a new one (`showDevice`).
 */
export class DeviceSession {
  readonly id = randomUUID()
  private current: DeviceState = { status: 'off' }
  private ended: Promise<void> | null = null
  private pipe: FramePipe | null = null
  /** The window's fingers on the screen, and where */
  private readonly fingers = new Map<number, DevicePoint>()
  /** The app's address while its server runs, and the one last opened */
  private url: string | null = null
  private opened: string | null = null
  private opening = false
  private readonly readyWaiters = new Set<(state: DeviceState) => void>()
  /** Nothing the phone needs is missing here. */
  private checked = false
  /** What the driver says it is, once it runs, and what it's called until then */
  private device: RunningDevice | null = null
  private name: string | null = null
  /** An opening keeps the phone out of sight (`Opening.busy`), and why */
  private hidden = false
  private doing: string | undefined
  /** It has been seen. */
  private seen = false
  private readonly closing = new AbortController()
  private runs!: () => void
  private readonly running = new Promise<void>((resolve) => {
    this.runs = resolve
  })

  /** `live`: the opening it belongs to still has it. `changed` is told of every state, `track` of usage. */
  constructor(
    readonly kind: DeviceKind,
    private readonly driver: DeviceDriver,
    private readonly live: () => boolean,
    private readonly changed: (state: DeviceState) => void,
    private readonly track: Track,
    private readonly open: OpenApp = openPage,
  ) {}

  get state() {
    return this.current
  }

  /** It failed, needs setting up or was disposed: nothing of it runs. */
  get over() {
    return this.ended !== null
  }

  /** The backing simulator's name and UDID while this session is live, or null. */
  get identity(): DeviceIdentity | null {
    return this.going ? (this.driver.identity?.() ?? null) : null
  }

  /** True while the phone is opening (or about to open) its current URL. */
  get openingPage() {
    return this.opening || (this.url !== null && this.opened !== this.url)
  }

  /**
   * Waits until the phone is running (and its page opened, if a URL is set), fails, needs setup,
   * is disposed, or `signal` aborts.
   */
  whenReady(signal?: AbortSignal): Promise<DeviceState> {
    const { status } = this.current
    if (status === 'failed' || status === 'needs_setup') return Promise.resolve(this.current)
    if (!this.going) return Promise.resolve(CLOSED_STATE)
    if (status === 'running' && !this.openingPage) return Promise.resolve(this.current)
    if (signal?.aborted) return Promise.resolve(CLOSED_STATE)
    return new Promise<DeviceState>((resolve) => {
      const finish = (state: DeviceState) => {
        this.readyWaiters.delete(finish)
        signal?.removeEventListener('abort', onAbort)
        resolve(state)
      }
      const onAbort = () => finish(CLOSED_STATE)
      this.readyWaiters.add(finish)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  async start() {
    this.set({ status: 'checking' })
    try {
      const check = await this.driver.check()
      if (!this.going) return
      if (check.status !== 'off') return this.fail(check)
      this.checked = true
      this.set({ status: 'starting', name: null })
      void this.openApp()
      await this.driver.start(this.events)
      // Reading it through the getter: the driver changed it meanwhile.
      if (this.going && !this.device) {
        throw new Error('The phone started without its screen')
      }
    } catch (error) {
      if (this.going) this.fail(problem(error))
    }
  }

  /** The app's address; null while its server isn't running, so a restarted one opens again. */
  setUrl(url: string | null) {
    this.url = url
    if (!url) this.opened = null
    void this.openApp()
  }

  /** The app again, where it starts (Reload). */
  reopen() {
    this.opened = null
    void this.openApp()
  }

  input(event: DeviceInput) {
    if (this.going && this.current.status === 'running') this.driver.input(event)
  }

  /** Input from the window that watches it, whose fingers lift when it goes. */
  windowInput(event: DeviceInput) {
    if (this.going && this.current.status === 'running' && event.kind === 'touch') {
      const { phase, pointer, at } = event
      if (phase === 'up') this.fingers.delete(pointer)
      else if (phase === 'down' || this.fingers.has(pointer)) this.fingers.set(pointer, at)
    }
    this.input(event)
  }

  /** Once the input so far has reached the phone. */
  async settled() {
    this.assertRunning()
    await this.driver.settled()
  }

  /** What in `text` the phone can't type. */
  untypeable(text: string) {
    return this.driver.untypeable(text)
  }

  async screenshot(): Promise<Uint8Array> {
    this.assertRunning()
    return this.driver.screenshot()
  }

  /** The accessibility tree of the screen as JSON; null when the phone can't say. */
  async describe(): Promise<string | null> {
    this.assertRunning()
    return (await this.driver.describe?.()) ?? null
  }

  /**
   * Sends the screen's frames to `port` (shared/device.ts), instead of the one before it. Once
   * the port closes, whoever touched the screen there can't lift their fingers: they lift.
   */
  watch(port: FramePort) {
    this.pipe?.close()
    if (!this.going) return port.close()
    this.pipe = new FramePipe(
      port,
      () => {
        if (this.going && this.current.status === 'running') this.driver.refresh()
      },
      () =>
        this.fail({
          status: 'failed',
          reason: 'stream_failed',
          message: `Gui couldn’t draw the ${DEVICE_NAMES[this.kind]}’s screen. Try again.`,
        }),
      () => this.lift(),
    )
  }

  /** Ends the phone and closes the port; settles once nothing of it runs. */
  dispose(): Promise<void> {
    if (this.ended) return this.ended
    this.pipe?.close()
    this.pipe = null
    this.closing.abort()
    this.runs()
    this.ended = this.driver
      .dispose()
      .catch((error: unknown) => console.error('[gui] device teardown failed', error))
    this.resolveWaiters(CLOSED_STATE)
    return this.ended
  }

  private assertRunning() {
    if (this.going && this.current.status === 'running') return
    throw new DeviceError('other', 'The phone isn’t running.')
  }

  private lift() {
    for (const [pointer, at] of this.fingers)
      this.windowInput({ kind: 'touch', phase: 'up', pointer, at })
  }

  private get going() {
    return !this.ended && this.live()
  }

  private readonly events: DeviceEvents = {
    frame: (frame) => {
      if (this.going) this.pipe?.send(frame)
    },
    state: (state) => {
      if (!this.going) return
      if (state.status === 'failed' || state.status === 'needs_setup') return this.fail(state)
      if (state.status === 'running') this.device = state
      else if (state.status === 'starting') this.name = state.name
      this.show()
      if (state.status === 'running') this.runs()
    },
  }

  /** The phone as it's to be seen now. */
  private show() {
    const { device, doing } = this
    if (!device || this.hidden) {
      const name = device?.name ?? this.name
      return this.set({ status: 'starting', name, ...(doing && { doing }) })
    }
    if (!this.seen) this.track('phone_preview_started', { kind: this.kind })
    this.seen = true
    this.set(device)
    // Whoever was watching it start has drawn nothing yet.
    if (this.pipe) this.driver.refresh()
    if (this.going && !this.openingPage) this.resolveWaiters(device)
  }

  /** Opens the app if the phone isn't on it; the newest address wins. */
  private async openApp() {
    if (this.opening || !this.checked) return
    this.opening = true
    try {
      while (this.going) {
        const { url } = this
        if (!url || url === this.opened) break
        this.opened = url
        await this.open(url, {
          signal: this.closing.signal,
          busy: (doing) => {
            if (!this.going || (!doing && this.seen)) return
            this.lift()
            this.hidden = true
            this.doing = doing
            this.show()
          },
          ready: async () => {
            await this.running
            return this.going && this.url === url ? this.driver : null
          },
        })
      }
      if (this.going && this.hidden) {
        this.hidden = false
        this.doing = undefined
        this.show()
      }
    } catch (error) {
      if (this.going) {
        this.fail(problem(error, 'open_failed', 'The phone couldn’t open the app.'))
      }
    } finally {
      this.opening = false
      if (!this.going) {
        this.resolveWaiters(CLOSED_STATE)
      } else if (this.current.status === 'running' && !this.openingPage) {
        this.resolveWaiters(this.current)
      }
    }
  }

  private fail(state: DeviceProblem) {
    if (!this.going) return
    this.set(state)
    void this.dispose()
  }

  private set(state: DeviceState) {
    if (!this.going) return
    this.count(state)
    this.current = state
    this.changed(state)
    if (state.status === 'failed' || state.status === 'needs_setup') {
      this.resolveWaiters(state)
    }
  }

  private resolveWaiters(state: DeviceState) {
    const waiters = [...this.readyWaiters]
    this.readyWaiters.clear()
    for (const done of waiters) done(state)
  }

  /** Counts how it failed. */
  private count(state: DeviceState) {
    const { kind } = this
    if (state.status === 'failed' || state.status === 'needs_setup') {
      this.track('phone_preview_failed', { kind, reason: state.reason })
    }
  }
}

const CLOSED_STATE: DeviceProblem = {
  status: 'failed',
  reason: 'other',
  message: 'The phone was closed.',
}

function problem(
  error: unknown,
  reason: DeviceProblem['reason'] = 'other',
  message = 'The phone couldn’t start.',
): DeviceProblem {
  if (error instanceof DeviceError) {
    return { status: 'failed', reason: error.reason, message: error.message }
  }
  // A driver's own errors aren't for the user, nor for usage data.
  console.error('[gui] device failed', error)
  return { status: 'failed', reason, message }
}

/**
 * Puts a phone in an opening, in place of the one before it. `changed` hears only while it's
 * still this opening's phone.
 */
export function showDevice(
  resources: ProjectResources,
  kind: DeviceKind,
  driver: DeviceDriver,
  changed: (state: DeviceState, session: DeviceSession) => void,
  track: Track,
  open?: OpenApp,
): DeviceSession {
  resources.closeDevice()
  const { generation } = resources
  const session: DeviceSession = new DeviceSession(
    kind,
    driver,
    () => resources.stillCurrent(generation) && resources.device === session,
    (state) => changed(state, session),
    track,
    open,
  )
  resources.device = session
  void session.start()
  return session
}
