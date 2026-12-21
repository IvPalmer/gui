import type { DeviceFrame, DeviceInput } from '../../shared/device'

/** What the driver (iphone.ts) tells its helper process (iphone-helper.ts). */
export type ToHelper =
  /** Once, when the simulator has booted */
  | { do: 'start'; udid: string }
  | { do: 'input'; input: HelperInput }
  /** Home was pressed: the keys not sent yet aren't for what's there now. */
  | { do: 'dropKeys' }
  /** Asks to be told once the input so far is done */
  | { do: 'settle'; id: number }
  | { do: 'refresh' }
  | { do: 'screenshot'; id: number }
  /** The accessibility tree of what's on the screen (a native app's views, native-ios.ts) */
  | { do: 'describe'; id: number }

export type HelperInput = Extract<DeviceInput, { kind: 'touch' | 'text' }>

/** What the helper tells the driver. */
export type FromHelper =
  /** Xcode's frameworks and the native code loaded. */
  | { is: 'loaded' }
  /** The screen's size in device pixels, before the first frame */
  | { is: 'screen'; width: number; height: number }
  /** It can be touched and typed on. */
  | { is: 'ready' }
  /** `ok`: all of the input since the one before it reached the phone */
  | { is: 'settled'; id: number; ok: boolean }
  | { is: 'frame'; frame: Extract<DeviceFrame, { kind: 'h264' }> }
  | { is: 'picture'; id: number; png: Uint8Array | null }
  /** serve-sim's accessibility JSON; null when the phone couldn't say */
  | { is: 'described'; id: number; json: string | null }
  /** It can't go on: `detail` is for the log. */
  | { is: 'failed'; stage: 'load' | 'screen' | 'input'; detail: string }
