import { app } from 'electron'
import type { DeviceFrame, DeviceInput, DeviceReason } from '../../shared/device'
import { type DeviceDriver, DeviceError, type DeviceEvents, type PhoneApp } from './driver'
import { untypeable } from './iphone-input'
import { type Helper, type Keeper, keepBooted, startHelper } from './iphone-process'
import type { FromHelper, ToHelper } from './iphone-protocol'
import { iPhoneProblem, type Machine, neverHadIPhones } from './iphone-setup'
import { bundleOf, type Claim, type Run, run, Simulators, XCRUN } from './simulators'

/** What the driver runs; the tests give their own. */
export interface IPhoneTools {
  run: Run
  simulators: Simulators
  keep(udid: string): Keeper
  helper(hear: (message: FromHelper) => void): Helper | null
  /** The simulator's first process, gone once it shuts down; null when it isn't found. */
  rootPid(udid: string): Promise<number | null>
  /** How long Safari has to itself the first time it ever starts */
  firstMs: number
  /** How long a booted phone has to show its screen and take touches */
  screenMs: number
  /** How often a running phone is looked at */
  tickMs: number
}

const BOOT_MS = 120_000
/** Longer than the helper tries for the screen, then for touches: a minute each. */
const SCREEN_MS = 130_000
const LOAD_MS = 20_000
const PICTURE_MS = 10_000
/** Enough to type MAX_DEVICE_TEXT. */
const SETTLE_MS = 60_000
/** A phone just booted, the first time above all, opens nothing for a while. */
const OPEN_MS = 180_000
const OPEN_RETRY_MS = 1000
/** What simctl's install says of an app for a newer iOS: trying again won't help. */
const TOO_NEW = /lower than the minimum OS version/
/**
 * The first time Safari starts on a simulator it reloads itself moments later, and a page it
 * had just begun to load is lost: it sits loading for good. So it starts first, then opens.
 */
const FIRST_MS = 5000
/** An idle screen still sends 5 frames a second. Looks, not time: a Mac asleep sends none. */
const MAX_SILENT_TICKS = 8

const UNSUPPORTED = 'Gui can’t show the iPhone with this version of Xcode yet.'
const SLOW_SCREEN = 'The iPhone took too long to show its screen. Try again.'
const UNTOUCHABLE = 'The iPhone stopped taking touches and typing. Try again.'
const STOPPED = 'The iPhone’s screen stopped coming. Try again.'

let real: IPhoneTools | null = null
function realTools(): IPhoneTools {
  real ??= {
    run,
    // Tests and development copies never touch the installed app's, nor one test's the others'.
    simulators: new Simulators(
      app.isPackaged ? 'Gui iPhone' : (process.env.GUI_E2E_IPHONES ?? 'Gui Dev iPhone'),
      run,
    ),
    keep: keepBooted,
    helper: startHelper,
    rootPid: async (udid) => {
      const found = await run('/usr/bin/pgrep', ['-f', `^launchd_sim .*${udid}`]).catch(() => '')
      return Number.parseInt(found, 10) || null
    },
    firstMs: FIRST_MS,
    screenMs: SCREEN_MS,
    tickMs: 1000,
  }
  return real
}

/** Erases Gui's iPhones, which every project's phones share; one in use keeps what it has. */
export async function eraseIPhones(
  { run, simulators }: Pick<IPhoneTools, 'run' | 'simulators'> = realTools(),
  machine?: Machine,
  folder?: string,
) {
  const { signal } = new AbortController()
  const problem = await iPhoneProblem(run, simulators, async () => true, signal, machine)
  if (problem && neverHadIPhones(problem)) return
  // With no iOS to run, what's left of one that had it can still go.
  if (problem && problem.reason !== 'no_runtime') {
    // An Xcode that isn't ready is nothing to someone who never had a phone here.
    if (!(await simulators.onDisk(folder))) return
    throw new Error(problem.message)
  }
  await simulators.erase()
}

/** The native code loaded once in this run of Gui: Xcode's part of it doesn't go away. */
let loadedOnce = false
/** Tests only */
export const forgetLoaded = () => {
  loadedOnce = false
}

/**
 * An iPhone simulator with no window, its screen read and touched through a helper process
 * (iphone-helper.ts). Frames: the helper encodes H.264 and posts each packet to this process,
 * which passes it on; nothing listens on a port. Portrait only for now.
 */
export class IPhone implements DeviceDriver {
  private on: DeviceEvents | null = null
  private claim: Claim | null = null
  private claiming: Promise<unknown> = Promise.resolve()
  private keeper: Keeper | null = null
  private helper: Helper | null = null
  private timer: NodeJS.Timeout | null = null
  private screen: { width: number; height: number } | null = null
  /** Touches and keys reach it. */
  private ready = false
  private running = false
  private failed = false
  private disposed: Promise<void> | null = null
  private silent = 0
  /** What the helper was asked and hasn't answered */
  private asks = 0
  private readonly wanted = new Map<number, (answer: unknown) => void>()
  /** Whether Home, if it was pressed, worked */
  private home: Promise<boolean> = Promise.resolve(true)
  private readonly ended = new AbortController()
  /** Rejects when the phone breaks, or is disposed, before it runs. */
  private broke!: (error: DeviceError) => void
  private readonly broken = new Promise<never>((_resolve, reject) => {
    this.broke = reject
  })

  private firstFrame!: () => void
  private readonly drawn = new Promise<void>((resolve) => {
    this.firstFrame = resolve
  })
  private loaded!: (loads: boolean) => void
  private readonly loads = new Promise<boolean>((resolve) => {
    this.loaded = resolve
  })

  constructor(private readonly tools: IPhoneTools = realTools()) {
    this.broken.catch(() => undefined)
  }

  async check() {
    const { run, simulators } = this.tools
    const { signal } = this.ended
    const missing = await iPhoneProblem(run, simulators, () => this.helperLoads(), signal)
    return missing ?? ({ status: 'off' } as const)
  }

  async start(on: DeviceEvents) {
    this.on = on
    const { simulators, keep, rootPid, screenMs, tickMs } = this.tools
    const claiming = simulators.claim(this.ended.signal)
    // Disposed meanwhile, `dispose` lets it go.
    this.claiming = claiming.then((claim) => {
      this.claim = claim
    })
    this.claiming.catch(() => undefined)
    const claim = await this.unlessBroken(claiming)
    on.state({ status: 'starting', name: claim.model })
    const helper = this.startHelper()
    if (!helper) throw new DeviceError('helper_missing', UNSUPPORTED)
    const keeper = keep(claim.udid)
    this.keeper = keeper
    void keeper.over.then(() => this.fail('boot_failed', 'The iPhone simulator stopped.'))
    await this.unlessBroken(keeper.booted, BOOT_MS, 'boot_failed')
    const pid = await this.unlessBroken(rootPid(claim.udid))
    // Shut down from elsewhere, its stream would only go quiet; and booted again, show a
    // screen no touch reaches. Both end its first process.
    this.timer = setInterval(() => this.look(pid), tickMs)
    helper.send({ do: 'start', udid: claim.udid })
    await this.unlessBroken(this.drawn, screenMs, 'stream_failed')
  }

  named() {
    return this.claim?.name ?? null
  }

  open(url: string) {
    return this.untilTaken(async (claim, simctl) => {
      if (claim.isNew) {
        await simctl('launch', claim.udid, 'com.apple.mobilesafari')
        await new Promise((resolve) => setTimeout(resolve, this.tools.firstMs))
      }
      await simctl('openurl', claim.udid, url)
      if (claim.isNew) await claim.opened()
      claim.isNew = false
    })
  }

  launch({ id, version, path, refused }: PhoneApp, args: readonly string[]) {
    return this.untilTaken(async ({ udid }, simctl) => {
      const installed = await simctl('get_app_container', udid, id).catch(() => null)
      if (!installed || (await bundleOf(this.tools.run, installed.trim()))?.version !== version) {
        await simctl('install', udid, path).catch((error: unknown) => {
          if (!(error instanceof Error && TOO_NEW.test(error.message))) throw error
          console.error('[gui] iPhone didn’t install the app', error)
          throw new DeviceError('open_failed', refused)
        })
      }
      await simctl('launch', '--terminate-running-process', udid, id, ...args)
    })
  }

  /** Tries until the phone does it: one just booted may not, yet. */
  private async untilTaken(
    act: (claim: Claim, simctl: (...args: string[]) => Promise<string>) => Promise<void>,
  ) {
    const { signal } = this.ended
    const until = Date.now() + OPEN_MS
    while (!signal.aborted && this.claim) {
      try {
        return await act(this.claim, (...args) =>
          this.tools.run(XCRUN, ['simctl', ...args], { signal, timeout: OPEN_MS }),
        )
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof DeviceError) throw error
        if (Date.now() > until) {
          console.error('[gui] iPhone couldn’t open the app', error)
          throw new DeviceError('open_failed', 'The iPhone couldn’t open the app. Try again.')
        }
        await new Promise((resolve) => setTimeout(resolve, OPEN_RETRY_MS))
      }
    }
  }

  input(event: DeviceInput) {
    if (!this.running || this.disposed) return
    if (event.kind === 'touch' || event.kind === 'text') {
      this.helper?.send({ do: 'input', input: event })
    } else if (event.kind === 'key' && event.key === 'home' && this.claim) {
      this.helper?.send({ do: 'dropKeys' })
      const args = ['simctl', 'launch', this.claim.udid, 'com.apple.springboard']
      const { signal } = this.ended
      this.home = this.tools.run(XCRUN, args, { signal, timeout: 30_000 }).then(
        () => true,
        (error: unknown) => {
          console.error('[gui] iPhone didn’t go home', error)
          return false
        },
      )
    }
  }

  async settled() {
    const { home } = this
    this.home = Promise.resolve(true)
    const done = await this.ask<boolean>((id) => ({ do: 'settle', id }), SETTLE_MS)
    if (!(await home) || !done)
      throw new DeviceError('other', 'The iPhone may not have taken all of that.')
  }

  untypeable(text: string) {
    return untypeable(text)
  }

  async screenshot(): Promise<Uint8Array> {
    const png = await this.ask<Uint8Array>((id) => ({ do: 'screenshot', id }), PICTURE_MS)
    if (!png) throw new DeviceError('other', 'The iPhone’s screen couldn’t be read.')
    return png
  }

  refresh() {
    if (!this.disposed) this.helper?.send({ do: 'refresh' })
  }

  /** The accessibility tree of the screen, as serve-sim gives it; null when it can't be read. */
  describe(): Promise<string | null> {
    return this.ask<string>((id) => ({ do: 'describe', id }), PICTURE_MS)
  }

  identity() {
    return this.claim ? { name: this.claim.name, udid: this.claim.udid } : null
  }

  dispose(): Promise<void> {
    if (this.disposed) return this.disposed
    const { helper, keeper, timer } = this
    // Now, before anything is awaited: at quit nothing after this runs.
    this.ended.abort()
    helper?.kill()
    keeper?.release()
    if (timer) clearInterval(timer)
    const over = Promise.all([helper?.over, keeper?.over])
    this.disposed = this.claiming
      .catch(() => undefined)
      .then(() => this.claim?.release(over))
      .then(() => over)
      .then(() => undefined)
    for (const done of this.wanted.values()) done(null)
    this.broke(new DeviceError('other', 'The iPhone was closed.'))
    return this.disposed
  }

  /** The helper's answer; null when none comes in time, or it or the phone goes. */
  private async ask<T>(message: (id: number) => ToHelper, ms: number): Promise<T | null> {
    const { helper } = this
    if (!helper || this.disposed) throw new DeviceError('other', 'The iPhone isn’t running.')
    const id = ++this.asks
    const answer = await new Promise<unknown>((resolve) => {
      const timer = setTimeout(() => resolve(null), ms)
      this.wanted.set(id, (answer) => {
        clearTimeout(timer)
        resolve(answer)
      })
      helper.send(message(id))
    })
    this.wanted.delete(id)
    return answer as T | null
  }

  /** Starts the helper, unless `check` did. */
  private startHelper(): Helper | null {
    if (this.helper) return this.helper
    const helper = this.tools.helper((message) => this.hear(message))
    this.helper = helper
    void helper?.over.then(() => {
      for (const done of this.wanted.values()) done(null)
      this.loaded(false)
      this.fail('stream_failed', STOPPED)
    })
    return helper
  }

  /** Whether the helper starts and loads its code. It stays, for the phone to use. */
  private async helperLoads(): Promise<boolean> {
    if (loadedOnce) return true
    if (!this.startHelper()) return false
    const timer = setTimeout(() => this.loaded(false), LOAD_MS)
    loadedOnce = await this.loads
    clearTimeout(timer)
    return loadedOnce
  }

  private hear(message: FromHelper) {
    if (this.disposed) return
    if (message.is === 'loaded') this.loaded(true)
    else if (message.is === 'ready') this.ready = true
    else if (message.is === 'settled') this.wanted.get(message.id)?.(message.ok)
    else if (message.is === 'screen') {
      this.screen = { width: message.width, height: message.height }
    } else if (message.is === 'picture') this.wanted.get(message.id)?.(message.png)
    else if (message.is === 'described') this.wanted.get(message.id)?.(message.json)
    else if (message.is === 'frame') this.frame(message.frame)
    else {
      console.error(`[gui] iPhone helper failed (${message.stage})`, message.detail)
      if (message.stage === 'load') this.loaded(false)
      const stuck = message.stage === 'input' && this.running
      this.fail('stream_failed', stuck ? UNTOUCHABLE : UNSUPPORTED)
    }
  }

  private frame(frame: DeviceFrame) {
    this.silent = 0
    if (this.failed) return
    if (!this.running && this.ready && this.claim && this.screen) {
      this.running = true
      this.on?.state({
        status: 'running',
        name: this.claim.model,
        screen: this.screen,
        scale: this.claim.scale,
      })
      this.firstFrame()
    }
    this.on?.frame(frame)
  }

  private look(pid: number | null) {
    if (pid !== null && !exists(pid)) {
      return this.fail('boot_failed', 'The iPhone simulator was shut down.')
    }
    if (this.running && ++this.silent > MAX_SILENT_TICKS) this.fail('stream_failed', STOPPED)
  }

  /** It can't go on: said once, to whoever waits for it to start or watches it run. */
  private fail(reason: DeviceReason, message: string) {
    if (this.failed || this.disposed) return
    this.failed = true
    if (this.running) this.on?.state({ status: 'failed', reason, message })
    this.broke(new DeviceError(reason, message))
  }

  private unlessBroken<T>(
    work: Promise<T>,
    ms?: number,
    reason: 'boot_failed' | 'stream_failed' = 'boot_failed',
  ) {
    if (!ms) return Promise.race([work, this.broken])
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<never>((_resolve, reject) => {
      const message =
        reason === 'boot_failed' ? 'The iPhone simulator took too long to boot.' : SLOW_SCREEN
      timer = setTimeout(() => reject(new DeviceError(reason, message)), ms)
    })
    return Promise.race([work, this.broken, late]).finally(() => clearTimeout(timer))
  }
}

function exists(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
