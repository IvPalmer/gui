import type {
  DeviceFrame,
  DeviceInput,
  DeviceProblem,
  DeviceReason,
  DeviceState,
  RunningDevice,
} from '../../shared/device'

/** The simulator or emulator backing a driver once claimed, when one exists. */
export interface DeviceIdentity {
  name: string
  udid: string
}

/** An app for a phone, unpacked on this machine. */
export interface PhoneApp {
  /** Its bundle id */
  id: string
  version: string
  path: string
  /** For the user, when it's for a newer iOS than the phone has */
  refused: string
}

/** What a driver tells its session, from `start` until `dispose`. */
export interface DeviceEvents {
  frame(frame: DeviceFrame): void
  /** Starting with a name, running (once input reaches it too), or failed since it ran */
  state(state: Extract<DeviceState, { status: 'starting' }> | RunningDevice | DeviceProblem): void
}

/**
 * One phone, for one session: checked, started, used and disposed once. A session that fails
 * is disposed, and trying again makes a new driver.
 *
 * Frames and input go through the main process. A driver that talks to a helper must not let
 * a renderer connect to it: a page in the web preview could reach the same loopback port.
 */
export interface DeviceDriver {
  /** What's missing on this machine; `off` when nothing is. */
  check(): Promise<Extract<DeviceState, { status: 'off' }> | DeviceProblem>
  /**
   * Boots the phone and streams its screen. Reports running before it resolves; rejects with
   * a DeviceError when it can't. `dispose` while it's under way ends it.
   */
  start(on: DeviceEvents): Promise<void>
  /** What the phone itself is called, as an app on it is told; null until it's known. */
  named(): string | null
  /** Opens a page in the phone's browser: an address on this machine. */
  open(url: string): Promise<void>
  /** Starts an app afresh with `args`, installed first if the phone has no such version. */
  launch(app: PhoneApp, args: readonly string[]): Promise<void>
  /** Never throws: input a phone can't take is dropped. */
  input(event: DeviceInput): void
  /** Settles once the input so far has reached the phone; rejects when that fails or takes too long. */
  settled(): Promise<void>
  /** What in `text` the phone's keyboard has no keys for, each once; `input` leaves it out. */
  untypeable(text: string): string[]
  /** The screen now, as a PNG. */
  screenshot(): Promise<Uint8Array>
  /** Sends a whole picture soon (a JPEG, or an H.264 key frame): someone started watching. */
  refresh(): void
  /** The accessibility tree of the screen as JSON (an iPhone's, through serve-sim); null when unread. */
  describe?(): Promise<string | null>
  /** The simulator's name and UDID once claimed, or null. */
  identity?(): DeviceIdentity | null
  /**
   * Ends everything it started; settles once that has exited. May be called at any time. At
   * quit nothing waits for it: kill helpers at once, before anything it awaits.
   */
  dispose(): Promise<void>
}

/** A driver's failure, with the reason the user's card and usage data go by. */
export class DeviceError extends Error {
  constructor(
    readonly reason: DeviceReason,
    message: string,
  ) {
    super(message)
  }
}
