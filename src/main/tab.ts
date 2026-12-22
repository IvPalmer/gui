import { randomUUID } from 'node:crypto'
import { type FSWatcher, watch } from 'node:fs'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join, posix } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  app,
  ClipboardItem,
  clipboard,
  dialog,
  type Event,
  type Input,
  type MenuItemConstructorOptions,
  type MessageBoxOptions,
  nativeImage,
  screen,
  shell,
  type WebContents,
  WebContentsView,
  type WebFrameMain,
} from 'electron'
import {
  BOARD_MANIFEST,
  type BoardCamera,
  exportPaths,
  exportScale,
  FRAME_PRESETS,
  FRAMES_DIR,
  type FramePreset,
  frameId,
  isFrameId,
  parseManifest,
} from '../shared/board'
import { MAX_FEEDBACK_WAITERS, MAX_REMOTE_PICKS, normalizePickNote } from '../shared/bounded'
import {
  type DevicePoint,
  type DeviceRect,
  deviceRect,
  deviceRectFromPoints,
  onScreenRect,
  pointFromDevice,
  pointsFromDevice,
  viewPointFrom,
  viewRectFrom,
} from '../shared/coords'
import {
  DEVICE_KINDS,
  DEVICE_NAMES,
  type DeviceInput,
  type DeviceState,
  type PreviewTarget,
} from '../shared/device'
import type { FindResult } from '../shared/find'
import {
  type ChatMenuChoice,
  Events,
  type FrameArrangement,
  type GuidePointerPhase,
} from '../shared/ipc'
import { placeFrame, RULER_SIZE } from '../shared/layout'
import { REVEAL_IN_FILES, THIS_COMPUTER, YOUR_COMPUTER } from '../shared/platform'
import { PreviewText } from '../shared/preview-text'
import { SHORTCUTS } from '../shared/shortcuts'
import type { GuiSound } from '../shared/sounds'
import { replyRunning } from '../shared/stop-question'
import type { TooltipRequest } from '../shared/tooltip'
import {
  type AgentId,
  agentName,
  type CanvasCommit,
  type ChatForm,
  type ChatGrab,
  type ChatSnapshot,
  type ComparisonSide,
  customSize,
  type DevServerState,
  type DrawerState,
  type DrawerTab,
  drawerNeighbor,
  frameViewport,
  type ImageAttachment,
  isCustomViewport,
  isRegion,
  isTerminalId,
  type MorphKind,
  type NodeSetup,
  type PageCommentOptions,
  type PanelEdge,
  type PhonePicks,
  type Picked,
  type Point,
  type PreviewState,
  type ProjectInfo,
  type ProjectSetup,
  primaryPick,
  type RecentBoard,
  type RecentProject,
  type Rect,
  type RegionContext,
  type RemotePreviewState,
  type SentImage,
  type SetupConsent,
  type StartCommandInput,
  type TabKind,
  type TabStatus,
  type TerminalId,
  type Turn,
  type UnsentPart,
  type UpdateOffer,
  type VariationAction,
  type Viewport,
  type ViewportFrame,
  type ViewportPreset,
  viewportSpec,
  type WorkspaceApp,
} from '../shared/types'
import type { VoiceAction, VoiceCaptureFailure } from '../shared/voice'
import { QUESTION_KIND } from './agent-protocol'
import { agentHealth } from './agent-status'
import { AgentViewport, viewportForWidth } from './agent-viewport'
import { declaresOwnPermissions } from './agents'
import { track } from './analytics'
import type { AppStartFailure } from './analytics-queue'
import { isAutoApprove, setAutoApprove as saveAutoApprove } from './auto-approve'
import { boardIdOf, canvasId, listBoards, viewFile, writeManifest } from './board'
import { copyFrames, pastedFrames } from './board-clipboard'
import { BoardSession } from './board-session'
import { createBoardTools } from './board-tool-workflow'
import { branchStatus } from './branch'
import { CanvasGit, type CommitOutcome, commitMessage } from './canvas-git'
import { mergeLayout, nextFrameName, sameLayout } from './canvas-layout'
import { availableModels, type BoardLayout, ChatController } from './chat'
import { discardChatImages, saveChatImages } from './chat-image-assets'
import { listedModels, modelsUnder, offersChoice, pickerFields } from './chat-models'
import { Checkpoints } from './checkpoints'
import { openExternal } from './desktop-open'
import { DevServer } from './dev-server'
import { type DeveloperToolsStatus, developerTools } from './developer-tools'
import { openExpoApp } from './device/expo'
import { ExpoViews } from './device/expo-views'
import type { FramePort } from './device/frames'
import { createDriver, deviceUnavailable } from './device/registry'
import { type DeviceSession, type OpenApp, openPage, showDevice } from './device/session'
import { ExternalOpens, USER_GESTURES } from './external-opens'
import { Guides } from './guides'
import {
  chatReferences,
  claimHistoryFile,
  listArchived,
  loadHistory,
  releaseHistoryFile,
  removeArchived,
  renameArchived,
  retireHistoryFile,
} from './history'
import { DWELL_MS } from './input-pace'
import { Inspector } from './inspector'
import { recordInstall } from './install-state'
import { crashFailure, loadFailure } from './load-failure'
import { describeTurns } from './mcp-app-tools'
import { startMcpServer } from './mcp-server'
import { NativeViews, openNativeApp } from './native-ios'
import { NODE } from './node-paths'
import { nodeRuntime } from './node-runtime'
import { nodeRanges, nodeVersionIn, oldestAllowed, wantsGuiNode } from './node-version'
import { deliverFeedbackCallback, type FeedbackCallback } from './outside-feedback'
import type { OutsideTarget } from './outside-mcp'
import type { RemoteOpenSpec } from './outside-open'
import { prefersReducedMotion } from './panel-flight'
import type { ShownPhone } from './phone-tools'
import { dedupeElementPick, FeedbackTracker, mergeSubmittedPicks } from './pick-selection'
import { type NumberedOutline, type Outlined, Picker } from './picker'
import { popupMenu } from './popup-menu'
import { getPrefs, recordRecentModel, saveAgentSetting, savePreviewTarget, setPrefs } from './prefs'
import { switchPreviewDevice } from './preview-device'
import type { AgentPointer } from './preview-interactions'
import { PreviewMorph } from './preview-morph'
import { PreviewPresence } from './preview-presence'
import { PreviewTools, SETTLE_MS } from './preview-tools'
import { Problems } from './problems'
import { detectProject, startFramework } from './project'
import { retireProject, waitForRetiredProject } from './project-handoff'
import { ProjectResources } from './project-resources'
import type { PromptBoard, PromptGuides, PromptViewport } from './prompt'
import { addRecent, loadRecent, recentSoFar, withChats } from './recent'
import { type CursorFrame, CursorTrack } from './recording-cursor'
import { RecordingTrace } from './recording-trace'
import { Recordings } from './recordings'
import { isAllowedAppUrl } from './remote-url'
import { guardAppContents, loadRenderer, PRELOAD, PREVIEW_PRELOAD } from './renderer'
import {
  createEnvFile,
  detectEnv,
  detectSetup,
  envFile,
  type InstallTarget,
  installCommand,
  installsNeeded,
  installTargets,
  missingPackageManager,
  packageManagerOf,
  recordInstalled,
  settleSetup,
} from './setup'
import { getShellEnv } from './shell-env'
import {
  MAX_START_COMMAND,
  resolveProject,
  saveStartCommand,
  validateStartCommand,
  validateStartCommandUrl,
} from './start-commands'
import {
  agreedScripts,
  type CurrentScripts,
  changedInstalls,
  scriptsOf,
  startChanged,
} from './start-scripts'
import { reloadsItself, StartWatch, startDirs, startSignature } from './start-watch'
import { describeServer, logTail, startupFailure, startupReport } from './startup'
import { PREVIEW_PARTITION, REMOTE_PREVIEW_PARTITION } from './storage'
import { ChatPanel, type ChatPanelOwner } from './tab-chat-panel'
import {
  appRoot,
  chatImage,
  cropScreen,
  frameError,
  inCanvas,
  isAllowedPreviewFrameUrl,
  needsNode,
  originOf,
  previewFrame,
  resolveBoardFrameFile,
  resolveEditableSource,
  screenshotName,
  shownTools,
} from './tab-helpers'
import type { TabHost, TabState } from './tab-host'
import { Terminals } from './terminals'
import { collapseText, rewriteText } from './text-edit'
import { openAsText } from './text-editor'
import { thumbnail } from './thumbnail'
import { hideWindowTooltip, windowTooltip } from './tooltip'
import {
  agreeTo,
  askToTrust,
  isTrusted,
  promptName,
  promptText,
  recordTrustedScripts,
  type TrustedScripts,
  trust,
  trustedScripts,
} from './trust'
import { currentOffer, updateOffer } from './updates'
import { Variations } from './variations'
import { placePreview, ViewportEmulation, type Zoom, zoomed } from './viewport'
import { onVoiceAvailability, sendCapture, sendSpoken, VoiceMode, voiceUnavailable } from './voice'
import { recordTestSound, WaitingNotice } from './waiting-notice'
import { isPublicWebsite, LOCAL_ADDRESS } from './web-session'
import { Website, type WebsiteHooks } from './website'
import { focusWindow, showWindow } from './window-presentation'

export type { TabHost, TabState } from './tab-host'

/** How a project or canvas opens in a tab. */
export interface OpeningOptions {
  /** Without a chat until the user shows it: an agent outside Gui opened it (outside-open.ts) */
  holdChat?: boolean
}

/** Wait for hot reload to apply before re-finding the element a turn edited. */
const REHIGHLIGHT_DELAY_MS = 900
/** The id a pick goes by in the overlay while it's read, before it has its own */
const PENDING_PICK = 'pending'
/** Dropped picks kept to come back with their markers (`droppedPicks`) */
const MAX_DROPPED_PICKS = 50
/** How long dev_server_restart waits for the app; agents give up on a tool call after about a minute. */
const AGENT_START_WAIT_MS = 45_000
/** The walkthrough's last step stays this long after the agent's turn ends */
const GUIDE_LINGER_MS = 5000
/** A pointer without a caption stays briefly after the turn, long enough for a key badge */
const POINTER_LINGER_MS = 1200
/** The picture of a stopped app's page (`stillPreview`): wide enough for a 2× canvas, light */
const STILL_WIDTH = 1600
const STILL_QUALITY = 70
/**
 * The longest the stopped status waits on that picture (`heldExit`): a page that can't be
 * pictured by then goes without one, and the card shows anyway.
 */
const STILL_CAPTURE_MS = 500
/** How long the page has to answer Design mode's double-click with the text it'll edit */
const TEXT_EDIT_ASK_MS = 2000
/** The longest an agent's width check waits for the preview to resize into its viewport */
const MORPH_WAIT_MS = 2000
/** How much of the dev server's output the agent's dev server tools return */
const AGENT_LOG_LINES = 60
/** A package.json being written fires several changes; look once they've settled. */
const APP_CHECK_DELAY_MS = 500
/** Frames export at this device scale factor: as sharp as on a Retina display. */
const FRAME_EXPORT_SCALE = 2
type FrameExport = { kind: 'png'; scale: 1 | 2 | 3 } | { kind: 'pdf' }
const DEFAULT_EXPORT: FrameExport = { kind: 'png', scale: FRAME_EXPORT_SCALE }
/** 1× and 3× files carry their scale so they don't overwrite the 2× one. */
const exportSuffix = (format: FrameExport) =>
  format.kind === 'png' && format.scale !== FRAME_EXPORT_SCALE ? `@${format.scale}x` : ''
const exportBytes = async (board: BoardSession, id: string, format: FrameExport) => {
  if (format.kind === 'pdf') return board.pdf(id)
  const frame = board.frame(id)
  const scale = frame ? exportScale(frame.width, frame.height, format.scale) : format.scale
  return (await board.screenshot(id, scale)).toPNG()
}
/**
 * A frame's page that hasn't committed (stuck behind a page that hung) or still hasn't loaded
 * this long after it was opened is checked: if its process doesn't answer, Gui stops it.
 */
const FRAME_LOAD_CHECK_MS = 4000
/** How long a frame's page has to answer that check */
const FRAME_ANSWER_MS = 1500
/** Undoing a turn waits up to this long for the board to take in the pages it put back. */
const BOARD_SETTLE_MS = 3000
/** A press that selected a frame, then a second one opening it: one double-click. */
const OPEN_GESTURE_MS = 600
/** What a frame that kept the preview busy shows once Gui stopped it. */
const HUNG_FRAME = {
  message:
    'This frame stopped responding (a script in it may loop forever), so Gui stopped it. Go back to the canvas to open another.',
  detail: "The frame's page didn't answer, and its process was ended.",
}
/**
 * Whether Esc in the window's chrome is free to go back to the board: nothing there is being
 * typed in, and no menu or dialog of its own (which Esc closes) is open. Gui's own world.
 */
const CHROME_ESC_FREE = `(() => {
  if (document.querySelector('dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return false
  const el = document.activeElement
  if (!el || el === document.body) return true
  return !(el.isContentEditable || el.closest('input, textarea, select, [contenteditable]'))
})()`
/** What the setup card shows to agree to, before main gives it an id */
type ShownConsent = Omit<SetupConsent, 'id'>
/** One agreement covers the agent too: the card says so under what runs. */
const AGENT_TOO = `Your agent will work in this folder too. It loads the project's own agent settings (like .claude/settings.json), which can run commands on ${YOUR_COMPUTER}. Only start projects you trust.`
/** A project trusted to run a start command set in Gui, and nothing of its own yet */
const NOTHING_AGREED: TrustedScripts = { starts: {}, installs: null }
/** The package.json a script is in, as the trust prompt names it: the app's folder's or the root's. */
const packageFile = (appDir: string | null) =>
  appDir ? `${promptName(appDir)}/package.json` : 'package.json'
/** An install that runs longer than this is stuck (a prompt, a hung download): Gui stops it. */
const INSTALL_TIMEOUT_MS = 20 * 60_000
/** At most this many automatic restarts in AUTO_RESTART_WINDOW_MS, so a loop can't run on. */
const MAX_AUTO_RESTARTS = 3
const AUTO_RESTART_WINDOW_MS = 60_000

type ScreenshotAction = 'copy' | 'copy-full-page' | 'save' | 'attach'
type ScreenshotResult = 'copied' | 'saved' | 'attached'

let lastTabId = 0

/** The preview of the web page, with no phone. */
const WEB_TARGET = {
  target: 'web',
  device: { status: 'off' },
  deviceSession: null,
} as const satisfies Partial<PreviewState>

const NO_PHONE_PICKS: PhonePicks = { picked: [], busy: false }

/** To a point: a view is measured in fractions of one, its picture in whole pixels. */
const sameRect = (a: Rect, b: Rect) =>
  (['x', 'y', 'width', 'height'] as const).every((key) => Math.abs(a[key] - b[key]) <= 1)

/** Why nothing was picked, as the chat says it. */
class NotPicked extends Error {}

/** The app's address, once its server is up and until it isn't. */
const runningUrl = ({ status, url }: DevServerState) => (status === 'running' ? url : null)

const idleDevServer = (): DevServerState => ({
  status: 'idle',
  command: null,
  url: null,
  exitCode: null,
  lastLine: '',
  errorLine: '',
  slow: false,
  cameUp: false,
})

const closedDrawer = (): DrawerState => ({ open: false, tab: null, terminals: [] })

/** A canvas as the tab's project: its folder and name, and nothing to run. */
const boardProject = (root: string, name: string): ProjectInfo => ({
  root,
  name,
  packageManager: 'npm',
  devCommand: null,
  devScript: null,
  appDir: null,
  custom: null,
  productionScript: null,
  expo: null,
  native: null,
})

/** Bounded wait for an initial remote preview load so unreachable servers don't hang MCP calls. */
const REMOTE_OPEN_WAIT_MS = 5_000
/** How long submitted Design-mode feedback stays queued if an agent re-arms `gui_wait_for_feedback`. */
const PENDING_FEEDBACK_TTL_MS = 60_000

/**
 * A remote preview tab as the tab's project: its origin key and display name, nothing local.
 */
const remoteProject = (origin: string, name: string): ProjectInfo => ({
  root: origin,
  name,
  packageManager: 'npm',
  devCommand: null,
  devScript: null,
  appDir: null,
  custom: null,
  productionScript: null,
  expo: null,
  native: null,
})

/**
 * A canvas's `canvas.json` in undo and redo (chat.ts `BoardLayout`): read
 * at each checkpoint, merged onto the board as it is (`mergeLayout`), and written once the
 * board has taken in the pages the restore put back, so its own sync can't write over it.
 */
function boardLayout(
  board: BoardSession,
  checkpoints: Checkpoints,
  current: () => boolean,
): BoardLayout {
  const at = async (sha: string) => {
    const text = await checkpoints.read(sha, BOARD_MANIFEST)
    return text === null ? null : parseManifest(text, board.name)
  }
  return {
    path: BOARD_MANIFEST,
    changed: async (from, to) => !sameLayout(...(await Promise.all([at(from), at(to)]))),
    restore: async (from, to) => {
      const [before, after] = await Promise.all([at(from), at(to)])
      if (!after || !current()) return
      await boardSettled(board)
      if (!current()) return
      // Pending moves and pans land first, so they're in `now` rather than written over it.
      await board.save()
      const text = await readFile(join(board.root, BOARD_MANIFEST), 'utf8').catch(() => null)
      const now = {
        ...parseManifest(text, board.name),
        name: board.name,
        frames: [...board.frames],
        sections: [...board.sections],
      }
      const merged = mergeLayout(now, before ?? { ...now, frames: [], sections: [] }, after)
      if (!sameLayout(merged, now) && current()) await writeManifest(board.root, merged)
    },
  }
}

/**
 * Resolves once the board's frames are the pages in its folder (a restore just removed or put
 * some back, which it takes in a moment later), or after BOARD_SETTLE_MS.
 */
async function boardSettled(board: BoardSession) {
  const pages = async () => {
    const files = await readdir(join(board.root, FRAMES_DIR)).catch(() => [] as string[])
    return files.flatMap((file) => {
      const id = file.endsWith('.html') ? file.slice(0, -'.html'.length) : ''
      return isFrameId(id) ? [id] : []
    })
  }
  const deadline = Date.now() + BOARD_SETTLE_MS
  while (Date.now() < deadline) {
    const want = (await pages()).sort().join()
    if (
      board.frames
        .map((frame) => frame.id)
        .sort()
        .join() === want
    )
      return
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        board.off('change', done)
        resolve()
      }
      const timer = setTimeout(done, 250)
      board.on('change', done)
    })
  }
}

/**
 * One project in a window's tab: its preview and chat views, dev server, terminals, agent,
 * inspector, preview tools and problems, plus where its chat panel sits. Only the window's
 * active tab has its views in the window; the others keep running out of sight.
 */
export class ProjectTab implements ChatPanelOwner {
  readonly id = `tab-${++lastTabId}`
  host: TabHost
  private preview: WebContentsView
  private previewPartition: string
  /** Last remote origin loaded in `preview` while on REMOTE_PREVIEW_PARTITION, even after closeProject(). */
  private lastRemoteOrigin: string | null = null
  readonly chatView: WebContentsView
  private inspector: Inspector
  /** The page at its viewport's size: a device frame's or zoomed Desktop's; none at 100%. */
  private emulation: ViewportEmulation
  /**
   * Each viewport's zoom, Desktop's at 100% and the frames (a canvas frame's own size too)
   * fitting until the user zooms.
   */
  private zooms: Partial<Record<Viewport, Zoom>> = { desktop: 1 }
  /** Resizes the live preview into a new layout, like a window being resized (preview-morph.ts). */
  readonly morph: PreviewMorph
  /** The viewport the agent's width checks show for a moment, in place of the user's */
  private readonly agentViewport: AgentViewport
  /** Whether the temporary agent viewport was started by an external MCP agent */
  private agentViewportOutside = false
  /** Whether an agent (Gui's chat or an outside MCP client) is actively using the preview */
  private readonly presence: PreviewPresence
  private readonly panel: ChatPanel
  /**
   * Where the preview is laid out, in the window: the view's bounds, except mid-morph, when
   * the view is out of sight. What picks, the chat's dodge and prompts measure against.
   */
  private placement: Rect = { x: 0, y: 0, width: 0, height: 0 }
  state: TabState
  resources = this.createProjectResources()
  /** Voice mode's comment being said at the page, from its pick until it goes (main/voice.ts) */
  private readonly voice = new VoiceMode({
    opening: () => {
      const resources = this.resources
      const generation = resources.generation
      return () => this.resources === resources && resources.stillCurrent(generation)
    },
    // In its pick's field, the pick overlay's.
    show: (field) => {
      const id = this.voicePick
      this.picker.showVoice(field && id ? { id, field } : null)
    },
    // The window's page, even once another tab is in sight: it closes the microphone too.
    capture: (capture) => {
      const { win } = this.host
      if (!win.isDestroyed()) sendCapture(win.webContents, capture)
    },
    // Where Return would send the words typed in the field.
    send: (text) =>
      sendSpoken(text, {
        mode: this.picker.fieldMode,
        comment: (words) => this.sendPageComment(words, { spoken: true }),
        note: (words) => this.noteSpoken(words),
        submit: () => this.submitPickFeedback(),
      }),
  })
  /** The pick whose field Voice mode's comment is said into; null when there's none */
  private voicePick: string | null = null
  private readonly stopVoiceAvailability = onVoiceAvailability(() =>
    this.patchPreview({ voiceUnavailable: voiceUnavailable() }),
  )

  private createProjectResources() {
    return new ProjectResources({
      release: releaseHistoryFile,
      retire: retireHistoryFile,
    })
  }

  get recordings() {
    return this.resources.recordings
  }

  get recordingSource() {
    return this.preview.webContents.mainFrame
  }

  /**
   * Traces what happens in the preview while it's recorded (recording-trace.ts), and where the
   * pointer goes (recording-cursor.ts), sent to `onCursor` as it moves for the recorder to draw.
   */
  traceRecording(onCursor: (frame: CursorFrame) => void) {
    const contents = this.preview.webContents
    const trace = new RecordingTrace(contents)
    const cursor = new CursorTrack(contents, {
      pointer: () => {
        const at = this.cursorOverPreview()
        return at && viewPointFrom(at)
      },
      size: () => ({ width: this.placement.width, height: this.placement.height }),
      scale: () => this.emulation.scale,
      locate: (x, y) => trace.locate(x, y),
      onFrame: onCursor,
    })
    const onStart = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
      if (details.isMainFrame && !details.isSameDocument) void trace.navigating()
    }
    const onLoad = () => trace.navigated(contents.getURL())
    contents.on('did-start-navigation', onStart)
    contents.on('dom-ready', onLoad)
    const detach = () => {
      if (contents.isDestroyed()) return
      contents.off('did-start-navigation', onStart)
      contents.off('dom-ready', onLoad)
    }
    return {
      finish: async (startedAt: number, durationMs: number) => {
        detach()
        const pointer = await cursor.finish(startedAt, durationMs)
        return { timeline: await trace.finish(startedAt, durationMs), cursor: pointer }
      },
      dispose: () => {
        detach()
        cursor.dispose()
        trace.dispose()
      },
    }
  }

  attachRecording(recording: import('../shared/types').RecordingAttachment) {
    if (!this.resources.chat) return
    this.sendChat(Events.recordingAttach, recording)
    focusWindow(this.panel.popoutWindow ?? this.host.win)
    this.panel.focusChat()
  }
  private readonly problems = new Problems()
  /** Picking over the preview: the overlay Gui draws it in, over the page. */
  private picker: Picker
  /** Rulers and guides over the preview (⇧R) */
  private guides: Guides
  /** The versions of an element the agent showed to flip through (docs/variations.md) */
  private variations: Variations
  /** Queued Design-mode picks on a remote preview tab (where there is no Gui chat). */
  private remoteSelection: Picked[] = []
  /** Outside agents waiting on `gui_wait_for_feedback` for this tab's current opening. */
  private readonly feedbackWaiters = new Set<{
    resolve: (picks: Picked[], cursor: number) => void
    cancel: () => void
  }>()
  /** Monotonic submission cursor, recent batch history, and recently submitted pick IDs. */
  private readonly feedbackTracker = new FeedbackTracker()
  /** Optional async feedback webhook registered via `gui_open` / `gui_open_url`. */
  private feedbackCallback: FeedbackCallback | null = null
  /** True when the current opening in this tab was created by an outside agent (`gui_open*`). */
  private openedOutside = false
  /** Auto-clear timer and sequence counter for transient remote toolbar feedback notices. */
  private feedbackNoticeTimer: NodeJS.Timeout | null = null
  private feedbackNoticeSeq = 0
  /** What's typed in the open note popover and not saved yet; Send saves it, Esc drops it. */
  private activeNoteDraft: { id: string; text: string } | null = null
  /** Pick IDs submitted just before an agent called `gui_wait_for_feedback`. */
  private pendingFeedback: { ids: Set<string>; expiresAt: number } | null = null
  /** Each picked element's node (by pick id), to outline it; an area has none. */
  private readonly pickedNodes = new Map<string, number>()
  /** Picked on the phone since selecting started, and whether one is being read */
  private readonly phonePicked = new Set<string>()
  private phonePickBusy = false
  /** Ends what's being found on the phone, once selecting ends. */
  private phonePicking = new AbortController()
  /**
   * Picks dropped lately, with their nodes, so a marker brought back into the message (⌘Z, or
   * pasted after a cut) brings its pick back (`arrangeSelection`). The newest are kept.
   */
  private readonly droppedPicks = new Map<string, { picked: Picked; node: number | undefined }>()
  /** The selection as `onSelection` last saw it */
  private shownSelection: Picked[] = []
  /** What's being read for a pick in progress, outlined meanwhile */
  private pendingPick: Outlined | null = null
  /** Picks are read one at a time, in the order the user made them. */
  private pickTail: Promise<void> = Promise.resolve()
  /** The pick the page highlights while the user isn't picking (`syncHighlight`) */
  private highlightedPick: string | null = null
  /** The pick whose chip the pointer is over in the composer */
  private hoveredPick: string | null = null
  /** Text double-clicked in the page and being edited there (`startTextEdit`) */
  private textEdit: { id: string; before: string; node: Promise<number | null> } | null = null
  /**
   * Where Design mode was just double-clicked, in the viewport's CSS pixels, for the page to
   * edit the text there (`editTextAt`): the only edit `startTextEdit` lets begin, once.
   */
  private textEditAsked: { at: Point; until: number } | null = null
  /**
   * The pick a click in Design mode just made, while a second click could still make it a
   * double-click: that edits the text instead, and the pick is dropped, the selection back to
   * what it was (`before`).
   */
  private clickPick: { before: Picked[]; dropped: boolean } | null = null
  /** The screenshot menu is open or its capture is running. */
  private screenshotting = false
  /** The app's address as a phone was last sent it */
  private phoneSent: { device: DeviceSession; url: string | null } | null = null
  disposed = false
  private opening: string | null = null
  /** Whether the local path currently opening in `opening` is a project or a canvas. */
  private openingKind: 'project' | 'canvas' | null = null
  /** Remote origin currently opening in this tab, kept separate from local `opening` paths. */
  private openingRemote: string | null = null
  /** Pending "after" capture and re-highlight of the element a finished turn edited. */
  private rehighlightTimer: NodeJS.Timeout | null = null
  /** Ends the agent's walkthrough a little after its turn did */
  private guideEndTimer: NodeJS.Timeout | null = null
  /** This tab's opening began without a chat, so the chat was hidden (`holdChat`) */
  private chatHeldHidden = false
  /** The start screen's question for an agent outside Gui (`askToOpenFolder`) */
  private openRequest: { id: string; finish: (yes: boolean) => void } | null = null
  /** The website the agent opened in the preview, over the app (website.ts) */
  private website: Website | null = null
  private websiteOpening: Promise<Website> | null = null
  /** Bumped as a website closes: one still opening then closes too, unseen. */
  private websiteGeneration = 0
  /**
   * The app's server quit while its page was on screen: its state (the latest, while it stays
   * stopped) is held back from the UI while the page is pictured (`stillPreview`), then goes
   * out with the picture in one change. Sent alone, the UI would draw a stopped server under a
   * page still on screen for a frame: the bar for that, then the card.
   */
  private heldExit: { state: DevServerState; generation: number } | null = null
  /**
   * Why the website closed while the agent's turn was using it (the user went back to their
   * app), for its next page tool to say once, rather than act on the app unawares.
   */
  private websiteClosedNote: string | null = null
  /** Dismisses any stale thread-finished banner once the user returns to this tab's chat. */
  private noticeSeen: (() => void) | null = null
  /** The turn last seen starting, so a new one is told from a permission card being answered */
  private runningTurn: string | null = null
  /** The message being written in the chat page, for when it has to load again (`keepUnsent`) */
  private readonly unsent: Partial<Record<UnsentPart, string>> = {}
  /**
   * The open canvas is in a git repo (canvas-git.ts): its menu offers Commit to Git. Known
   * once it's trusted and checked, as it opens and after each turn.
   */
  private canvasInRepo = false
  /**
   * The preview's current page is Chromium's error page for a load that failed. It fires
   * dom-ready like any page, which must not take the failure back.
   */
  private loadFailed = false
  /** The view that had the keyboard when the preview's page started loading (`keepKeyboard`). */
  private keyboardBeforeLoad: WebContents | null = null
  /** The user's clicks and keys in the preview, which a page needs to open a browser tab. */
  private readonly externalOpens = new ExternalOpens()
  /** The page the preview last committed (`did-navigate`), so a canvas knows which frame shows. */
  private committedUrl: string | null = null
  /**
   * A canvas frame on its way into the preview: until its page commits, what the page it
   * replaces does (a late in-page navigation) doesn't say which frame is open.
   */
  private frameLoading: string | null = null
  /** The check on a frame's page that hasn't loaded yet (`watchFrame`) */
  private frameCheck: NodeJS.Timeout | null = null
  /**
   * Gui is ending the preview's process: `hung`, a frame that stopped responding, which then
   * shows HUNG_FRAME; otherwise a hung page the open frame was stuck behind, which loads again.
   */
  private stopping: { hung: boolean } | null = null
  /** The open frame loading again after that (`stopping`): its cancelled first load isn't a failure */
  private reloadingFrame: string | null = null
  /**
   * The board's selection before the user opened a frame (double-click, Return, Open), put
   * back when they go back to the board; null when the agent opened it.
   */
  private selectionBeforeFrame: string[] | null = null
  /** The selection before the user's last board selection, and when it changed */
  private lastSelection: { ids: string[]; at: number } | null = null
  /** Frames the user adds, one after another, so each takes the next number (`boardAddFrame`) */
  private addingFrames: Promise<unknown> = Promise.resolve()
  /** Esc in the window's chrome, while this tab is the one it shows (`activate`) */
  private chromeKeys: { wc: WebContents; listener: (event: Event, input: Input) => void } | null =
    null
  /** The current highlight is that post-turn re-highlight, not a pending selection. */
  private rehighlightShown = false
  /** Bumped when a turn starts or a pick lands; a re-highlight from before must not show. */
  private rehighlightGeneration = 0
  /** The monorepo's apps, for "Switch app…"; empty outside a monorepo. */
  private apps: WorkspaceApp[] = []
  /** The dev server whose setup (consent, install, start) is in flight, so it runs once. */
  private settingUp: DevServer | null = null
  /** The dev server switching to a picked app; further picks wait for it. */
  private switchingApp: DevServer | null = null
  /** On a project with nothing to start yet (a new one): watches for its package.json. */
  private appWatcher: FSWatcher | null = null
  private appCheckTimer: NodeJS.Timeout | null = null
  /** When the agent last got the app going again itself (dev_server_restart, set_start_command) */
  private agentRestartedAt = 0
  /** Getting the app going again from the top (`retryStartup`), so it runs once at a time */
  private retrying: Promise<void> | null = null
  /**
   * The last start stopped because its package manager wasn't on the PATH: tried again when
   * the login shell's PATH arrives (`shellEnvArrived`).
   */
  private missingCommand = false
  /**
   * The agent's dev_server_restart (or set_start_command) is getting the app going: its
   * trust prompt doesn't agree on Return.
   */
  private agentStarting = 0
  /**
   * The agent's restart didn't run the project (`agentStarting`): the user said no in its
   * sheet, or the card is still waiting on them.
   */
  private agentDeclined: 'declined' | 'waiting' | null = null
  /** What the setup card asks the user to agree to now (`ProjectSetup.consent`), by its content */
  private consent: { id: string; key: string } | null = null
  /** The start (`startKey`) the user last said no to: the agent's restart doesn't ask again */
  private declinedStart: string | null = null
  /** What the app last started from (`startSignature`), to restart it only on a real change */
  private startedSignature: string | null = null
  /** Its start files changed mid-turn: restart once the turn is over. */
  private restartAfterTurn = false
  /** When Gui last restarted the app by itself, for MAX_AUTO_RESTARTS */
  private autoRestarts: number[] = []

  constructor(host: TabHost) {
    this.host = host
    this.state = {
      project: null,
      remote: null,
      devServer: idleDevServer(),
      serverErrors: 0,
      preview: {
        url: null,
        loading: false,
        canGoBack: false,
        canGoForward: false,
        error: null,
        ...WEB_TARGET,
        devices: DEVICE_KINDS.filter((kind) => !deviceUnavailable(kind)),
        viewport: 'desktop',
        frame: null,
        zoom: 1,
        selecting: false,
        voice: false,
        voiceUnavailable: voiceUnavailable(),
        phonePicks: NO_PHONE_PICKS,
        rulers: getPrefs().rulers,
        selectable: false,
        visible: false,
        still: null,
        website: null,
        agent: null,
        agentViewport: false,
      },
      agentId: getPrefs().agentId,
      chatVisible: true,
      openRequest: null,
      sidebarWidth: 0,
      sidebarSide: getPrefs().chatSidebarSide,
      drawer: closedDrawer(),
      recent: recentSoFar(),
      home: app.getPath('home'),
      agents: agentHealth.list(),
      setup: null,
      branch: null,
      developerTools: shownTools(developerTools.state),
      update: currentOffer(),
      board: null,
      recentBoards: null,
    }

    this.previewPartition = PREVIEW_PARTITION
    this.preview = this.createPreviewView(PREVIEW_PARTITION)

    this.chatView = new WebContentsView({
      webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true },
    })
    this.chatView.setBackgroundColor('#00000000')
    this.chatView.setVisible(false)

    this.inspector = new Inspector(this.preview.webContents, () => this.emulation.scale)
    this.emulation = new ViewportEmulation(this.inspector)
    this.morph = new PreviewMorph({
      window: () => this.host.win,
      send: (event) => this.send(Events.morph, event),
      layout: () => this.layout(),
      apply: ({ rect, emulation }) => {
        this.preview.setBounds(rect)
        this.emulation.set(emulation)
      },
      moving: (reduced) => {
        this.panel.slideDock(reduced)
        this.panel.flyHeld()
      },
      ended: () => {
        this.panel.landDock()
        this.panel.landFloat()
      },
    })
    this.presence = new PreviewPresence((agent) => {
      if (this.disposed) return
      this.patchPreview({ agent })
      this.host.tabChanged(this, false)
    })
    this.agentViewport = new AgentViewport({
      current: () => this.state.preview.viewport,
      show: (viewport, morph) => this.showViewport(viewport, morph),
      settle: async () => {
        await Promise.race([this.morph.settled(), sleep(MORPH_WAIT_MS)])
        await sleep(SETTLE_MS)
      },
      onChange: (shown) => {
        if (this.disposed) return
        if (shown === null) this.agentViewportOutside = false
        this.patchPreview({ agentViewport: shown !== null })
        this.syncPresenceHold()
      },
    })
    this.panel = new ChatPanel(this)
    this.picker = new Picker(this.preview.webContents, this.inspector, () => this.emulation.scale)
    this.guides = this.createGuides(this.preview, this.inspector)
    this.variations = this.createVariations(this.inspector)
    this.problems.on('change', (problems) => {
      this.resources.chat?.setProblems(problems)
      const serverErrors = problems.filter((problem) => problem.source === 'server').length
      if (serverErrors !== this.state.serverErrors) this.patch({ serverErrors })
    })
    agentHealth.on('change', this.onAgentHealth)
    nodeRuntime.on('change', this.onNodeRuntime)
    developerTools.on('change', this.onDeveloperTools)
    updateOffer.on('change', this.onUpdateReady)

    this.bindPreview()
    guardAppContents(this.chatView.webContents)
    // A reloaded chat page starts from what main tells it next.
    this.chatView.webContents.on('did-start-loading', () => {
      this.panel.clearFloatShown()
    })
    // The keyboard leaving the floating panel is the user going back to their app: once the
    // agent is done, the panel shrinks to its message box. Coming back to it holds it open.
    this.chatView.webContents.on('blur', () => this.panel.leftChat(false))
    this.chatView.webContents.on('focus', () => this.panel.cancelCollapse())
    loadRenderer(this.chatView.webContents, 'chat').catch((error) =>
      console.error('[gui] failed to load chat', error),
    )
    void loadRecent()
      .then(withChats)
      .then((recent) => this.patch({ recent }))
    void listBoards().then((recentBoards) => this.patch({ recentBoards }))
  }

  /** Creates the preview WebContentsView with ONLY the preview preload (zero window.gui). */
  private createPreviewView(partition: string, loadBlank = true): WebContentsView {
    const view = new WebContentsView({
      webPreferences: {
        preload: PREVIEW_PRELOAD,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        partition,
      },
    })
    view.setVisible(false)
    // Start from a committed blank page when idle; skip when a caller loads a URL right away
    // so Chromium doesn't swap renderers mid-commit.
    if (loadBlank) view.webContents.loadURL('about:blank').catch(() => undefined)
    return view
  }

  private createGuides(preview: WebContentsView, inspector: Inspector) {
    return new Guides(preview, {
      inspector,
      scale: () => this.emulation.scale,
      root: () => this.state.remote?.origin ?? this.state.project?.root ?? null,
      sendChrome: (channel, payload) => this.send(channel, payload),
      relayout: () => {
        this.patchPreview({ rulers: this.guides.on })
        this.layout()
      },
    })
  }

  private createVariations(inspector: Inspector) {
    return new Variations({
      inspector,
      chat: () => this.resources.chat,
      generation: () => this.resources.generation,
      stillCurrent: (generation) => this.resources.stillCurrent(generation),
      onApp: () => !this.website && this.isAllowedPreviewUrl(this.preview.webContents.getURL()),
      setShown: (shown) => {
        const chat = this.resources.chat
        const comingUp = shown !== null && !chat?.meta.variations
        chat?.setVariations(shown)
        // The row to choose with is in the chat: a set that comes up while the floating chat
        // is tucked into its bubble brings it back (while the user picks, it waits for that).
        if (comingUp && this.panel.untuck()) this.layout()
      },
      send: (text) => this.sendChatMessage(text, []),
    })
  }

  /**
   * Ensures the preview WebContentsView runs in `partition` (`PREVIEW_PARTITION` for local
   * projects/canvases, `REMOTE_PREVIEW_PARTITION` for isolated remote previews).
   * Pass `forceRecreate` when switching between remote origins so the previous origin's
   * navigation history cannot be reached via `history.back()`.
   */
  private ensurePreviewPartition(partition: string, forceRecreate = false, loadBlank = true) {
    if ((!forceRecreate && this.previewPartition === partition) || this.disposed) return
    const active = this.host.isActive(this)
    if (active) {
      const { contentView } = this.host.win
      contentView.removeChildView(this.preview)
      this.guides.unmount()
      contentView.removeChildView(this.picker.view)
    }
    this.emulation.dispose()
    this.picker.dispose()
    this.guides.dispose()
    this.inspector.dispose()
    const oldWc = this.preview.webContents
    if (!oldWc.isDestroyed()) {
      // Detach bindPreview() listeners before closing so render-process-gone / did-fail-load
      // from the retired view can never clobber the replacement preview's state.
      oldWc.removeAllListeners()
      oldWc.close({ waitForBeforeUnload: false })
    }

    this.previewPartition = partition
    if (partition !== REMOTE_PREVIEW_PARTITION) this.lastRemoteOrigin = null
    this.preview = this.createPreviewView(partition, loadBlank)
    this.inspector = new Inspector(this.preview.webContents, () => this.emulation.scale)
    this.emulation = new ViewportEmulation(this.inspector)
    this.picker = new Picker(this.preview.webContents, this.inspector, () => this.emulation.scale)
    this.guides = this.createGuides(this.preview, this.inspector)
    this.variations = this.createVariations(this.inspector)
    this.bindPreview()

    if (active) {
      const { contentView } = this.host.win
      const chatIndex = contentView.children.indexOf(this.chatView)
      if (chatIndex === -1) {
        contentView.addChildView(this.preview)
        contentView.addChildView(this.picker.view)
      } else {
        contentView.addChildView(this.preview, chatIndex)
        contentView.addChildView(this.picker.view, chatIndex + 1)
      }
    }
  }

  /** Whether `url` is allowed as this tab's app page (same-origin for remote; loopback for local). */
  private isAllowedPreviewUrl(url: string | undefined) {
    return isAllowedAppUrl(url, this.remoteOrigin)
  }

  /** The page in this tab's preview, which only its own preload speaks for. */
  ownsPreview(wc: WebContents) {
    return wc === this.preview.webContents
  }

  /** The local dev server's origin for this tab's preview WebContents, if `webContentsId` is it. */
  devServerOriginFor(webContentsId: number): string | undefined {
    if (this.disposed || this.state.remote !== null || this.preview.webContents.isDestroyed())
      return undefined
    if (this.preview.webContents.id !== webContentsId) return undefined
    const url = this.state.devServer.url
    if (!url) return undefined
    try {
      return new URL(url).origin
    } catch {
      return undefined
    }
  }

  /** The chat panel is the tab's own page; the chrome belongs to the window. */
  /** The pick overlay's own page (it carries the note popover). */
  ownsPicker(wc: WebContents) {
    return this.picker.owns(wc)
  }

  owns(wc: WebContents) {
    return (
      wc === this.chatView.webContents ||
      this.picker.owns(wc) ||
      this.guides.owns(wc) ||
      this.website?.picker.owns(wc) === true
    )
  }

  /** The tab strip's name for it: the project's, or the folder/origin opening; null on the start screen. */
  get title() {
    return (
      this.state.project?.name ??
      (this.opening ? basename(this.opening) : null) ??
      this.openingRemote
    )
  }

  /** What the tab holds: a project, a canvas, a remote preview, or the start screen (`new`). */
  get kind(): TabKind {
    if (this.state.board || this.openingKind === 'canvas') return 'canvas'
    if (this.state.remote || this.openingRemote) return 'remote'
    if (this.state.project || this.opening) return 'project'
    return 'new'
  }

  /** What the tab strip shows next to the name; a waiting permission card comes first. */
  get status(): TabStatus {
    if (this.resources.chat?.awaitingPermission) return 'attention'
    if (this.resources.chat?.turnRunning || this.presence.outsideActive) return 'working'
    const { devServer, setup } = this.state
    const crashed = devServer.status === 'exited' && (devServer.exitCode !== 0 || !devServer.cameUp)
    const failed = this.resources.chat?.meta.status === 'error' || setup?.dependencies === 'failed'
    return crashed || failed ? 'error' : 'idle'
  }

  /** Puts the tab's views in its window, over the chrome, and lays them out. */
  activate() {
    const { contentView } = this.host.win
    contentView.addChildView(this.preview)
    contentView.addChildView(this.picker.view)
    if (this.website) {
      contentView.addChildView(this.website.view)
      contentView.addChildView(this.website.picker.view)
    }
    // Popped out, the chat is in its own window, which shows again with its tab.
    if (this.panel.popoutWindow) this.panel.popoutWindow.showInactive()
    else contentView.addChildView(this.chatView)
    this.layout()
    // A permission card that came up in the background is what the user switched here for
    // (in a focused window: focusing the chat would raise it).
    if (this.resources.chat?.awaitingPermission && this.host.win.isFocused()) this.panel.focusChat()
    if (this.panel.looking) this.noticeSeen?.()
    void this.refreshBranch()
    this.listenToChrome()
  }

  /**
   * Esc with the window's chrome holding the keyboard (as it does after a double-click opens a
   * frame) goes back to the board, as it does in the frame's page (`bindPreview`). Picking ends
   * first, an edit in place and focus mode keep it (the chrome ends focus mode itself), and the
   * chrome's own fields, menus and dialogs have it to themselves.
   */
  private listenToChrome() {
    this.stopListeningToChrome()
    const wc = this.host.win.webContents
    const listener = (_event: Event, input: Input) => {
      if (input.type !== 'keyDown' || input.key !== 'Escape' || input.isAutoRepeat) return
      const board = this.resources.board
      if (!board?.openId || wc !== this.host.win.webContents || !this.host.isActive(this)) return
      if (this.picker.noteEditing && this.picker.view.webContents.isFocused()) return
      if (this.state.preview.selecting) {
        // The comment being said goes first; Esc again ends Design mode, and Voice mode.
        if (!this.cancelVoice()) void this.setSelecting(false)
        return
      }
      if (this.textEdit || this.host.focusMode) return
      const open = board.openId
      void wc
        .executeJavaScriptInIsolatedWorld(1001, [{ code: CHROME_ESC_FREE }])
        .then((free) => {
          if (free === true && this.resources.board === board && board.openId === open)
            void this.openFrame(null)
        })
        .catch(() => undefined)
    }
    wc.on('before-input-event', listener)
    this.chromeKeys = { wc, listener }
  }

  private stopListeningToChrome() {
    const keys = this.chromeKeys
    this.chromeKeys = null
    if (keys && !keys.wc.isDestroyed()) keys.wc.off('before-input-event', keys.listener)
  }

  /**
   * Takes the tab's views out of the window. The page, the agent and the dev server keep
   * running; only picking an element, which needs the page on screen, ends.
   */
  deactivate() {
    // The agent's viewport doesn't outlast the tab in sight: the user's, back as they left it.
    this.agentViewport.restore(false)
    if (this.state.preview.selecting) void this.setSelecting(false)
    // Its find bar is the chrome's, which shows the next tab's now.
    this.stopFindInPage()
    // A morph of the preview ends too, in its new layout, with the docked chat in its place
    // (the view is placed again when the tab is back).
    this.morph.finish(false)
    this.panel.deactivate()
    const { contentView } = this.host.win
    contentView.removeChildView(this.preview)
    this.guides.unmount()
    contentView.removeChildView(this.picker.view)
    if (this.website) {
      contentView.removeChildView(this.website.view)
      contentView.removeChildView(this.website.picker.view)
    }
    // A background tab's popped-out chat hides, so the one in sight is the tab in sight's.
    if (this.panel.popoutWindow) this.panel.popoutWindow.hide()
    else contentView.removeChildView(this.chatView)
    this.syncDrawerOutput()
    this.stopListeningToChrome()
  }

  /** Hands the tab to another window; its views are already out of the old one. */
  moveTo(host: TabHost) {
    this.host = host
  }

  /** Its window was minimized, hidden or shown again: the chat page hears if it's in sight. */
  windowShownChanged() {
    this.panel.syncSeen()
    if (this.panel.looking) this.noticeSeen?.()
  }

  getState() {
    return this.state
  }

  setRecent(recent: RecentProject[]) {
    this.patch({ recent })
  }

  setRecentBoards(recentBoards: RecentBoard[]) {
    this.patch({ recentBoards })
  }

  getLogs() {
    return this.resources.devServer?.logs() ?? ''
  }

  /** The dev server's output, for the drawer to draw it from. */
  /** Where the floating chat covers the canvas, for the board to fit its frames around it. */
  chatCover() {
    return this.panel.coverRect()
  }

  logsOutput() {
    return this.resources.devServer?.output.snapshot()
  }

  getChat(): ChatSnapshot {
    // A page that asks has just loaded: it starts from whether it's in sight now.
    const seen = this.panel.syncSeen()
    if (this.resources.chat)
      return {
        ...this.resources.chat.snapshot(),
        float: this.panel.float(),
        seen,
        unsent: this.unsent,
      }
    return {
      meta: {
        agentId: this.state.agentId,
        agentName: agentName(this.state.agentId),
        models: availableModels(this.state.agentId),
        status: 'idle',
        error: null,
        errorDetail: null,
        agent: agentHealth.list().find((agent) => agent.id === this.state.agentId) ?? null,
        ...pickerFields(this.state.agentId, availableModels(this.state.agentId)),
        modeName: null,
        modeIsUsual: false,
        commands: [],
        selection: [],
        selectionError: null,
        selecting: this.state.preview.selecting,
        canSelect: this.canSelect,
        canvas: !!this.resources.board,
        canvasEmpty: this.resources.board?.frames.length === 0,
        canvasCommit: null,
        docked: getPrefs().chatSidebar,
        sidebarSide: getPrefs().chatSidebarSide,
        trafficLights: false,
        windowControls: false,
        maximized: false,
        tabRow: false,
        popped: false,
        redoTurnIds: [],
        retryTurnId: null,
        resumeTurnId: null,
        archived: null,
        problems: [],
        variations: null,
        queue: [],
        queuePaused: false,
        queuePauseReason: null,
        canSteer: false,
        whileWorking: getPrefs().whileWorking,
        autoApprove: this.projectRoot === null || isAutoApprove(this.projectRoot),
        ownPermissions: declaresOwnPermissions(this.state.agentId),
        autoNoteSeen: getPrefs().autoNoteSeen,
        toolNotice: null,
      },
      turns: [],
      float: this.panel.float(),
      seen,
    }
  }

  /** True as soon as a project or remote preview starts opening, so a second open goes to a new tab. */
  get hasProject() {
    return this.state.project !== null || this.opening !== null || this.openingRemote !== null
  }

  /** Root of the local project or canvas open in (or opening in) this tab; null for remote tabs. */
  get projectRoot() {
    return this.state.remote ? null : (this.state.project?.root ?? this.opening)
  }

  /** Approved origin of a remote preview tab open in (or opening in) this tab; null otherwise. */
  get remoteOrigin() {
    return this.state.remote?.origin ?? this.openingRemote
  }

  /** Current preview URL (used for remote tab deduplication). */
  get previewUrl() {
    return this.state.preview.url ?? this.state.remote?.url ?? null
  }

  /**
   * Opens a project in this tab. `holdChat`: opened by an agent outside Gui (outside-open.ts),
   * so it opens without a chat, and no agent of Gui's starts, until the user shows the chat.
   */
  async openProject(root: string, { holdChat = false }: OpeningOptions = {}) {
    this.declineOpenRequest()
    const closed = this.closeProject()
    if (this.disposed) return
    this.ensurePreviewPartition(PREVIEW_PARTITION)
    this.opening = root
    this.openingKind = 'project'
    const resources = this.createProjectResources()
    this.resources = resources
    const generation = resources.generation
    const current = () => !this.disposed && resources.stillCurrent(generation)
    let file: string | null = null
    try {
      await Promise.all([closed, waitForRetiredProject(root)])
      if (!current()) return
      file = await claimHistoryFile(root)
      if (!resources.claim(file) || !current()) return
      const [{ project, apps, choosing }, saved, branch] = await Promise.all([
        resolveProject(root, getPrefs().apps[root] ?? null),
        loadHistory(file),
        branchStatus(root),
      ])
      // Several apps and none picked yet: nothing runs until the user chooses one.
      const setup = await detectSetup(project, choosing ? apps : null)
      if (!current()) return

      if (!(await this.attachChat(root, file, saved, resources, current, null, holdChat))) return

      // The agent, checkpoints and history stay at the root; only the dev server moves into the app.
      const devServer = new DevServer(appRoot(project))
      devServer.on('data', (chunk) => this.send(Events.logs, chunk))
      devServer.on('line', (line) => this.problems.addServerLine(line))
      devServer.on('change', (state) => this.onDevServer(state))
      this.resources.devServer = devServer
      this.apps = apps

      // At the root, like the agent: a monorepo's app is a `cd` away.
      const terminals = new Terminals(project.root)
      terminals.on('data', (output) => this.send(Events.terminalData, output))
      terminals.on('change', () => this.patchDrawer({ terminals: terminals.list() }))
      this.resources.terminals = terminals

      this.patch({ project, setup, devServer: devServer.state, drawer: closedDrawer(), branch })
      this.showSavedTarget()
      this.layout()
      track('project_opened', { framework: startFramework(project, choosing) })

      if (!project.devCommand && !choosing) this.watchForApp(project.root)

      void this.setUpAndStart()
      const recent = await withChats(await addRecent({ root, name: project.name }))
      if (!current()) return
      this.host.shareRecent(recent)
    } catch (error) {
      // A failed setup must not leave a hidden chat or server running. A superseded
      // opening disposes only its own lifetime, never the replacement project's UI.
      if (current()) this.closeProject()
      else void resources.dispose()
      throw error
    } finally {
      if (this.resources === resources) {
        this.opening = null
        this.openingKind = null
      }
      // Failed or superseded openings share the same disposal path as normal close.
      if (!resources.historyFile) resources.dispose()
    }
  }

  /**
   * A canvas (main/board.ts) in this tab: its board, its chat, and its frames in the preview
   * one at a time. Nothing runs but the agent: no dev server, terminals or install.
   */
  async openBoard(root: string, { holdChat = false }: OpeningOptions = {}) {
    const id = await canvasId(root)
    if (!id) throw new Error('That folder isn’t a canvas.')
    this.declineOpenRequest()
    const closed = this.closeProject()
    if (this.disposed) return
    this.ensurePreviewPartition(PREVIEW_PARTITION)
    this.opening = root
    this.openingKind = 'canvas'
    const resources = this.createProjectResources()
    this.resources = resources
    const generation = resources.generation
    const current = () => !this.disposed && resources.stillCurrent(generation)
    try {
      await Promise.all([closed, waitForRetiredProject(root)])
      if (!current()) return
      const file = await claimHistoryFile(root)
      if (!resources.claim(file) || !current()) return
      const board = new BoardSession(root, id, boardIdOf(root) ? {} : { view: viewFile(id) })
      resources.board = board
      const [saved] = await Promise.all([loadHistory(file), board.open()])
      if (!current()) return
      board.on('change', () => {
        if (this.resources.board === board) this.syncBoard()
      })
      board.on('frameChanged', (frame) => {
        // A page has no hot reload: the one in sight loads again as it's rewritten. Not one still
        // on its way in (`frameLoading`): Chromium reloads what's committed, the page before it
        // (about:blank, or the frame it replaces), and drops its load. The board hears of a write
        // 250 ms after it settles, so on a slow machine a frame the agent opens just after making
        // it can still be on its way in then.
        if (this.resources.board !== board || board.openId !== frame || !this.state.preview.url)
          return
        if (this.frameLoading !== board.frameUrl(frame)) this.preview.webContents.reload()
      })
      if (!(await this.attachChat(root, file, saved, resources, current, board, holdChat))) return
      this.patch({
        project: boardProject(root, board.name),
        setup: null,
        devServer: idleDevServer(),
        drawer: closedDrawer(),
        board: board.state(),
      })
      this.layout()
      void listBoards().then((boards) => this.host.shareBoards(boards))
      void this.offerCanvasCommit(null)
    } catch (error) {
      if (current()) this.closeProject()
      else void resources.dispose()
      throw error
    } finally {
      if (this.resources === resources) {
        this.opening = null
        this.openingKind = null
      }
      if (!resources.historyFile) resources.dispose()
    }
  }

  /**
   * Opens a validated remote dev server URL (`gui_open_url`) in an isolated preview partition
   * (`REMOTE_PREVIEW_PARTITION`) without starting a DevServer, Checkpoints, ChatController,
   * Terminals, or local MCP listener.
   */
  async openRemoteUrl({ url, origin, host, title, root }: RemoteOpenSpec) {
    this.declineOpenRequest()
    const switchingRemoteOrigin =
      this.previewPartition === REMOTE_PREVIEW_PARTITION &&
      this.lastRemoteOrigin !== null &&
      this.lastRemoteOrigin !== origin
    const closed = this.closeProject()
    if (this.disposed) return
    this.openingRemote = origin
    const resources = this.createProjectResources()
    this.resources = resources
    const generation = resources.generation
    const current = () => !this.disposed && resources.stillCurrent(generation)
    let ready = false
    try {
      await closed
      if (!current()) return
      this.ensurePreviewPartition(REMOTE_PREVIEW_PARTITION, switchingRemoteOrigin, false)
      this.lastRemoteOrigin = origin

      const tools = this.createPreviewTools(resources, current, null, origin)
      resources.previewTools = tools
      const recordings = new Recordings(origin)
      resources.recordings = recordings

      const label = title?.trim() || host
      const remote: RemotePreviewState = {
        origin,
        url,
        host,
        root: root?.trim() || null,
        pickedCount: 0,
        feedbackListening: false,
      }
      this.remoteSelection = []
      this.chatHeldHidden = false
      this.patch({
        project: remoteProject(origin, label),
        remote,
        setup: null,
        devServer: idleDevServer(),
        drawer: closedDrawer(),
        board: null,
        branch: null,
        chatVisible: false,
      })
      ready = true
      this.layout()
      await this.loadPreviewBriefly(url)
    } catch (error) {
      if (current()) this.closeProject()
      else void resources.dispose()
      throw error
    } finally {
      if (this.resources === resources) this.openingRemote = null
      if (!ready) void resources.dispose()
    }
  }

  /** Navigates an already-open remote tab within its approved origin, updating optional metadata. */
  async navigateRemote(url: string, title?: string, root?: string) {
    const remote = this.state.remote
    if (!remote || originOf(url) !== remote.origin) return
    const nextName = title?.trim() || this.state.project?.name || remote.host
    const nextRoot = root !== undefined ? root.trim() || null : remote.root
    const nextRemote: RemotePreviewState = { ...remote, url, root: nextRoot }
    this.patch({
      ...(this.state.project && this.state.project.name !== nextName
        ? { project: { ...this.state.project, name: nextName } }
        : {}),
      remote: nextRemote,
    })
    if (this.preview.webContents.getURL() !== url) await this.loadPreviewBriefly(url)
  }

  /** Loads a remote page, waiting for it only so long; the wait's timer doesn't outlive it. */
  private async loadPreviewBriefly(url: string) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const wait = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, REMOTE_OPEN_WAIT_MS)
    })
    try {
      await Promise.race([this.loadPreview(url), wait])
    } finally {
      clearTimeout(timer)
    }
  }

  /** True when the current opening in this tab was opened by an outside MCP agent. */
  get openedByOutsideAgent() {
    return this.openedOutside
  }

  /** True while a local Gui chat turn is actively running in this tab. */
  get hasActiveChatTurn() {
    return this.resources.chat?.turnRunning === true
  }

  markOpenedByOutsideAgent() {
    this.openedOutside = true
  }

  setFeedbackCallback(callback: FeedbackCallback | null) {
    this.feedbackCallback = callback
    this.syncFeedbackListening()
  }

  /**
   * What Gui's tools for other agents act on while this tab is the one in front
   * (outside-mcp.ts): this opening, for as long as it lasts. Null while nothing is open.
   */
  outsideTarget(): OutsideTarget | null {
    const resources = this.resources
    const { mcp, previewTools, recordings } = resources
    const { project, board, remote } = this.state
    if (this.disposed || !project) return null
    const generation = resources.generation
    const live = () => !this.disposed && resources.stillCurrent(generation)
    const selection = () => {
      if (!live()) return []
      // Reading picks explicitly via `gui_selection` consumes any queued Enter submission so a
      // subsequent `gui_wait_for_feedback` won't re-deliver the same picks.
      this.pendingFeedback = null
      return this.currentSelection()
    }
    const selectionCount: OutsideTarget['selectionCount'] = () =>
      live() ? this.currentSelection().length : 0
    const resolvePicks: OutsideTarget['resolvePicks'] = (ids, note) =>
      live() ? this.resolvePicks(ids, note) : { resolved: 0, remaining: 0 }
    const waitForFeedback: OutsideTarget['waitForFeedback'] = (signal, timeoutMs, since) =>
      live()
        ? this.waitForFeedback(signal, timeoutMs, since)
        : Promise.resolve({ status: 'timeout' })
    if (remote) {
      if (!previewTools || !recordings) return null
      return {
        tabId: this.id,
        kind: 'remote',
        name: project.name,
        root: remote.root ?? '',
        url: this.state.preview.url ?? remote.url,
        preview: () => {
          if (!live()) return ''
          const { target, url, visible, error } = this.state.preview
          const phone = target === 'web' ? '' : ` Preview: on an ${DEVICE_NAMES[target]}.`
          if (error) return `Remote preview: failed to load (${error.message}).${phone}`
          const shown = url ?? remote.url
          return `Remote preview: ${visible ? 'loaded' : 'loading'} ${shown}.${phone}`
        },
        live,
        closed: resources.signal,
        selection,
        selectionCount,
        resolvePicks,
        waitForFeedback,
        backends: {
          tools: previewTools,
          recordings,
          board: null,
          onActivity: (options) => (live() ? this.presence.begin(options) : () => {}),
        },
        settled: () => this.lingerGuide(),
      }
    }
    if (!mcp) return null
    return {
      tabId: this.id,
      kind: board ? 'canvas' : 'project',
      name: board?.name ?? project.name,
      root: project.root,
      preview: () => {
        if (!live()) return ''
        if (resources.board) {
          const open = resources.board.openId
          return open
            ? `Preview: the frame ${open} is open.`
            : 'Preview: the board, no frame open (canvas_open_frame opens one).'
        }
        const status = describeServer(this.state)
          .split('\n')[0]
          .replace(/^Status: /, '')
        const { target } = this.state.preview
        const phone = target === 'web' ? '' : ` Preview: on an ${DEVICE_NAMES[target]}.`
        return `Dev server: ${status}.${phone}`
      },
      live,
      closed: resources.signal,
      selection,
      selectionCount,
      resolvePicks,
      waitForFeedback,
      backends: mcp.backends,
      // What a chat turn's end does, unless the chat's own turn is under way.
      settled: () => {
        if (!resources.chat?.turnRunning) this.lingerGuide()
      },
    }
  }

  /** The agent's preview tools are sending their input to the page (see `PageTools.input`). */
  get agentInput() {
    return this.resources.previewTools?.inputting === true || this.website?.tools.inputting === true
  }

  /** The canvas open in this tab, if it's a canvas. */
  get boardSession() {
    return this.resources.board
  }

  /** The board as the chrome shows it, and the title, after the canvas changed. */
  private syncBoard() {
    const board = this.resources.board
    if (!board || !this.state.project) return
    const name = board.name
    const project =
      this.state.project.name === name ? this.state.project : { ...this.state.project, name }
    // The frame open in the preview left the board (deleted, or its turn undone).
    if (this.state.board?.open && !board.openId) this.closeFrame()
    // The open frame resized while shown at its own size: shown at its new one. (A frame
    // opening is sized by openFrame.)
    const open = board.openId ? board.frame(board.openId) : null
    const { viewport } = this.state.preview
    const resized = open && this.state.board?.open === open.id && frameViewport(open) !== viewport
    // (Not the agent's own size, showing for a moment: its check puts the frame's back.)
    if (resized && isCustomViewport(viewport) && viewport !== this.agentViewport.shown)
      this.setViewport(frameViewport(open))
    this.resources.chat?.setCanvasEmpty(board.frames.length === 0)
    this.patch({ board: board.state(), project })
  }

  // The canvas's board (from the chrome)

  boardSelect(ids: string[]) {
    const board = this.resources.board
    if (!board) return
    const before = [...board.selected]
    board.select(ids)
    if (board.selected.join() !== before.join())
      this.lastSelection = { ids: before, at: Date.now() }
  }

  boardArrange(updates: FrameArrangement[]) {
    return this.resources.board?.arrange(updates, true)
  }

  /**
   * A frame the user adds, of a preset size, where they asked or beside what's selected. One at
   * a time, each named once the one before it is on the board, so quick adds never share a name.
   */
  boardAddFrame(preset: FramePreset, at: { x: number; y: number } | null) {
    const { name, width, height } =
      FRAME_PRESETS.find((option) => option.id === preset) ?? FRAME_PRESETS[0]
    return this.addFrameAt(name, width, height, at)
  }

  /** A frame at a size the user added (Custom Size…, or theirs in the Frame menu), named by it. */
  boardAddPresetFrame(preset: ViewportPreset) {
    const size = customSize(preset.viewport)
    if (!size) return Promise.resolve()
    return this.addFrameAt(preset.name || 'Frame', size.width, size.height, null)
  }

  private addFrameAt(
    name: string,
    width: number,
    height: number,
    at: { x: number; y: number } | null,
  ) {
    const board = this.resources.board
    if (!board) return Promise.resolve()
    const added = this.addingFrames.then(async () => {
      const frame = await board.create({
        name: nextFrameName(name, board.frames),
        width,
        height,
        at: at ?? undefined,
        after: [...board.selected],
      })
      board.select([frame.id])
    })
    this.addingFrames = added.catch(() => undefined)
    return added
  }

  async boardDuplicate(ids: string[]) {
    await this.resources.board?.duplicate(ids)
  }

  async boardDelete(ids: string[]) {
    await this.resources.board?.remove(ids)
  }

  /** ⌘C on the board: the frames on the clipboard; ⌘X takes them off the board too. */
  async boardCopy(ids: string[], cut = false) {
    const board = this.resources.board
    if (!board) return
    try {
      const copied = await copyFrames(board, ids, { image: !cut, scale: FRAME_EXPORT_SCALE })
      if (copied && cut) await board.remove(ids)
    } catch (error) {
      console.error('[gui] copying frames failed', error)
      shell.beep()
    }
  }

  /** ⌘V on the board: frames on the clipboard become new frames here, as one undo step. */
  async boardPaste() {
    const { resources } = this
    const { board, generation } = resources
    if (!board) return
    try {
      const pasted = await pastedFrames()
      if (!resources.stillCurrent(generation)) return
      if (!pasted) {
        shell.beep()
        return
      }
      await board.paste(pasted.copied, pasted.assets)
    } catch (error) {
      console.error('[gui] pasting frames failed', error)
      shell.beep()
    }
  }

  async boardRenameFrame(id: string, name: string) {
    await this.resources.board?.rename(id, name)
  }

  async renameBoard(name: string) {
    const board = this.resources.board
    if (!board) return
    await board.renameBoard(name)
    this.host.shareBoards(await listBoards())
  }

  // Committing a canvas kept in a git repo (canvas-git.ts)

  /** The open canvas's folder in its repo, for this opening; null outside one, or untrusted. */
  private async canvasRepo() {
    const { resources } = this
    const board = resources.board
    // Gui's own canvases aren't in a repo of the user's. Git runs only for a trusted canvas
    // under a `.git` (read from files first), and only once it's installed: asking for it
    // would put up macOS's offer to install the developer tools.
    if (!board || boardIdOf(board.root) || !(await isTrusted(board.root))) return null
    if (!(await branchStatus(board.root)) || !(await developerTools.gitAvailable())) {
      if (resources.board === board) this.canvasInRepo = false
      return null
    }
    const git = new CanvasGit(board.root, getShellEnv)
    const repo = await git.repo()
    if (resources.board !== board) return null
    this.canvasInRepo = repo !== null
    return repo && { board, git, repo, chat: resources.chat }
  }

  /**
   * After a turn (`message` from its request), or from the canvas's menu (`byHand`): when the
   * canvas's folder has changes git hasn't got, the line under the turn offers to commit them,
   * or commits them at once for a canvas that does that after each turn. Null `message` only
   * looks whether it's in a repo, as the canvas opens.
   */
  async offerCanvasCommit(message: string | null, byHand = false) {
    const found = await this.canvasRepo().catch(() => null)
    if (!found || message === null) return
    const { board, git, repo, chat } = found
    if (!chat || chat.meta.canvasCommit?.state === 'committing') return
    await board.save().catch(() => undefined)
    const changed = await git.changed(repo)
    if (this.resources.board !== board) return
    const auto = getPrefs().commitAfterTurn.includes(board.root)
    if (!changed) {
      if (byHand)
        chat.setCanvasCommit({
          state: 'clean',
          message,
          note: 'Nothing to commit: the canvas is as git has it.',
          detail: null,
          auto,
        })
      return
    }
    chat.setCanvasCommit({ state: 'offered', message, note: null, detail: null, auto })
    if (byHand) this.panel.showConversation()
    if (auto && !byHand) await this.commitCanvas(message)
  }

  /** The line's Commit: the canvas's folder, and nothing else in the repo, with `message`. */
  async commitCanvas(message: string) {
    const { resources } = this
    const { board, chat } = resources
    const offer = chat?.meta.canvasCommit
    if (!board || !chat || !offer || offer.state === 'committing') return
    const text = message.trim() || offer.message
    const update = (patch: Partial<CanvasCommit>) => {
      if (resources.board === board && resources.chat === chat)
        chat.setCanvasCommit({ ...offer, message: text, note: null, detail: null, ...patch })
    }
    update({ state: 'committing' })
    let outcome: CommitOutcome
    try {
      await board.save().catch(() => undefined)
      const found = await this.canvasRepo()
      outcome = found
        ? await found.git.commit(found.repo, text)
        : {
            ok: false,
            message: 'Not committed: this canvas isn’t in a git repo now.',
            detail: null,
          }
    } catch (error) {
      outcome = { ok: false, message: `Not committed: ${String(error)}`, detail: null }
    }
    if (outcome.ok)
      update({
        state: 'committed',
        note: outcome.branch
          ? `Committed ${outcome.sha} to ${outcome.branch}`
          : `Committed ${outcome.sha} on a detached HEAD, not on a branch`,
      })
    else update({ state: 'failed', note: outcome.message, detail: outcome.detail })
  }

  /** The commit line's own menu: Commit After Each Turn, for this canvas, and Hide. */
  showCanvasCommitMenu(at: { x: number; y: number }) {
    const { board, chat } = this.resources
    const offer = chat?.meta.canvasCommit
    if (!board || !chat || !offer) return
    const auto = getPrefs().commitAfterTurn.includes(board.root)
    const template: MenuItemConstructorOptions[] = [
      {
        label: 'Commit After Each Turn',
        type: 'checkbox',
        checked: auto,
        click: () => {
          const rest = getPrefs().commitAfterTurn.filter((root) => root !== board.root)
          setPrefs({ commitAfterTurn: auto ? rest : [...rest, board.root] })
          const now = chat.meta.canvasCommit
          if (now && this.resources.chat === chat) chat.setCanvasCommit({ ...now, auto: !auto })
        },
      },
      { type: 'separator' },
      { label: 'Hide', click: () => this.resources.chat === chat && chat.setCanvasCommit(null) },
    ]
    const targetWin = this.panel.popoutWindow ?? this.host.win
    popupMenu(template, {
      window: targetWin,
      ...this.inWindow(this.chatView.webContents, at),
    })
  }

  boardSetCamera(camera: BoardCamera) {
    this.resources.board?.setCamera(camera)
  }

  /**
   * Edit › Undo (or Redo) on a canvas: the user's own last board change, before any of the
   * agent's turns, with a frame open live too. True when that's all it does here: it took one
   * back (or put one back), or a frame is open and there's none (Undo there never reaches into
   * the agent's turns, which would take its frames away). False on the board with nothing of
   * the user's: the chat's turns are next.
   */
  async undoBoard(direction: 'undo' | 'redo' = 'undo') {
    const board = this.resources.board
    if (!board) return false
    const state = board.state()
    if (direction === 'undo' ? state.canUndo : state.canRedo) {
      // The agent's change in the meantime left nothing of the user's to take back.
      if (!(await (direction === 'undo' ? board.undo() : board.redo()))) shell.beep()
      return true
    }
    if (!board.openId) return false
    shell.beep()
    return true
  }

  /**
   * Shows a frame's page live in the preview (double-click, Return, Open, or the agent's
   * `by`), sized like its frame when a device viewport matches it; null goes back to the board.
   */
  async openFrame(id: string | null, by: 'user' | 'agent' = 'user') {
    const board = this.resources.board
    if (!board) return
    // A frame (or the board) takes the preview back from a website.
    this.closeWebsite()
    if (id === null || !board.has(id)) {
      board.setOpen(null)
      this.closeFrame()
      return
    }
    // Opened from the board by the user: their selection is back as it was when they're back.
    if (!board.openId)
      this.selectionBeforeFrame = by === 'user' ? this.selectionBeforeOpening(board, id) : null
    board.setOpen(id)
    this.fitFrame(id)
    const url = board.frameUrl(id)
    this.frameLoading = url
    this.watchFrame(id)
    try {
      await this.loadPreview(url)
    } finally {
      if (this.frameLoading === url) this.frameLoading = null
    }
  }

  /**
   * The selection before the user opened `id`: a double-click's first press selected the frame
   * it opens, so then it's the one before that press.
   */
  private selectionBeforeOpening(board: BoardSession, id: string) {
    const now = [...board.selected]
    const last = this.lastSelection
    const pressed = now.length === 1 && now[0] === id
    return last && pressed && Date.now() - last.at < OPEN_GESTURE_MS ? last.ids : now
  }

  /** The preview at the device viewport a frame's size matches, or at the frame's own size. */
  private fitFrame(id: string) {
    const frame = this.resources.board?.frame(id)
    if (!frame) return
    const viewport = frameViewport(frame)
    if (viewport !== this.state.preview.viewport) this.patchPreview({ viewport })
  }

  /**
   * A viewport the user can choose: a device's, a size they added (Custom Size…), the open
   * canvas frame's own size, or the size the agent is checking (to keep it).
   */
  private canShow(viewport: Viewport) {
    if (!isCustomViewport(viewport) || viewport === this.agentViewport.shown) return true
    if (getPrefs().viewportPresets.some((preset) => preset.viewport === viewport)) return true
    const board = this.resources.board
    const frame = board?.openId ? board.frame(board.openId) : null
    return frame !== null && frameViewport(frame) === viewport
  }

  private zoomOf(viewport: Viewport): Zoom {
    return this.zooms[viewport] ?? (viewport === 'desktop' ? 1 : null)
  }

  /** Back to the board: the preview hides and unloads, and its picking ends. */
  private closeFrame() {
    this.clearFrameCheck()
    this.frameLoading = null
    this.reloadingFrame = null
    if (this.state.preview.selecting) void this.setSelecting(false)
    this.preview.setVisible(false)
    if (this.state.preview.url !== null)
      this.preview.webContents.loadURL('about:blank').catch(() => undefined)
    this.patchPreview({ url: null, error: null, visible: false, loading: false })
    void this.inspector.clearHighlight()
    // Opening it selected the frame; the next message is about what the user had selected.
    const before = this.selectionBeforeFrame
    this.selectionBeforeFrame = null
    if (before) this.resources.board?.select(before)
  }

  /**
   * A frame's page that may hang the preview: checked a moment after it's opened, unless it's
   * loaded by then (`checkFrame`).
   */
  private watchFrame(id: string) {
    this.clearFrameCheck()
    this.frameCheck = setTimeout(() => {
      this.frameCheck = null
      void this.checkFrame(id)
    }, FRAME_LOAD_CHECK_MS)
  }

  private clearFrameCheck() {
    if (this.frameCheck) clearTimeout(this.frameCheck)
    this.frameCheck = null
  }

  /**
   * The open frame still hasn't loaded: if the preview's page doesn't answer, its process is
   * ended (`stopping`). One that hung itself then shows HUNG_FRAME; one stuck behind a page that
   * hung (an earlier frame's, the preview's process shared) loads again in a new process.
   */
  private async checkFrame(id: string) {
    const board = this.resources.board
    const wc = this.preview.webContents
    if (!board || board.openId !== id || wc.isDestroyed() || this.stopping) return
    const committed = board.frameAt(this.committedUrl) === id
    if (committed && !wc.isLoading()) return
    const answered = await Promise.race([
      // Rejected (the frame went away) is an answer too: the process is alive.
      wc.mainFrame.executeJavaScript('1').then(
        () => true,
        () => true,
      ),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), FRAME_ANSWER_MS)),
    ])
    if (answered || this.resources.board !== board || board.openId !== id || wc.isDestroyed())
      return
    this.stopPreview(board.frameAt(this.committedUrl) === id)
  }

  /** Ends the preview's process, which a page has stopped from answering (see `stopping`). */
  private stopPreview(hung: boolean) {
    if (this.stopping) return
    this.stopping = { hung }
    this.preview.webContents.forcefullyCrashRenderer()
  }

  /**
   * preview_navigate on a canvas: a frame's page (`/frames/<id>.html`, or its address in the
   * preview) opens that frame; there's nothing else to open. Where it landed.
   */
  private async navigateToFrame(board: BoardSession, url: URL) {
    const named = /^\/frames\/([^/]+)\.html$/.exec(url.pathname)?.[1]
    const id = board.frameAt(url.href) ?? (named && board.has(named) ? named : null)
    if (!id) {
      const missing = named && isFrameId(named) ? ` There's no frame ${named}.` : ''
      throw new Error(`On a canvas, open a frame with canvas_open_frame.${missing}`)
    }
    await this.openFrame(id, 'agent')
    return board.frameUrl(id)
  }

  /** The canvas as each prompt describes it. */
  private promptBoard(): PromptBoard | null {
    const board = this.resources.board
    if (!board) return null
    return {
      name: board.name,
      frames: [...board.frames],
      sections: [...board.sections],
      selection: [...board.selected],
      open: board.openId,
    }
  }

  /**
   * PreviewTools for one opening (local project, canvas, or remote preview). Every call checks
   * `current` before and after each step that waits, so late work stops cleanly on close/replace.
   */
  private createPreviewTools(
    _resources: ProjectResources,
    current: () => boolean,
    board: BoardSession | null,
    remoteOrigin: string | null = null,
  ) {
    return new PreviewTools({
      wc: this.preview.webContents,
      inspector: this.inspector,
      problems: this.problems,
      live: current,
      origins: () => this.appOrigins(),
      remoteOrigin: () => remoteOrigin,
      elsewhere: board
        ? 'No frame is open in the preview. Open a frame with canvas_open_frame first.'
        : remoteOrigin
          ? `The preview is not showing the approved remote origin (${remoteOrigin}). preview_navigate with a path such as / goes back.`
          : "The preview is not showing the user's app at its dev server's address. preview_navigate with a path such as / goes back.",
      inspectNode: (backendNodeId) => {
        const project = this.state.project
        if (!project || !current()) return Promise.reject(new Error('No project is open'))
        return this.inspectElement(backendNodeId, project, { screenshot: false })
      },
      devOrigin: () => this.devOrigin(),
      currentUrl: () => this.state.preview.url,
      navigate: (url) => this.loadPreview(url),
      openFrame: board ? (url) => this.navigateToFrame(board, url) : undefined,
      logs: () => this.getLogs(),
      viewScale: () => this.emulation.scale,
      restoreViewport: () => this.emulation.restore(),
      atWidth: (width, run) => this.atWidth(width, run, current),
      shownWidth: () => this.emulation.width,
      // A canvas lists none of the dev server tools (mcp-preview-tools.ts PROJECT_ONLY).
      serverStatus: () => describeServer(this.state),
      restartServer: () => this.restartForAgent(),
      setStartCommand: (input) => this.setStartCommandForAgent(input),
      guide: (node, caption) => this.guideStep(this.picker, node, caption),
      pointer: this.agentPointer(this.picker),
      phone: () => (current() ? this.shownPhone() : null),
      device: (target) =>
        current()
          ? this.switchPreviewDevice(target)
          : Promise.reject(new Error('The project was closed')),
      variations: (input) => this.variations.show(input),
      // A late call from an opening since replaced mustn't touch the next project's guides.
      guides: {
        list: () => (current() ? this.guides.list() : []),
        shown: () => current() && this.rulersShown,
        change: (change) => {
          if (!current()) throw new Error('The project was closed')
          return this.guides.change(change)
        },
      },
      website: {
        shown: () => (this.website && !this.website.closed ? this.website.tools : null),
        open: (url) => this.openWebsite(url),
        close: () => {
          this.closeWebsite()
          this.websiteClosedNote = null
        },
        takeClosedNote: () => {
          const note = this.websiteClosedNote
          this.websiteClosedNote = null
          return note
        },
      },
    })
  }

  /**
   * The agent's side of an opening project or canvas: preview tools, recordings, Gui's MCP
   * server, checkpoints and the chat. False when the opening was superseded meanwhile.
   */
  private async attachChat(
    root: string,
    file: string,
    saved: Awaited<ReturnType<typeof loadHistory>>,
    resources: ProjectResources,
    current: () => boolean,
    board: BoardSession | null,
    holdChat: boolean,
  ) {
    const tools = this.createPreviewTools(resources, current, board)
    this.resources.previewTools = tools
    // A narrated clip's transcript comes in after it's attached: the composer updates it.
    const recordings = new Recordings(root, (clip) => {
      if (current() && this.resources.recordings === recordings)
        this.sendChat(Events.recordingUpdate, clip)
    })
    resources.recordings = recordings
    recordings.retain(
      saved?.turns.flatMap((turn) => turn.recordings?.map((clip) => clip.id) ?? []) ?? [],
    )
    void recordings
      .sweep(() => chatReferences(root).then((found) => found?.recordings ?? null))
      .catch((error: unknown) => console.error('[gui] failed to clean up recordings', error))
    const mcp = await startMcpServer(
      tools,
      recordings,
      // This opening's chat, never the next project's: `resources` empties as it closes.
      {
        turns: (limit) => describeTurns(resources.chat?.snapshot().turns ?? [], limit),
      },
      board
        ? createBoardTools(board, {
            prompt: () => this.promptBoard(),
            open: (id) => this.openFrame(id, 'agent'),
            live: current,
            closed: resources.signal,
          })
        : null,
      (options) => (current() ? this.presence.begin(options) : () => {}),
    ).catch((error: unknown) => {
      console.error('[gui] preview tools unavailable', error)
      return null
    })
    if (!resources.attachMcp(mcp) || !current()) return false
    resources.attachHistory(root, file)

    // Made now, or once the user shows the chat of an opening that began without one.
    const startChat = () => {
      if (!current()) return
      this.startChat(root, file, saved, resources, recordings, current, board)
    }
    if (holdChat) {
      resources.heldChat = startChat
      this.chatHeldHidden = true
      this.patch({ chatVisible: false })
      return true
    }
    // The tab's last opening began without a chat: this one shows it again.
    if (this.chatHeldHidden) {
      this.chatHeldHidden = false
      this.patch({ chatVisible: true })
    }
    startChat()
    return true
  }

  /** The opening's chat: its checkpoints and ChatController, in this tab's chat panel. */
  private startChat(
    root: string,
    file: string,
    saved: Awaited<ReturnType<typeof loadHistory>>,
    resources: ProjectResources,
    recordings: Recordings,
    current: () => boolean,
    board: BoardSession | null,
  ) {
    // Opening doesn't wait for the shell's environment, still loading just after launch:
    // checkpoints' git, the agent and the dev server each wait for it before they spawn.
    const store = join(app.getPath('userData'), 'checkpoints')
    const checkpoints = new Checkpoints(root, store, getShellEnv(), {
      referenced: () => chatReferences(root).then((found) => found?.checkpoints ?? null),
      // A canvas's folders stay, even when undoing its first turn empties them.
      keepDirs: board ? [FRAMES_DIR, 'assets'] : undefined,
    })
    const chat = new ChatController(root, checkpoints, {
      agentId: this.state.agentId,
      docked: getPrefs().chatSidebar,
      saved,
      historyFile: file,
      recordings,
      toolAccess: (onReach) => resources.mcp?.session(onReach) ?? null,
      viewport: () => this.promptViewport(),
      guides: () => this.promptGuides(),
      board: board ? () => this.promptBoard() : undefined,
      startupReport: (tools) => startupReport(this.state, this.getLogs(), tools),
      layout: board ? boardLayout(board, checkpoints, current) : undefined,
    })
    this.bindChat(chat, this.waitingNotice(chat, root, resources))
    resources.chat = chat
    this.panel.untuck()
    chat.setCanSelect(this.canSelect)
    if (board) chat.setCanvasEmpty(board.frames.length === 0)
    this.patch({ agentId: chat.meta.agentId })
    this.sendChat(Events.chatReset, chat.snapshot())
  }

  /** The chat of an opening that began without one starts: the user wants it now. */
  private startHeldChat() {
    const start = this.resources.heldChat
    if (!start) return
    this.resources.heldChat = null
    this.chatHeldHidden = false
    start()
  }

  /**
   * An agent outside Gui asks to open a folder Gui hasn't opened (outside-open.ts): this
   * start-screen tab asks the user. False when they decline, it times out, the tab opens
   * something else or closes, or another request replaces it.
   */
  askToOpenFolder(folder: string, timeoutMs: number): Promise<boolean> {
    this.declineOpenRequest()
    const id = randomUUID()
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => this.answerOpenRequest(id, false), timeoutMs)
      this.openRequest = {
        id,
        finish: (yes) => {
          clearTimeout(timer)
          this.openRequest = null
          if (!this.disposed) this.patch({ openRequest: null })
          resolve(yes)
        },
      }
      this.patch({ openRequest: { id, kind: 'folder', folder } })
    })
  }

  /**
   * An agent outside Gui asks to open a remote dev server origin Gui hasn't trusted yet
   * (`gui_open_url`): this start-screen tab asks the user once without stealing focus.
   */
  askToOpenUrl(
    origin: string,
    url: string,
    title: string | undefined,
    timeoutMs: number,
  ): Promise<boolean> {
    this.declineOpenRequest()
    const id = randomUUID()
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => this.answerOpenRequest(id, false), timeoutMs)
      this.openRequest = {
        id,
        finish: (yes) => {
          clearTimeout(timer)
          this.openRequest = null
          if (!this.disposed) this.patch({ openRequest: null })
          resolve(yes)
        },
      }
      this.patch({
        openRequest: { id, kind: 'url', origin, url, ...(title ? { title } : {}) },
      })
    })
  }

  /** The start screen's answer to `askToOpenFolder`. */
  answerOpenRequest(id: string, yes: boolean) {
    if (this.openRequest?.id === id) this.openRequest.finish(yes)
  }

  private declineOpenRequest() {
    this.openRequest?.finish(false)
  }

  /**
   * System notifications and chimes for cards waiting on the user and finished threads
   * (waiting-notice.ts), for this opening only: clicks once closed or reopened do nothing.
   */
  private waitingNotice(chat: ChatController, root: string, resources: ProjectResources) {
    const generation = resources.generation
    const projectName = () => this.state.board?.name ?? basename(root)
    const notice = new WaitingNotice({
      enabled: () => getPrefs().notifyWhenWaiting,
      doneEnabled: () => getPrefs().notifyWhenDone,
      soundsEnabled: () => getPrefs().soundEffects,
      playSound: (sound) => this.playSound(sound),
      signal: resources.signal,
      onClick: () => resources.ifCurrent(generation, () => this.showWaitingCard()),
    })
    const seen = () => notice.seen()
    this.noticeSeen = seen
    resources.signal.addEventListener(
      'abort',
      () => {
        if (this.noticeSeen === seen) this.noticeSeen = null
      },
      { once: true },
    )
    return {
      cardWaiting: () =>
        notice.cardWaiting({
          waiting: chat.awaitingPermission,
          looking: this.panel.looking,
          kind: chat.oldestPermission()?.item.toolKind === QUESTION_KIND ? 'question' : 'approval',
          agent: agentName(chat.meta.agentId),
          project: projectName(),
        }),
      turnFinished: (turn: Turn) =>
        notice.turnFinished({
          status: turn.status === 'error' ? 'error' : turn.status === 'done' ? 'done' : 'cancelled',
          looking: this.panel.looking,
          agent: agentName(chat.meta.agentId),
          project: projectName(),
        }),
      seen,
      settle: () => notice.settle(chat.awaitingPermission),
    }
  }

  /** Plays one of Gui's synthesized chimes in this window's chrome (or records it in e2e tests). */
  private playSound(sound: GuiSound) {
    if (recordTestSound(sound)) return
    const { win } = this.host
    if (!this.disposed && !win.isDestroyed()) win.webContents.send(Events.playSound, sound)
  }

  /** The waiting notification was clicked: as if the user switched to this tab's card. */
  private showWaitingCard() {
    const { win } = this.host
    if (this.disposed || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    if (!win.isVisible()) showWindow(win)
    focusWindow(win, { steal: true })
    this.host.selectTab(this.id)
    this.panel.focusChat()
  }

  /** What the tab does as its chat changes, turns run and permission cards come up. */
  private bindChat(
    chat: ChatController,
    waiting: {
      cardWaiting(): void
      turnFinished(turn: Turn): void
      seen(): void
      settle(): void
    },
  ) {
    chat.on('meta', (meta) => {
      this.sendChat(Events.chatMeta, meta)
      this.onSelection(meta.selection)
      if (meta.agentId !== this.state.agentId) this.patch({ agentId: meta.agentId })
      this.layout()
      this.host.tabChanged(this, false)
    })
    chat.on('turnUpdate', (update) => this.sendChat(Events.chatTurn, update))
    chat.on('turn', (turn) => {
      // The edited element's highlight would otherwise sit in the next turn's screenshots.
      if (turn.status === 'running') {
        this.cancelRehighlight()
        waiting.seen()
      }
      // Each message starts on the user's app: a website the agent opened before closes, and
      // its session is cleared, before this turn's agent can act on it.
      if (turn.status === 'running' && turn.id !== this.runningTurn) {
        this.runningTurn = turn.id
        // A reply is starting: the floating chat shows the conversation.
        this.panel.showConversation()
        this.closeWebsite()
        this.websiteClosedNote = null
        // The commit line was the last turn's; this one offers its own as it ends.
        if (chat.meta.canvasCommit && chat.meta.canvasCommit.state !== 'committing')
          chat.setCanvasCommit(null)
      }
      // Once the turn ends, the website is the user's to use, and the preview is at their viewport.
      this.holdWebsite()
      if (turn.status !== 'running') this.agentViewport.restore()
      if (
        (turn.status === 'cancelled' || turn.status === 'error') &&
        !this.presence.outsideActive
      ) {
        this.presence.clear()
      }
      // Its variations go once the turn that made them is undone.
      this.variations.onTurn(turn)
      // Working, or a permission card answered: the tab strip shows it.
      this.host.tabChanged(this, false)
      waiting.settle()
    })
    chat.on('reset', (snapshot) => {
      waiting.settle()
      waiting.seen()
      this.sendChat(Events.chatReset, snapshot)
      this.variations.clear()
      // A chat opened from the archive shows; a new one has nothing to show yet, so the
      // floating panel is its message box.
      if (snapshot.turns.length > 0) this.panel.showConversation()
      else this.panel.newConversation()
    })
    chat.on('startupFixEnd', (turn) => {
      // The agent fixed things without getting the app going again itself: Gui does.
      if (turn.status !== 'done' || this.agentRestartedAt >= turn.startedAt) return
      if (startupFailure(this.state) || this.state.devServer.status === 'idle') {
        void this.retryStartup()
      }
    })
    chat.on('attention', () => {
      // Before the panel shows the card: whether the user was looking until now.
      waiting.cardWaiting()
      this.panel.onAttention()
      this.host.tabChanged(this, false)
    })
    chat.on('threadIdle', (turn) => {
      waiting.turnFinished(turn)
    })
    chat.on('turnEnd', (turn) => {
      // The reply stays in view until the user goes back to their app.
      this.panel.showConversation()
      const board = this.resources.board
      if (board && turn.status !== 'running')
        void this.offerCanvasCommit(commitMessage(board.name, turn.prompt))
      if (this.restartAfterTurn) {
        this.restartAfterTurn = false
        void this.restartForChanges()
      }
      // The agent may have switched branches itself.
      void this.refreshBranch()
      if (!this.presence.outsideActive) {
        this.syncPresenceHold()
        // No next step is coming from this turn.
        this.presence.rest()
      }
      this.lingerGuide()
      // The agent may have just set the project up; it's left alone while it works.
      if (this.appWatcher) void this.checkForApp()
      const shown = primaryPick(turn.context)
      if (turn.status === 'done' && shown && turn.changes?.length) {
        const selector = isRegion(shown) ? undefined : shown.selector
        if (this.rehighlightTimer) clearTimeout(this.rehighlightTimer)
        const generation = this.rehighlightGeneration
        this.rehighlightTimer = setTimeout(() => {
          this.rehighlightTimer = null
          // After hot reload: show how it looks now, then point at it again. A queued turn or
          // a pick that started meanwhile still gets this turn's "after", just no highlight,
          // unless that turn has already started on tools: the preview may show its changes.
          if (chat.activeTurnUsedTools()) return
          void this.captureAfter(chat, turn.id, shown).then(() => {
            if (generation === this.rehighlightGeneration) void this.highlightSelector(selector)
          })
        }, REHIGHLIGHT_DELAY_MS)
      }
    })
  }

  /**
   * Opening a folder must not run its scripts until the user has seen them. Nothing pops up:
   * the setup card shows what runs, and its button (`agreeToStart`, with the id of what it
   * showed) is the user agreeing, to running the project and to the agent working in it.
   * Installing runs package scripts too, so it's agreed to on the same card. A trusted
   * project asks again when what it runs changed since the user agreed, whoever changed it
   * (the agent too) and whatever starts it; an install asks about install scripts they
   * haven't seen. The agent's own restart (`agentStarting`) can't agree: it asks in a sheet
   * that doesn't agree on Return, and the card stays if the user says no.
   */
  private async confirmScripts(
    project: ProjectInfo,
    installs: InstallTarget[],
    agreed: string | null,
  ) {
    const installing = installs.length > 0
    const now = await scriptsOf(project)
    const ask = (consent: ShownConsent, scripts: TrustedScripts) =>
      this.askOnCard(project, consent, scripts, agreed, now.start)
    if (await isTrusted(project.root)) {
      const saved = await trustedScripts(project.root)
      // Trusted before Gui kept what was agreed to: what it runs now is what was agreed.
      if (!saved) {
        await this.keepScripts(project.root, agreedScripts(now, true, null))
        return this.agreed()
      }
      const picked = !!project.appDir && getPrefs().apps[project.root] === project.appDir
      const changed = startChanged(project, now, saved, picked)
      const installsChanged = installing ? changedInstalls(saved.installs, now.installs) : []
      if (!changed && installsChanged.length === 0) {
        const agreed = agreedScripts(now, installing, saved)
        if (JSON.stringify(agreed) !== JSON.stringify(saved)) {
          await this.keepScripts(project.root, agreed)
        }
        return this.agreed()
      }
      const changes = [
        ...(changed
          ? [`The dev server, ${this.startDescription(project)}:\n${this.startScript(project)}`]
          : []),
        ...installsChanged.map((key) => this.installScript(project, now, key)),
      ]
      const install = installing
        ? `\n\nGui will install dependencies (${this.installDescription(installs)}) and start it.`
        : ''
      return ask(
        {
          action: installing ? 'install' : 'start',
          changed: true,
          details: `Since you last started it, ${changes.length > 1 ? 'these changed' : 'this changed'}:\n\n${changes.join('\n\n')}${install}`,
        },
        agreedScripts(now, installing, saved),
      )
    }

    // Scripts and folder names come from the project: shown cleaned up and cut short.
    const start = `Then it starts the dev server, ${this.startDescription(project)}:\n\n${this.startScript(project)}`
    const scripts = Object.keys(now.installs).map((key) => this.installScript(project, now, key))
    const install = installing
      ? `Gui installs dependencies (${this.installDescription(installs)}).${scripts.length ? ` Installing runs:\n\n${scripts.join('\n\n')}` : ''}\n\n`
      : ''
    return ask(
      {
        action: installing ? 'install' : 'start',
        changed: false,
        details: `${install}${installing ? start : start.replace('Then it starts', 'Gui starts')}\n\n${AGENT_TOO}`,
      },
      agreedScripts(now, installing, null),
    )
  }

  /**
   * With nothing to start yet (a folder with no dev script), the card asks only to let the
   * agent work here. Agreeing keeps nothing as agreed to run: a dev script written later asks.
   */
  private async confirmFolder(project: ProjectInfo, agreed: string | null) {
    if (await isTrusted(project.root)) return this.agreed()
    const scripts = (await trustedScripts(project.root)) ?? NOTHING_AGREED
    const consent: ShownConsent = { action: 'trust', changed: false, details: AGENT_TOO }
    return this.askOnCard(project, consent, scripts, agreed, null)
  }

  /**
   * Agreed when the user pressed the card's button for exactly what it shows now. Otherwise
   * the card shows it (the same id while it's the same), and nothing runs. The agent's
   * restart asks in a sheet instead, once per change and not while the card already asks.
   */
  private async askOnCard(
    project: ProjectInfo,
    consent: ShownConsent,
    scripts: TrustedScripts,
    agreed: string | null,
    start: string | null,
  ) {
    const key = JSON.stringify([consent, scripts])
    const shown = this.consent?.key === key ? this.consent : null
    if (agreed !== null && shown?.id === agreed) {
      await agreeTo(project.root, scripts)
      return this.agreed()
    }
    const fromAgent = this.agentStarting > 0
    // Only a trusted project's changed scripts, and once: an untrusted one waits on the card.
    if (fromAgent && start !== null && start === this.declinedStart) {
      this.agentDeclined = 'declined'
    } else if (fromAgent && consent.changed && !shown) {
      const name = promptName(project.name)
      const yes = await this.askToTrust(
        project.root,
        {
          message: `${name}'s scripts changed`,
          detail: `Your agent is restarting your app. ${consent.details}\n\nIt runs code on ${YOUR_COMPUTER}. Only start projects you trust.`,
          buttons: [
            consent.action === 'install' ? 'Install and Start' : 'Start Dev Server',
            'Not Now',
          ],
          // The agent asked, not the user: Return mustn't be what agrees.
          defaultId: 1,
        },
        scripts,
      )
      if (yes) return this.agreed()
      this.declinedStart = start
      this.agentDeclined = 'declined'
    } else if (fromAgent) {
      this.agentDeclined ||= 'waiting'
    }
    if (this.disposed) return false
    this.consent = { id: shown?.id ?? randomUUID(), key }
    if (this.state.setup?.consent?.id !== this.consent.id) {
      this.patchSetup({ consent: { ...consent, id: this.consent.id } })
    }
    return false
  }

  /** Nothing (more) to agree to: the card goes. */
  private agreed() {
    this.consent = null
    this.declinedStart = null
    if (this.state.setup?.consent) this.patchSetup({ consent: null })
    return true
  }

  /**
   * What starting the project runs, for the trust prompt: cut short past the limit, with
   * the package.json that has all of it named. A start command set in Gui is in no file to
   * read, so it is shown whole, as it was when it was set.
   */
  private startScript(project: ProjectInfo) {
    const text = project.devScript ?? project.devCommand ?? ''
    if (project.custom) return promptText(text, MAX_START_COMMAND)
    return promptText(text, undefined, packageFile(project.appDir))
  }

  /** "postinstall: patch-package", an install script for the trust prompt, as `startScript`. */
  private installScript(project: ProjectInfo, now: CurrentScripts, key: string) {
    // The app's own are keyed "folder: name" (`installScriptsOf`); the root's by name alone.
    const file = packageFile(key.includes(': ') ? project.appDir : null)
    return `${promptName(key)}: ${promptText(now.installs[key] ?? '', undefined, file)}`
  }

  /** "bun run dev in apps/web", project text cleaned up. */
  private startDescription(project: ProjectInfo) {
    const command = promptName(project.devCommand ?? '')
    return project.appDir ? `${command} in ${promptName(project.appDir)}` : command
  }

  /** "bun install", or "bun install, then npm install in web". */
  private installDescription(installs: InstallTarget[]) {
    return installs
      .map((target) =>
        target.dir
          ? `${installCommand(target.packageManager)} in ${promptName(target.dir)}`
          : installCommand(target.packageManager),
      )
      .join(', then ')
  }

  /** Records what the user agreed to run (or ran unchanged). */
  private async keepScripts(root: string, scripts: TrustedScripts): Promise<void> {
    await recordTrustedScripts(root, scripts).catch((error: unknown) =>
      console.error('[gui] failed to keep the trusted scripts', error),
    )
  }

  /** The trust prompt; agreeing trusts the project from then on, and keeps `scripts`. */
  private askToTrust(
    root: string,
    options: MessageBoxOptions,
    scripts: TrustedScripts | null = null,
  ) {
    if (this.disposed) return Promise.resolve(false)
    return askToTrust(root, options, this.host.win, scripts)
  }

  /**
   * A project with no dev script yet, like a new empty one, gets one once the agent (or the
   * user) writes its package.json. Gui starts it then, instead of waiting for a reopen.
   */
  private watchForApp(root: string) {
    try {
      this.appWatcher = watch(root, (_event, name) => {
        if (name && name !== 'package.json') return
        if (this.appCheckTimer) clearTimeout(this.appCheckTimer)
        this.appCheckTimer = setTimeout(() => {
          this.appCheckTimer = null
          void this.checkForApp()
        }, APP_CHECK_DELAY_MS)
      })
      this.appWatcher.on('error', () => this.stopWatchingForApp())
    } catch (error) {
      console.error('[gui] could not watch the project for a dev script', error)
    }
  }

  private stopWatchingForApp() {
    this.appWatcher?.close()
    this.appWatcher = null
    if (this.appCheckTimer) clearTimeout(this.appCheckTimer)
    this.appCheckTimer = null
  }

  /**
   * Looks again for something to start. Not mid-turn: the agent is likely still writing the
   * project and installing it, and the turn's end looks again.
   */
  private async checkForApp() {
    const devServer = this.resources.devServer
    const root = this.state.project?.root
    if (!devServer || !root || this.resources.chat?.turnRunning) return
    const { project, apps, choosing } = await resolveProject(root, getPrefs().apps[root] ?? null)
    if (!project.devCommand && !choosing) return
    const setup = await detectSetup(project, choosing ? apps : null)
    if (devServer !== this.resources.devServer || !this.appWatcher) return
    this.stopWatchingForApp()
    this.apps = apps
    devServer.setCwd(appRoot(project))
    this.patch({ project, setup })
    this.showSavedTarget()
    void this.setUpAndStart()
  }

  private disposeProjectResources() {
    const root = this.projectRoot
    this.dropVoice()
    this.stopSelecting()
    this.agentViewport.restore(false)
    // A website the project's agent opened goes with it, and its session is cleared.
    this.closeWebsite()
    this.presence.clear()
    this.variations.clear()
    this.opening = null
    this.openingKind = null
    this.openingRemote = null
    this.openedOutside = false
    this.feedbackCallback = null
    this.clearFeedbackNotice()
    this.clearFeedbackWaiters()
    this.stopWatchingForApp()
    this.declinedStart = null
    this.consent = null
    this.startedSignature = null
    this.restartAfterTurn = false
    this.autoRestarts = []
    this.cancelRehighlight()
    if (this.rehighlightTimer) clearTimeout(this.rehighlightTimer)
    this.rehighlightTimer = null
    const closed = retireProject(root, this.resources.dispose())
    this.apps = []
    return closed
  }

  /**
   * Ends Design mode and forgets what it picked: the overlay and its timer, the phone's
   * picking, the picks and their nodes. Safe to call when it isn't on.
   */
  private stopSelecting() {
    this.picker.stop()
    this.phonePicking.abort()
    this.phonePicking = new AbortController()
    this.phonePicked.clear()
    this.shownSelection = []
    this.pickedNodes.clear()
    this.droppedPicks.clear()
    this.remoteSelection = []
    this.activeNoteDraft = null
    this.clickPick = null
    if (this.state.preview.selecting) {
      this.state = { ...this.state, preview: { ...this.state.preview, selecting: false } }
    }
  }

  closeProject() {
    const wasRemote = this.state.remote !== null
    const closed = this.disposeProjectResources()
    this.problems.clear()
    void this.inspector.clearHighlight()
    this.preview.setVisible(false)
    // For remote previews, switch back to the local partition (destroying the remote WebContents)
    // so a `beforeunload` handler on an untrusted page cannot block teardown or outlive revocation.
    if (wasRemote) {
      this.ensurePreviewPartition(PREVIEW_PARTITION)
    } else if (this.state.preview.url !== null) {
      // Unload the previous app, if one was ever loaded. A project opened at launch gets here
      // while the constructor's blank page is still committing; a second blank load then swaps
      // the renderer's frame, and Chromium crashes the renderer in that swap when a DevTools
      // client (Playwright at launch) is still attaching to the new page.
      this.preview.webContents.loadURL('about:blank').catch(() => undefined)
    }
    this.patch({
      project: null,
      remote: null,
      // The start screen shows the default agent, and the next project's chat starts on it.
      agentId: getPrefs().agentId,
      setup: null,
      devServer: idleDevServer(),
      drawer: closedDrawer(),
      board: null,
      branch: null,
      preview: {
        ...this.state.preview,
        // A canvas frame's own size goes with its canvas; a project has devices only.
        viewport: isCustomViewport(this.state.preview.viewport)
          ? 'desktop'
          : this.state.preview.viewport,
        ...WEB_TARGET,
        url: null,
        error: null,
        visible: false,
        selecting: false,
      },
    })
    return closed
  }

  // Dev server

  /** From the UI; an untrusted project still shows its scripts on the card and waits. */
  startDevServer() {
    void this.setUpAndStart()
  }

  /**
   * The setup card's button: the user agrees to what it showed (`id`), which trusts the
   * project and keeps what it runs, then it starts. A card that has changed since is shown
   * again instead.
   */
  agreeToStart(id: string) {
    if (this.consent?.id === id) void this.setUpAndStart(id)
  }

  stopDevServer() {
    const devServer = this.resources.devServer
    if (!devServer) return
    void this.stillPreview(() => devServer.stopAndWait())
  }

  /**
   * The app's server is stopping or stopped: its page no longer updates, so it goes, and a
   * picture of it stays dimmed under the card that says so (`PreviewState.still`), with the
   * page's tools off. Only the app's own page, while it's on screen. With `stop` (the user's
   * Stop) the picture is taken first, then the server stops, then the page goes; otherwise
   * the server quit, its status waiting on the picture (`heldExit`), and a server back by then
   * (a restart) goes on with the page.
   */
  private async stillPreview(stop?: () => Promise<void>) {
    const shown = this.appPageShown()
    const resources = this.resources
    const generation = resources.generation
    const held = this.heldExit
    // A phone shows in the page's place, so there's no picture of the page to leave.
    const image =
      shown && !this.showsPhone
        ? await Promise.race([
            this.preview.webContents.capturePage().catch(() => null),
            sleep(STILL_CAPTURE_MS, null),
          ])
        : null
    if (stop) await stop()
    if (!resources.stillCurrent(generation) || this.disposed) return
    if (stop) {
      if (!shown || this.state.devServer.status !== 'idle') return
    } else {
      // The server quit: its status, held back meanwhile (`heldExit`, only while the page is
      // shown), goes out with the picture. A change since (a restart) sent its own instead.
      if (!held || this.heldExit !== held) return
      this.heldExit = null
    }
    const devServer = stop || !held ? {} : { devServer: held.state }
    const narrow =
      image && !image.isEmpty() && image.getSize().width > STILL_WIDTH
        ? image.resize({ width: STILL_WIDTH, quality: 'good' })
        : image
    const still =
      narrow && !narrow.isEmpty() && !this.showsPhone
        ? `data:image/jpeg;base64,${narrow.toJPEG(STILL_QUALITY).toString('base64')}`
        : null
    this.patchPreview({ visible: false, selecting: false, loading: false, still }, devServer)
  }

  /** The app's own page is on screen: not a website over it, nor a canvas's frame. */
  private appPageShown() {
    const { visible, website } = this.state.preview
    const url = this.preview.webContents.getURL()
    return visible && !website && !this.resources.board && this.isAllowedPreviewUrl(url)
  }

  /** Restart, from the UI: from the top, so changed scripts, packages and settings are used. */
  restartDevServer() {
    void this.retryStartup()
  }

  resizeLogs(cols: number, rows: number) {
    this.resources.devServer?.resize(cols, rows)
  }

  // Drawer: the dev server's output and the terminals

  /**
   * ⌘J: opens the drawer on the tab it showed last (the first time, a terminal, started now if
   * there's none yet) and puts the keyboard in it; open, closes it.
   */
  toggleDrawer() {
    const terminals = this.resources.terminals
    // A canvas or remote preview has no local dev server or terminals.
    if (this.resources.board || this.state.remote) return shell.beep()
    if (!terminals) return
    // In focus mode it's hidden whatever its setting: ⌘J brings it back, with the rest.
    if (this.state.drawer.open && !this.host.focusMode) return this.setDrawerOpen(false)
    this.showDrawer(this.state.drawer.tab ?? terminals.list()[0]?.id ?? terminals.create(), true)
  }

  /** Opened, it shows the tab it showed last; the dev server's output the first time. */
  setDrawerOpen(open: boolean) {
    if (open && (this.resources.board || this.state.remote)) return
    if (open) this.showDrawer(this.state.drawer.tab ?? 'server')
    else this.patchDrawer({ open: false })
  }

  /** "Show logs" (the status menu, the crash bar, the canvas's cards): the dev server's output. */
  showLogs() {
    this.showDrawer('server')
  }

  selectDrawerTab(tab: DrawerTab) {
    this.showDrawer(tab)
  }

  newTerminal() {
    const id = this.resources.terminals?.create()
    if (id) this.showDrawer(id, true)
  }

  /** Ends the terminal's shell; if it was showing, the drawer shows its neighbor instead. */
  closeTerminal(id: TerminalId) {
    const terminals = this.resources.terminals
    if (!terminals?.has(id)) return
    if (this.state.drawer.tab === id) {
      this.patchDrawer({ tab: drawerNeighbor(terminals.list(), id) })
    }
    terminals.close(id)
  }

  restartTerminal(id: TerminalId) {
    this.resources.terminals?.restart(id)
  }

  terminalOutput(id: TerminalId) {
    return this.resources.terminals?.output(id) ?? { id, data: '', end: 0 }
  }

  writeTerminal(id: TerminalId, data: string) {
    this.resources.terminals?.write(id, data)
  }

  resizeTerminal(id: TerminalId, cols: number, rows: number) {
    this.resources.terminals?.resize(id, cols, rows)
  }

  clearTerminal(id: TerminalId) {
    this.resources.terminals?.clear(id)
  }

  /** The drawer has drawn a view's output up to `end`: the dev server's, or a terminal's. */
  ackOutput(id: string, end: number) {
    if (id === this.resources.devServer?.output.id) this.resources.devServer.output.ack(end)
    else if (isTerminalId(id)) this.resources.terminals?.ack(id, end)
  }

  /**
   * Only the drawer tab on screen streams its output to the chrome: in the window's active
   * tab, with the drawer open and not hidden by focus mode. Everything else keeps running, and
   * main keeps what it prints for the drawer to catch up on when it shows it (output.ts).
   */
  private syncDrawerOutput() {
    const { open, tab } = this.state.drawer
    const onScreen = open && !this.host.focusMode && this.host.isActive(this) && !this.disposed
    const shown = onScreen ? (tab ?? 'server') : null
    this.resources.devServer?.output.setShown(shown === 'server')
    this.resources.terminals?.show(shown === 'server' ? null : shown)
  }

  /** Only a tab the drawer has: the dev server's output, or one of this project's terminals. */
  private showDrawer(tab: DrawerTab, focus = false) {
    if (!this.resources.terminals || (tab !== 'server' && !this.resources.terminals.has(tab)))
      return
    this.leaveFocusMode()
    this.patchDrawer({ open: true, tab })
    if (focus) this.focusDrawer(tab)
  }

  /** Puts the keyboard in a drawer tab, which the window's chrome draws. */
  private focusDrawer(tab: DrawerTab) {
    if (!this.host.isActive(this)) return
    // Focusing web contents also raises its window, which a background one mustn't.
    if (this.host.win.isFocused()) this.host.win.webContents.focus()
    this.send(Events.drawerFocus, tab)
  }

  private patchDrawer(patch: Partial<DrawerState>) {
    // Opening or closing it moves the canvas's edge, and the preview with it (in focus mode
    // it's hidden either way).
    const { open } = patch
    if (open !== undefined && open !== this.state.drawer.open && !this.host.focusMode) {
      this.morphLayout('drawer')
    }
    this.patch({ drawer: { ...this.state.drawer, ...patch } })
  }

  private onDevServer(state: DevServerState) {
    this.sendPhoneUrl(state)
    const held = this.heldExit
    if (held?.generation === this.resources.generation && state.status === 'exited') {
      held.state = state
      return
    }
    this.heldExit = null
    const was = this.state.devServer.status
    const wasRunning = was === 'running'
    // Ended before the app came up: its command exited, or couldn't be run at all.
    if (state.status === 'exited' && was === 'starting') {
      this.countStartFailure(state.exitCode === null ? 'other' : 'exited')
    }
    // Its page on screen: the card that says it stopped comes with the picture of the page.
    if (state.status === 'exited' && wasRunning && this.appPageShown()) {
      this.heldExit = { state, generation: this.resources.generation }
      void this.stillPreview()
      return
    }
    this.patch({ devServer: state })
    this.endLostSelecting()
    if (state.status === 'running' && state.url && !wasRunning) {
      track('preview_opened')
      if (!this.inExpoGo) void this.loadPreview(state.url)
      // Its web page is a build of its own, which nobody sees yet; an earlier one is stale.
      else if (this.state.preview.url) {
        this.preview.webContents.loadURL('about:blank').catch(() => undefined)
        this.patchPreview({ url: null, error: null, visible: false })
      }
    } else if (state.status === 'exited') {
      // It never came up, or it wasn't the app's own page on screen: no picture to take.
      this.patchPreview({ selecting: false, loading: false })
    }
  }

  // Preview

  navigate(input: string) {
    // The user typing an address goes back to their own preview.
    this.backToApp()
    const base = this.state.remote?.url ?? this.state.devServer.url ?? this.state.preview.url
    const trimmed = input.trim()
    // `localhost:5173/x` would otherwise parse as the scheme "localhost:".
    const withScheme = /^[\w.-]+:\d+(\/|$)/.test(trimmed) ? `http://${trimmed}` : trimmed
    let url: string
    try {
      url = new URL(withScheme, base ?? undefined).toString()
    } catch {
      return
    }
    if (!/^https?:/.test(url)) return
    // Remote preview tabs are strictly locked to their approved origin.
    if (this.state.remote && !this.isAllowedPreviewUrl(url)) {
      shell.beep()
      return
    }
    void this.loadPreview(url)
  }

  back() {
    if (this.website || this.showsPhone) return
    const history = this.preview.webContents.navigationHistory
    if (this.canNavigateHistory(-1)) history.goBack()
  }

  forward() {
    if (this.website || this.showsPhone) return
    const history = this.preview.webContents.navigationHistory
    if (this.canNavigateHistory(1)) history.goForward()
  }

  private canNavigateHistory(offset: -1 | 1) {
    if (!this.state.preview.url) return false
    const history = this.preview.webContents.navigationHistory
    if (!history.canGoToOffset(offset)) return false
    return history.getEntryAtIndex(history.getActiveIndex() + offset)?.url !== 'about:blank'
  }

  reload() {
    if (this.reopenOnPhone()) return
    if (this.website) return this.website.view.webContents.reload()
    if (!this.state.preview.url) return
    if (this.preview.webContents.getURL() === 'about:blank') {
      void this.loadPreview(this.state.preview.url)
    } else this.preview.webContents.reload()
  }

  /** Reloads without the cache, for a change a normal reload keeps serving stale. */
  hardReload() {
    if (this.reopenOnPhone()) return
    if (this.website) return this.website.view.webContents.reloadIgnoringCache()
    if (!this.state.preview.url) return
    if (this.preview.webContents.getURL() === 'about:blank') {
      void this.loadPreview(this.state.preview.url)
    } else this.preview.webContents.reloadIgnoringCache()
  }

  /** Agent-callable preview device switch/query, respecting project lifetime and simulator boot. */
  private switchPreviewDevice(target?: PreviewTarget): Promise<string> {
    const { resources } = this
    return switchPreviewDevice(
      {
        resources,
        hasProject: () => Boolean(this.state.project && (resources.devServer || this.state.remote)),
        currentTarget: () => this.state.preview.target,
        availableDevices: () => this.state.preview.devices,
        unavailableReason: (kind) => deviceUnavailable(kind),
        openWebsiteUrl: () => (this.website && !this.website.closed ? this.website.url : null),
        closeWebsite: () => {
          this.closeWebsite()
          this.websiteClosedNote = null
        },
        phoneShown: () => this.phoneShown,
        hasPhoneUrl: () => this.phoneUrl() !== null,
        isExpo: () => Boolean(this.state.project?.expo),
        setTarget: (next, remember) => this.setPreviewTarget(next, remember),
      },
      target,
      AGENT_START_WAIT_MS,
    )
  }

  /** The user's choice of the web page or a phone, kept for the project; a failed phone tries again. */
  setPreviewTarget(target: PreviewTarget, remember = true) {
    const { project, preview, remote } = this.state
    // A canvas has no app to show on a phone.
    if (!project || (!this.resources.devServer && !remote)) return shell.beep()
    if (target !== 'web' && !preview.devices.includes(target)) return
    // The page goes out of sight: the keyboard mustn't stay in it.
    if (target !== 'web' && this.preview.webContents.isFocused()) this.host.win.webContents.focus()
    if (remember && !remote) savePreviewTarget(project.root, target)
    this.showTarget(target)
    this.layout()
  }

  /**
   * What the project's preview was last chosen to be; until then, an Expo or native app is on an
   * iPhone, unless its Mac app shows on the page.
   */
  private showSavedTarget() {
    const { project, preview } = this.state
    if (!project) return
    const onPhone = project.expo || (project.native && !project.native.desktop)
    const target = getPrefs().previewTargets[project.root] ?? (onPhone ? 'iphone' : 'web')
    if (target !== preview.target) this.showTarget(target)
  }

  private showTarget(target: PreviewTarget) {
    const { resources } = this
    const { device } = resources
    if (target === 'web' || !this.state.preview.devices.includes(target)) {
      resources.closeDevice()
      if (this.state.preview.target !== 'web') {
        this.patchPreview(WEB_TARGET)
        this.syncPresenceHold()
      }
      const url = runningUrl(this.state.devServer)
      // With the app in Expo Go, its web page wasn't loaded.
      if (url && this.state.project?.expo && !this.state.preview.url) void this.loadPreview(url)
      return
    }
    if (device?.kind === target && !device.over) return
    resources.closeDevice()
    // The picture of a stopped app's page would cover the phone.
    this.patchPreview({ ...WEB_TARGET, target, still: null })
    this.syncPresenceHold()
    this.sendPhoneUrl()
  }

  /** Boots the phone the preview is on: once there's an app to show, and not again if it fails. */
  private startPhone() {
    const { resources } = this
    const { target } = this.state.preview
    if (target === 'web' || resources.device || !resources.active) return
    const changed = (state: DeviceState, { id }: DeviceSession) => {
      if (!this.disposed) this.patchPreview({ device: state, deviceSession: id, still: null })
    }
    const open: OpenApp = async (url, phone) => {
      const { project } = this.state
      if (project?.native) {
        const driver = await openNativeApp(url, phone)
        if (!driver || phone.signal.aborted) return
        const views = new NativeViews(project.root, async () => {
          const device = resources.device
          return device?.state.status === 'running' ? device.describe() : null
        })
        phone.signal.addEventListener('abort', () => views.close(), { once: true })
        resources.nativeViews = views
        return
      }
      if (!project?.expo) return openPage(url, phone)
      const driver = await openExpoApp(url, phone, project)
      const device = driver?.named()
      if (!device || phone.signal.aborted) return
      let views = resources.expoViews
      if (!views) {
        const opened = new ExpoViews(project.root, () => resources.device?.reopen())
        phone.signal.addEventListener('abort', () => opened.close(), { once: true })
        resources.expoViews = views = opened
      }
      views.open(Number(new URL(url).port) || 80, device)
    }
    showDevice(resources, target, createDriver(target), changed, track, open)
  }

  /**
   * The app's address to the phone, when it changed: the agent may have opened another of its
   * pages there meanwhile. The phone starts with the first.
   */
  private sendPhoneUrl(devServer = this.state.devServer) {
    const url = this.phoneUrl(devServer)
    // A page elsewhere, typed, isn't opened on a phone, which shows in its place all the same.
    if (url || this.state.preview.visible) this.startPhone()
    const { device } = this.resources
    if (!device || (this.phoneSent?.device === device && this.phoneSent.url === url)) return
    this.phoneSent = { device, url }
    if (!url) this.resources.expoViews?.close()
    device.setUrl(url)
  }

  /** The app's address for a phone: its server's, remote preview URL, or the one the user typed. */
  private phoneUrl(devServer = this.state.devServer) {
    const { visible, selectable, url } = this.state.preview
    if (this.state.remote)
      return (url && this.isAllowedPreviewUrl(url) ? url : null) ?? this.state.remote.url
    return runningUrl(devServer) ?? (visible && selectable ? url : null)
  }

  /** Reload, with the app on a phone: its page opens there again. */
  private reopenOnPhone() {
    const { device } = this.resources
    if (!this.showsPhone || device?.state.status !== 'running' || !this.phoneUrl()) return false
    device.reopen()
    return true
  }

  /** A phone is in the web page's place, or on its way there. */
  get showsPhone() {
    return this.state.preview.target !== 'web'
  }

  /** The app is an Expo one, and on a phone. */
  private get inExpoGo() {
    return this.showsPhone && !!this.state.project?.expo
  }

  /** The app is in sight, or (in Expo Go) the phone it would be on says why not. */
  private get appShown() {
    if (!this.inExpoGo) return this.state.preview.visible
    return this.phoneShown || (this.resources.device?.over ?? false)
  }

  /** The phone's screen is on the canvas: it's running, and so is the app. */
  private get phoneShown() {
    const { device } = this.resources
    return this.showsPhone && device?.state.status === 'running' && this.phoneUrl() !== null
  }

  /** The phone as the agent's tools use it; null while the preview is a page's. */
  private shownPhone(): ShownPhone | null {
    const { target } = this.state.preview
    if (target === 'web') return null
    return {
      name: DEVICE_NAMES[target],
      session: this.resources.device,
      shown: this.phoneShown,
    }
  }

  /** The preview shows a page, not a phone. */
  get pageShown() {
    return this.state.preview.visible && !this.showsPhone
  }

  /** Sends the phone's frames to `port`; false when `session` isn't the phone shown. */
  watchDevice(session: string, port: FramePort) {
    const { device } = this.resources
    if (device?.id !== session || device.over) return false
    device.watch(port)
    return true
  }

  deviceInput(session: string, input: DeviceInput) {
    const { device } = this.resources
    if (device?.id !== session) return
    // Using the app: the floating chat gets out of its way, as it does for the page's.
    if (input.kind === 'text') this.panel.leftChat(true)
    else if (input.kind === 'touch' && input.phase === 'down') {
      this.panel.leftChat(true)
      this.panel.pagePressed()
    }
    device.windowInput(input)
  }

  /** The user's pick (toolbar, View menu, ⌃1–⌃4): theirs, and the agent's checks come back to it. */
  setViewport(viewport: Viewport) {
    if (!this.canShow(viewport)) return
    this.agentViewport.userChose()
    // A viewport is the web page's: choosing one leaves the phone.
    const fromPhone = this.showsPhone
    if (fromPhone) this.setPreviewTarget('web')
    this.showViewport(viewport, !fromPhone)
  }

  private showViewport(viewport: Viewport, morph: boolean) {
    if (morph && viewport !== this.state.preview.viewport) this.morphLayout('viewport')
    this.patchPreview({ viewport })
    this.layout()
  }

  /**
   * The agent's check at `width` (preview_screenshot): the preview resizes into that viewport
   * as the user's pick would, `run` captures it there, and the user's viewport comes back a
   * moment after the last check (agent-viewport.ts). When the preview can't move in sight
   * (hidden, a sheet over it, picking, a website over it), `run` emulates the width alone.
   */
  private atWidth<T>(width: number, run: () => Promise<T>, current: () => boolean): Promise<T> {
    if (!current()) return run()
    // The agent has moved on from pointing: its pointer goes, so the preview can resize in
    // sight. (A website over the app keeps its own; the app's page doesn't morph under it.)
    if (this.picker.guiding) {
      this.clearGuideEnd()
      this.picker.endGuide()
    }
    if (!this.morphEligible()) return run()
    this.agentViewportOutside = this.presence.outsideActive
    return this.agentViewport.check(viewportForWidth(width), () => {
      if (!current()) throw new Error('The project was closed')
      return run()
    })
  }

  /**
   * View → Zoom In (`step` 1), Zoom Out (-1) or Actual Size (0), for the viewport shown: the
   * page, or a device frame's scale. The page keeps its CSS size either way. `morph` false (a
   * keyboard shortcut) lands it at once, unless a morph is already under way.
   */
  zoom(step: 1 | -1 | 0, morph = true) {
    // On a canvas's board, the board zooms.
    if (this.resources.board && !this.resources.board.openId) {
      this.send(Events.board, { type: 'zoom', step })
      return
    }
    if (this.showsPhone) return shell.beep()
    const { viewport } = this.state.preview
    const zoom = this.zoomOf(viewport)
    const next = zoomed(viewport, this.previewArea(), zoom, step)
    if (next === undefined) return shell.beep()
    if (next !== zoom && morph) this.morphLayout('zoom')
    this.zooms = { ...this.zooms, [viewport]: next }
    this.patchPreview({ zoom: this.zoomOf('desktop') ?? 1 })
    this.layout()
  }

  toggleDevTools() {
    this.preview.webContents.toggleDevTools()
  }

  /**
   * Ends the window's focus mode for something that needs the chrome or the chat; only from
   * the tab it shows (a card in a background tab waits there).
   */
  leaveFocusMode() {
    if (this.host.isActive(this)) this.host.setFocusMode(false)
  }

  /**
   * Edit → Find in the app's page: a new search for `text` (`fresh`), or its next match
   * (`forward`) or the previous one. Chromium highlights them; the count goes to the chrome.
   */
  findInPage(text: string, forward: boolean, fresh: boolean) {
    const page = this.preview.webContents
    if (page.isDestroyed()) return
    if (!text) return this.stopFindInPage()
    page.findInPage(text, { forward, findNext: fresh })
  }

  /** The find bar closed: the highlights go, the match it showed stays selected. */
  stopFindInPage() {
    const page = this.preview.webContents
    if (!page.isDestroyed()) page.stopFindInPage('keepSelection')
  }

  /** The keyboard to the page (focus mode, where Esc on it ends focus mode). */
  focusPreview() {
    // A phone is drawn by the window's own page.
    if (this.showsPhone) return this.host.win.webContents.focus()
    this.pageKeyboard().focus()
  }

  /** Returns keyboard focus from the dragged/caught bubble to the picker, page, or window. */
  focusPage() {
    if (!this.host.isActive(this) || !this.host.win.isFocused()) return
    if (this.picker.picking && this.picker.view.getVisible()) {
      this.picker.view.webContents.focus()
      return
    }
    if (this.showsPhone) {
      this.host.win.webContents.focus()
      return
    }
    const page = this.website?.view ?? this.preview
    if (page.getVisible()) {
      this.pageKeyboard().focus()
      return
    }
    this.host.win.webContents.focus()
  }

  /** What takes the keyboard for the page: a website's overlay while the agent's turn holds it. */
  private pageKeyboard() {
    const website = this.website
    if (website?.picker.holding && website.picker.view.getVisible())
      return website.picker.view.webContents
    return (website?.view ?? this.preview).webContents
  }

  /**
   * F6 and ⇧F6: the keyboard to the next pane on screen, or with `step` -1 the previous one,
   * wrapping around: the chrome, the preview, the chat. Tab stays inside each, as in a browser.
   */
  focusPane(step: 1 | -1) {
    if (!this.host.isActive(this) || !this.host.win.isFocused()) return
    const chrome = this.host.win.webContents
    const panes = [{ contents: chrome, focus: () => chrome.focus() }]
    const page = this.website?.view ?? this.preview
    if (page.getVisible())
      panes.push({ contents: this.pageKeyboard(), focus: () => this.focusPreview() })
    if (this.chatView.getVisible() && !this.panel.popoutWindow)
      panes.push({ contents: this.chatView.webContents, focus: () => this.panel.focusChat() })
    const at = panes.findIndex((pane) => pane.contents.isFocused())
    const from = at === -1 ? (step === 1 ? panes.length - 1 : 0) : at
    panes[(from + step + panes.length) % panes.length].focus()
  }

  private async loadPreview(url: string) {
    this.patchPreview({ url, error: null })
    try {
      await this.preview.webContents.loadURL(url)
    } catch {
      // did-fail-load reports the error state
    }
  }

  private bindPreview() {
    const wc = this.preview.webContents
    const activeWc = () => !this.disposed && wc === this.preview.webContents
    // Edit → Find's matches, for the find bar to count.
    wc.on('found-in-page', (_event, { activeMatchOrdinal, matches }) => {
      if (!activeWc()) return
      const result: FindResult = { active: activeMatchOrdinal, total: matches }
      this.host.sendChrome(this, Events.findResult, result)
    })
    wc.on('did-start-loading', () => {
      if (activeWc()) this.patchPreview({ loading: true })
    })
    wc.on('did-stop-loading', () => {
      if (!activeWc()) return
      this.keepKeyboard()
      this.keyboardBeforeLoad = null
      this.patchPreview({ loading: false })
      // The open frame's page loaded: it didn't hang the preview on its way in.
      const board = this.resources.board
      if (board?.openId && board.frameAt(this.committedUrl) === board.openId) this.clearFrameCheck()
    })
    // A new document is on its way: whatever failed before is behind it. (Same-document
    // navigations, such as HMR's and the router's, keep the page they're on.)
    wc.on('did-start-navigation', (event) => {
      if (!activeWc() || !event.isMainFrame || event.isSameDocument) return
      this.loadFailed = false
      // An edit in place goes with its page.
      this.textEdit = null
      this.keyboardBeforeLoad = this.keyboardOwner()
    })
    // Loading a new document takes the keyboard from whichever view had it (such as the
    // chat's message box mid-sentence when hot reload falls back to a full reload), as it
    // starts and again as it commits, so it's given straight back each time. Unless the user
    // clicks into the page meanwhile: then it's theirs.
    wc.on('input-event', (_event, input) => {
      if (!activeWc()) return
      // The agent's own clicks and keys (preview_click and the rest) aren't the user's.
      if (this.agentInput) return
      if (USER_GESTURES.has(input.type)) this.externalOpens.userInput()
      if (input.type === 'mouseDown') this.keyboardBeforeLoad = null
      // Using the app: the floating chat can get out of its way.
      if (input.type === 'mouseDown' || input.type === 'keyDown') this.panel.leftChat(true)
      if (input.type === 'mouseDown') this.panel.pagePressed()
    })
    wc.on('focus', () => {
      if (activeWc()) this.keepKeyboard()
    })
    wc.on('dom-ready', () => {
      if (!activeWc()) return
      this.keepKeyboard()
      if (this.loadFailed || wc.getURL() === 'about:blank') return
      this.patchPreview({ visible: true, error: null })
    })
    wc.on('did-navigate', (_event, url) => {
      if (!activeWc()) return
      this.committedUrl = url
      // A page committed: the process Gui was ending, if it was, is a new one by now.
      this.stopping = null
      this.reloadingFrame = null
      this.keepKeyboard()
      this.problems.clearConsole()
      this.onNavigated(url)
    })
    wc.on('console-message', (event) => {
      if (!activeWc() || !this.isAppFrame(event.frame)) return
      const where = event.sourceId ? `${event.sourceId}:${event.lineNumber}` : ''
      this.problems.addConsole(event.level, event.message, where)
    })
    wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (activeWc() && isMainFrame) this.onNavigated(url)
    })
    wc.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
      // -3 is ERR_ABORTED, which fires for superseded navigations.
      if (!activeWc() || !isMainFrame || code === -3 || url === this.reloadingFrame) return
      this.loadFailed = true
      // The address is the one that failed, which Try again (a reload) loads again.
      this.patchPreview({
        url,
        error: loadFailure(description, url),
        visible: false,
        loading: false,
      })
    })
    wc.on('render-process-gone', (_event, details) => {
      if (!activeWc()) return
      const stopping = this.stopping
      this.stopping = null
      this.committedUrl = null
      const board = this.resources.board
      const open = board?.openId
      if (board && open && stopping && !stopping.hung) {
        // The open frame was stuck behind a page that hung: it loads in a new process.
        const url = board.frameUrl(open)
        this.reloadingFrame = url
        this.frameLoading = url
        this.watchFrame(open)
        void this.loadPreview(url)
        return
      }
      this.clearFrameCheck()
      this.patchPreview({
        error: stopping?.hung ? HUNG_FRAME : crashFailure(details.reason),
        visible: false,
        selecting: false,
        loading: false,
      })
    })
    // A canvas frame that keeps the preview busy (a script looping forever) is stopped, so the
    // preview's process (which other frames share) is free for the next one.
    wc.on('unresponsive', () => {
      if (!activeWc()) return
      const board = this.resources.board
      if (board?.openId) this.stopPreview(board.frameAt(this.committedUrl) === board.openId)
    })
    wc.on('before-input-event', (event, input) => {
      if (!activeWc() || input.type !== 'keyDown' || input.key !== 'Escape') return
      // The agent's own Esc (preview_press) is for the page: it closes the page's dialog, not
      // the frame, nor ends the user's picking.
      if (this.agentInput) return
      // Esc in text being edited in place puts it back; the page has it (src/preload/preview.ts).
      if (this.textEdit) return
      // Esc while editing an inline pick note closes only the note popover in pick.html.
      if (this.picker.noteEditing && this.picker.view.webContents.isFocused()) return
      // Picking ends first; then focus mode. The page gets Esc once neither is on.
      if (this.state.preview.selecting) {
        event.preventDefault()
        void this.setSelecting(false)
      } else if (this.host.focusMode && this.host.isActive(this)) {
        event.preventDefault()
        this.host.setFocusMode(false)
      } else if (this.resources.board?.openId) {
        // A canvas's frame: back to the board, as in Figma's prototype view.
        event.preventDefault()
        void this.openFrame(null)
      }
    })
    wc.setWindowOpenHandler(({ url }) => {
      const origin = this.devOrigin()
      if (origin && originOf(url) === origin) void this.loadPreview(url)
      // In the browser only right after the user's click or key, as a pop-up rule would.
      else if (/^https?:/.test(url) && this.externalOpens.take())
        openExternal(url).catch(() => undefined)
      return { action: 'deny' }
    })
    // Navigating off-site is allowed for local projects (OAuth round-trips), but never to app
    // protocols. Remote preview tabs strictly stay on their approved origin (including redirects).
    wc.on('will-navigate', (event, url) => {
      if (!/^(https?|about):/i.test(url)) {
        event.preventDefault()
        return
      }
      if (this.remoteOrigin && url !== 'about:blank' && !this.isAllowedPreviewUrl(url)) {
        event.preventDefault()
      }
    })
    wc.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
      if (!isMainFrame) {
        if (!isAllowedPreviewFrameUrl(url, this.remoteOrigin)) event.preventDefault()
        return
      }
      if (!/^(https?|about):/i.test(url)) {
        event.preventDefault()
        return
      }
      if (this.remoteOrigin && url !== 'about:blank' && !this.isAllowedPreviewUrl(url)) {
        event.preventDefault()
      }
    })
    wc.on('will-frame-navigate', (event) => {
      // Main-frame navigations are governed by `will-navigate` above.
      if (event.isMainFrame) return
      if (!isAllowedPreviewFrameUrl(event.url, this.remoteOrigin)) {
        event.preventDefault()
      }
    })
    wc.on('select-bluetooth-device', (event, _devices, callback) => {
      event.preventDefault()
      callback('')
    })
  }

  /** Problems come from the app's own document, not third-party iframes inside it. */
  private isAppFrame(frame: WebFrameMain | null | undefined) {
    try {
      const main = this.preview.webContents.mainFrame
      if (!frame || frame.frameTreeNodeId !== main.frameTreeNodeId) return false
      return frame.origin === this.devOrigin() || this.isAllowedPreviewUrl(frame.origin)
    } catch {
      // The frame was disposed before the message was handled.
      return false
    }
  }

  private onNavigated(url: string) {
    const navigation = {
      canGoBack: this.canNavigateHistory(-1),
      canGoForward: this.canNavigateHistory(1),
    }
    if (url === 'about:blank') {
      this.patchPreview(navigation)
      return
    }
    if (this.followFrame(url)) return
    const remotePatch =
      this.state.remote && this.isAllowedPreviewUrl(url) && this.state.remote.url !== url
        ? { remote: { ...this.state.remote, url } }
        : {}
    this.patchPreview(
      {
        url,
        selectable: this.isAllowedPreviewUrl(url),
        ...navigation,
      },
      remotePatch,
    )
  }

  /**
   * On a canvas, the page that just committed says which frame is open: a link in one frame to
   * another's page opens that one (its viewport, its file for edits in place, what the agent is
   * told), and a page that isn't a frame goes back to the board. True when it went back.
   */
  private followFrame(url: string) {
    const board = this.resources.board
    if (!board) return false
    const id = board.frameAt(url)
    // A frame on its way in: until its page commits, the page it replaces says nothing.
    const loading = this.frameLoading
    if (loading) {
      if (board.frameAt(loading) !== id) return false
      this.frameLoading = null
    }
    if (id === board.openId) return false
    if (!id) {
      void this.openFrame(null)
      return true
    }
    board.setOpen(id)
    this.fitFrame(id)
    return false
  }

  // Voice mode

  /**
   * Voice mode is Design mode with the microphone: on, it turns Design mode on (opening the
   * canvas's frame to pick in, as ⌘D does); off, Design mode stays. Only on the web page of
   * a project or canvas, and only where this computer can hear.
   */
  async toggleVoice() {
    if (this.state.preview.voice) {
      // Design mode stays on, so words already said still go.
      this.voice.end({ sendFinished: true })
      this.voicePick = null
      this.patchPreview({ voice: false })
      return
    }
    if (this.voiceBlocked()) return
    if (!this.state.preview.selecting) await this.toggleSelect()
    if (!this.state.preview.selecting || this.voiceBlocked()) return
    this.patchPreview({ voice: true })
  }

  private voiceBlocked() {
    const { preview, remote } = this.state
    return preview.voiceUnavailable !== null || remote !== null || preview.target !== 'web'
  }

  /**
   * A pick on the page, in Voice mode: the microphone opens for its comment, with the words a
   * person can see in it to expect (never a form field's).
   */
  private async beginVoice(id: string, node: number | undefined) {
    // What was being said at the last pick went at the click (the overlay's `send`).
    this.voice.cancel()
    this.voicePick = id
    const hints = node === undefined ? [] : await this.inspector.visibleWords(node)
    // Its field closed, or the next pick came, while the page was read.
    if (this.voicePick !== id || !this.state.preview.voice) return
    this.voice.begin(hints)
  }

  /** Return (`send`), or a click in the field (`hold`), while a comment is said into it */
  voiceComment(action: VoiceAction) {
    if (!this.state.preview.voice) return
    if (action === 'send') this.voice.sendNow()
    else this.voice.hold()
  }

  /** Words said aloud become their pick's note, and its field closes, as Return there closes it. */
  private noteSpoken(text: string) {
    const id = this.voicePick
    if (!id || !this.currentSelection().some((picked) => picked.id === id)) return false
    this.setPickNote(id, text)
    this.picker.showVoice({ id, field: { state: 'closed' } })
    return true
  }

  /** The field Voice mode's comment was said into closed, or shows another pick: it's done. */
  private voiceFieldGone() {
    this.voicePick = null
    this.voice.cancel()
  }

  /** What the microphone heard for comment `hold`; false when nothing here listens for it */
  voiceAudio(hold: number, pcm: Uint8Array) {
    return this.voice.audio(hold, pcm)
  }

  voiceCaptureFailed(failure: VoiceCaptureFailure) {
    this.voice.captureFailed(failure.hold, failure.reason)
  }

  /**
   * Esc: throws away the comment being said, or waiting to go. False when nothing was, so Esc
   * goes on to end Design mode, and Voice mode with it.
   */
  cancelVoice() {
    return this.state.preview.voice && this.voice.cancel()
  }

  /** The opening closes: nothing said goes, and the microphone closes. */
  private dropVoice() {
    this.voice.dispose()
    this.voicePick = null
    if (this.state.preview.voice)
      this.state = { ...this.state, preview: { ...this.state.preview, voice: false } }
  }

  // Selection

  async toggleSelect() {
    const id = this.frameToPick()
    if (id) {
      await this.openFrame(id)
      await this.setSelecting(true)
      return
    }
    await this.setSelecting(!this.state.preview.selecting)
  }

  /**
   * On the board, ⌘D picks in a frame as it does in a project's preview: the one selected,
   * or the only one there is, opens live to pick in. Null when no frame is that one.
   */
  private frameToPick() {
    const board = this.resources.board
    if (!board || board.openId) return null
    if (board.selected.length === 1) return board.selected[0]
    if (!board.selected.length && board.frames.length === 1) return board.frames[0].id
    return null
  }

  /** The active selection: remote tabs hold picks locally (no Gui chat); local tabs use chat. */
  private currentSelection(): Picked[] {
    return this.state.remote ? this.remoteSelection : (this.resources.chat?.meta.selection ?? [])
  }

  private addPick(picked: Picked) {
    if (this.state.remote) {
      const { selection, replacedId } = dedupeElementPick(this.remoteSelection, picked)
      if (replacedId) {
        this.pickedNodes.delete(replacedId)
        if (this.activeNoteDraft?.id === replacedId) {
          this.activeNoteDraft = { id: picked.id, text: this.activeNoteDraft.text }
        }
      }
      // The oldest give way: a long Design-mode session on a remote app stays bounded.
      this.remoteSelection = selection.slice(-MAX_REMOTE_PICKS)
      this.syncRemoteSelection()
      return
    }
    const chat = this.resources.chat
    if (!chat) return
    const { selection, replacedId } = dedupeElementPick(chat.meta.selection, picked)
    if (replacedId) this.pickedNodes.delete(replacedId)
    chat.setSelection(selection)
  }

  removePick(id: string) {
    if (this.activeNoteDraft?.id === id) this.activeNoteDraft = null
    if (this.state.remote) {
      this.remoteSelection = this.remoteSelection.filter((each) => each.id !== id)
      this.syncRemoteSelection()
      return
    }
    this.resources.chat?.removeFromSelection(id)
  }

  setPickNote(id: string, note: string) {
    // A saved note stands in for what was being typed for it.
    if (this.activeNoteDraft?.id === id) this.activeNoteDraft = null
    const normalized = normalizePickNote(note)
    if (this.state.remote) {
      let changed = false
      const next = this.remoteSelection.map((picked) => {
        if (picked.id !== id) return picked
        if (picked.note === normalized) return picked
        changed = true
        if (normalized === undefined) {
          const { note: _removed, ...rest } = picked
          return rest
        }
        return { ...picked, note: normalized }
      })
      if (changed) {
        this.remoteSelection = next
        this.syncRemoteSelection()
      }
      return
    }
    this.resources.chat?.setPickNote(id, note)
    this.syncOutlined()
  }

  setPickNoteEditing(editing: boolean) {
    // The popover closed without saving (Esc): what was typed goes with it.
    if (!editing) {
      this.activeNoteDraft = null
      this.voiceFieldGone()
    }
    this.picker.setNoteEditing(editing)
  }

  /** What's typed in the open note popover; null once it closes or saves. */
  setPickNoteDraft(draft: { id: string; text: string } | null) {
    this.activeNoteDraft = draft
    if (draft && this.voicePick !== null && draft.id !== this.voicePick) this.voiceFieldGone()
  }

  /**
   * A comment from Voice mode at the page: `text` goes into this tab's chat as a message,
   * with everything picked (each with its note), as the chat's box would send it
   * (ChatController.sendComment). `other` (⌘↩) does the other of queue or steer; `spoken`: it
   * was said aloud. False when the chat didn't take it: a remote tab, whose picks are for
   * outside agents, or Voice mode / Design mode is off, as it is once the opening it was
   * started in closes.
   */
  sendPageComment(text: string, { other = false, spoken = false }: PageCommentOptions): boolean {
    const chat = this.resources.chat
    if (
      this.disposed ||
      this.state.remote ||
      !chat ||
      !this.state.preview.selecting ||
      !this.state.preview.voice
    ) {
      return false
    }
    if (!text.trim()) return false
    // The field's words are the message: a note its pick held goes in their place, so the
    // agent doesn't read them twice.
    const field = this.activeNoteDraft
    const held = field && chat.meta.selection.find((picked) => picked.id === field.id)?.note
    if (field && held) chat.setPickNote(field.id, '')
    if (!chat.sendComment(text, { other, spoken })) {
      if (field && held) chat.setPickNote(field.id, held)
      return false
    }
    this.activeNoteDraft = null
    // A message from outside the chat: the chat shows it going, as a text edit's does.
    if (this.panel.untuck()) this.layout()
    return true
  }

  /** Resolves queued pick IDs against the live selection so notes are fresh and removals apply. */
  private consumePendingFeedback(): { picks: Picked[]; cursor: number } | null {
    const pending = this.pendingFeedback
    this.pendingFeedback = null
    if (!pending || pending.expiresAt <= Date.now()) return null
    const current = this.currentSelection()
    const delivered = mergeSubmittedPicks([
      current.filter((each) => pending.ids.has(each.id)).map((each) => ({ ...each })),
    ])
    if (!delivered.length) return null
    const remaining = current.filter((each) => !pending.ids.has(each.id))
    const cursor = this.feedbackTracker.record(delivered)
    this.setPicks(remaining)
    return { picks: delivered, cursor }
  }

  /**
   * Waits for the user to submit Design-mode feedback via Enter or Send, or returns immediately
   * if feedback was submitted after `since` or within `PENDING_FEEDBACK_TTL_MS` before this call.
   */
  waitForFeedback(
    signal: AbortSignal,
    timeoutMs: number,
    since?: number,
  ): Promise<
    { status: 'submitted'; picks: Picked[]; cursor: number } | { status: 'timeout'; cursor: number }
  > {
    if (signal.aborted || this.feedbackWaiters.size >= MAX_FEEDBACK_WAITERS) {
      return Promise.resolve({ status: 'timeout', cursor: this.feedbackTracker.latestSeq })
    }
    // Always drain any offline-buffered submissions into the tracker first so cursor callers see them.
    const queued = this.consumePendingFeedback()
    if (since !== undefined) {
      const batch = this.feedbackTracker.since(since)
      if (batch.picks.length > 0) {
        return Promise.resolve({ status: 'submitted', picks: batch.picks, cursor: batch.cursor })
      }
    } else if (queued) {
      return Promise.resolve({ status: 'submitted', picks: queued.picks, cursor: queued.cursor })
    }
    return new Promise((resolve) => {
      let settled = false
      const cleanup = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        if (this.feedbackWaiters.delete(waiter)) {
          this.syncFeedbackListening()
        }
      }
      const finish = (
        result:
          | { status: 'submitted'; picks: Picked[]; cursor: number }
          | { status: 'timeout'; cursor: number },
      ) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(result)
      }
      const onAbort = () => finish({ status: 'timeout', cursor: this.feedbackTracker.latestSeq })
      const waiter = {
        resolve: (picks: Picked[], cursor: number) =>
          finish({ status: 'submitted', picks, cursor }),
        cancel: () => finish({ status: 'timeout', cursor: this.feedbackTracker.latestSeq }),
      }
      const timer = setTimeout(
        () => finish({ status: 'timeout', cursor: this.feedbackTracker.latestSeq }),
        timeoutMs,
      )
      signal.addEventListener('abort', onAbort, { once: true })
      this.feedbackWaiters.add(waiter)
      this.syncFeedbackListening()
    })
  }

  /**
   * Resolves (checks off and clears) matching Design-mode picks from an outside agent, flashing a
   * brief green check + fade animation in Design mode and a transient confirmation in the toolbar.
   * Matches both live unsent picks and recently submitted picks (after `gui_wait_for_feedback`).
   */
  resolvePicks(ids?: readonly string[], note?: string): { resolved: number; remaining: number } {
    const current = this.currentSelection()
    const wanted = ids && ids.length > 0 ? new Set(ids) : null
    const liveResolved = wanted ? current.filter((pick) => wanted.has(pick.id)) : current
    const liveResolvedIds = liveResolved.map((pick) => pick.id)
    const liveResolvedSet = new Set(liveResolvedIds)
    const remaining = current.filter((pick) => !liveResolvedSet.has(pick.id))

    if (liveResolvedIds.length > 0) {
      // Mark any live picks also present in the tracker as resolved so they won't double-resolve.
      this.feedbackTracker.resolveSubmitted(liveResolvedIds)
      if (this.pendingFeedback) {
        for (const id of liveResolvedIds) this.pendingFeedback.ids.delete(id)
        if (this.pendingFeedback.ids.size === 0) this.pendingFeedback = null
      }
      this.setPicks(remaining)
    }

    const submittedResolvedIds = wanted
      ? this.feedbackTracker.resolveSubmitted([...wanted].filter((id) => !liveResolvedSet.has(id)))
      : liveResolvedIds.length === 0
        ? this.feedbackTracker.resolveSubmitted()
        : []

    const allResolvedIds = [...liveResolvedIds, ...submittedResolvedIds]
    if (!allResolvedIds.length) return { resolved: 0, remaining: current.length }

    const cleanNote = note?.trim().slice(0, 80) || undefined
    this.picker.flashResolved(allResolvedIds, cleanNote)
    const noticeText =
      cleanNote ?? (allResolvedIds.length === 1 ? 'Resolved' : `${allResolvedIds.length} resolved`)
    this.showFeedbackNotice('resolved', noticeText, 2400)
    return { resolved: allResolvedIds.length, remaining: remaining.length }
  }

  /**
   * Delivers the tab's current Design-mode picks/notes to any outside agent waiting on
   * `gui_wait_for_feedback`, POSTs them to a registered async `feedbackUrl` if present, or buffers
   * their IDs briefly (`PENDING_FEEDBACK_TTL_MS`) if none is listening yet.
   */
  submitPickFeedback() {
    // Send from the toolbar while a note is open: what's typed goes with it.
    const draft = this.activeNoteDraft
    if (draft) this.setPickNote(draft.id, draft.text)
    const picks = mergeSubmittedPicks([this.currentSelection()])
    if (!picks.length) return
    if (this.feedbackWaiters.size > 0) {
      const submitted = picks.map((picked) => ({ ...picked }))
      const cursor = this.feedbackTracker.record(submitted)
      this.pendingFeedback = null
      const waiters = [...this.feedbackWaiters]
      this.feedbackWaiters.clear()
      this.syncFeedbackListening()
      this.setPicks([])
      this.showFeedbackNotice('sent', 'Sent to agent', 2400)
      for (const waiter of waiters) waiter.resolve(submitted, cursor)
      return
    }
    const callback = this.feedbackCallback
    if (callback) {
      const resources = this.resources
      const generation = resources.generation
      const submitted = picks.map((picked) => ({ ...picked }))
      const submittedIds = new Set(submitted.map((picked) => picked.id))
      const { project, board, remote, preview } = this.state
      const context = {
        tabId: this.id,
        kind: (remote ? 'remote' : board ? 'canvas' : 'project') as 'canvas' | 'project' | 'remote',
        name: board?.name ?? project?.name ?? this.id,
        ...(remote ? { url: preview.url ?? remote.url } : preview.url ? { url: preview.url } : {}),
        ...(remote?.root ? { root: remote.root } : project?.root ? { root: project.root } : {}),
      }
      void deliverFeedbackCallback(callback, context, submitted, resources.signal).then(
        (result) => {
          if (this.disposed || !resources.stillCurrent(generation)) return
          if (result.ok) {
            const live = this.currentSelection()
            const remaining = live.filter((pick) => !submittedIds.has(pick.id))
            this.feedbackTracker.record(submitted)
            this.pendingFeedback = null
            this.setPicks(remaining)
            this.showFeedbackNotice('sent', 'Sent to agent', 2400)
          } else {
            const now = Date.now()
            const existingIds =
              this.pendingFeedback && this.pendingFeedback.expiresAt > now
                ? this.pendingFeedback.ids
                : new Set<string>()
            for (const id of submittedIds) existingIds.add(id)
            this.pendingFeedback = {
              ids: existingIds,
              expiresAt: now + PENDING_FEEDBACK_TTL_MS,
            }
            this.showFeedbackNotice('error', 'Couldn’t reach agent — kept picks', 4000)
          }
        },
      )
      return
    }
    const now = Date.now()
    const existingIds =
      this.pendingFeedback && this.pendingFeedback.expiresAt > now
        ? this.pendingFeedback.ids
        : new Set<string>()
    for (const picked of picks) existingIds.add(picked.id)
    this.pendingFeedback = {
      ids: existingIds,
      expiresAt: now + PENDING_FEEDBACK_TTL_MS,
    }
  }

  private clearFeedbackWaiters() {
    const waiters = [...this.feedbackWaiters]
    this.feedbackWaiters.clear()
    this.pendingFeedback = null
    this.feedbackTracker.clear()
    for (const waiter of waiters) waiter.cancel()
    this.syncFeedbackListening()
  }

  private showFeedbackNotice(
    kind: 'resolved' | 'sent' | 'error',
    text: string,
    durationMs: number,
  ) {
    if (!this.state.remote) return
    if (this.feedbackNoticeTimer) clearTimeout(this.feedbackNoticeTimer)
    const notice = { kind, text, seq: ++this.feedbackNoticeSeq }
    this.patch({ remote: { ...this.state.remote, feedbackNotice: notice } })
    const seq = notice.seq
    this.feedbackNoticeTimer = setTimeout(() => {
      this.feedbackNoticeTimer = null
      if (!this.disposed && this.state.remote?.feedbackNotice?.seq === seq) {
        this.patch({ remote: { ...this.state.remote, feedbackNotice: null } })
      }
    }, durationMs)
  }

  private clearFeedbackNotice() {
    if (this.feedbackNoticeTimer) clearTimeout(this.feedbackNoticeTimer)
    this.feedbackNoticeTimer = null
  }

  private syncFeedbackListening() {
    const listening = this.feedbackWaiters.size > 0 || this.feedbackCallback !== null
    this.picker.setFeedbackListening(listening)
    this.syncPhonePicks()
    if (this.state.remote && this.state.remote.feedbackListening !== listening) {
      this.patch({ remote: { ...this.state.remote, feedbackListening: listening } })
    }
  }

  private setPicks(selection: Picked[]) {
    if (selection.length === 0) this.pendingFeedback = null
    if (this.activeNoteDraft && !selection.some((each) => each.id === this.activeNoteDraft?.id)) {
      this.activeNoteDraft = null
    }
    if (this.state.remote) {
      this.remoteSelection = selection.slice(-MAX_REMOTE_PICKS)
      this.syncRemoteSelection()
      return
    }
    this.resources.chat?.setSelection(selection)
  }

  private syncRemoteSelection() {
    this.onSelection(this.remoteSelection)
    if (this.state.remote && this.state.remote.pickedCount !== this.remoteSelection.length) {
      this.patch({ remote: { ...this.state.remote, pickedCount: this.remoteSelection.length } })
    }
  }

  async setSelecting(on: boolean) {
    if (on === (this.picker.picking || (this.showsPhone && this.state.preview.selecting))) return
    if (!on) {
      this.patchPreview({ selecting: false })
      return
    }
    const isRemote = this.state.remote !== null
    // What's picked goes to the chat (or remoteSelection on a remote tab): an opening without
    // chat starts its held chat only for local projects/canvases.
    if (!isRemote) this.startHeldChat()
    const canHoldSelection = isRemote || this.resources.chat !== null
    if (this.showsPhone) {
      if (!this.phoneShown || !canHoldSelection || this.host.sheetShown) return
      // The chrome draws the phone, and what's dragged out over it (device-screen.tsx).
      if (this.host.win.isFocused()) this.host.win.webContents.focus()
      if (!isRemote) this.panel.untuck()
      this.patchPreview({ selecting: true })
      return
    }
    // Only pick from the allowed app page: local loopback or approved remote origin.
    const allowed = this.isAllowedPreviewUrl(this.preview.webContents.getURL()) && !this.website
    if (!this.pageShown || !canHoldSelection || !allowed) return
    // Picking is on the live page: a morph in progress lands at once.
    this.morph.finish()
    // The overlay outlines what's picked now; the page's own highlight would double it.
    this.cancelRehighlight()
    this.highlightedPick = null
    void this.inspector.clearHighlight()
    this.syncOutlined()
    this.picker.start(this.placement, this.cursorOverPreview())
    // Picking has its own bubble, and the panel comes back once it ends.
    if (!isRemote) this.panel.untuck()
    this.patchPreview({ selecting: true })
  }

  /**
   * A click in the overlay at `at` (its coordinates): picks the element there, after what's
   * picked, or drops it if it's picked already. Picking goes on, and the message box gets a
   * marker for it (the chat's draft follows the selection).
   */
  pickElement(at: Point) {
    if (!this.picker.picking) return
    // The overlay makes a second click here soon after a double-click (`editTextAt`), which
    // drops this pick.
    const click = { before: this.currentSelection(), dropped: false }
    this.clickPick = click
    this.queuePick(async () => {
      if (click.dropped) return
      const node = await this.picker.nodeAt(at)
      if (node === null || click.dropped) return
      const already = [...this.pickedNodes].find(([, picked]) => picked === node)?.[0]
      if (already) {
        this.removePick(already)
        return
      }
      const read = async (project: ProjectInfo): Promise<Picked> => {
        const element = await this.inspectElement(node, project)
        return { ...element, kind: 'element' }
      }
      const pending: Outlined = { id: PENDING_PICK, kind: 'element', node }
      await this.readPick(pending, read, () => click.dropped, node)
    })
  }

  /** A drag in the overlay over `rect` (its coordinates): picks that area as a screenshot. */
  pickArea(rect: Rect) {
    if (!this.picker.picking) return
    const area = this.picker.toPageRect(rect)
    this.queuePick(() =>
      this.readPick({ id: PENDING_PICK, kind: 'region', area, fixed: true }, (project) =>
        this.inspectArea(area, project),
      ),
    )
  }

  /** A drag over the phone's screen while selecting: picks that area of it as a screenshot. */
  pickDeviceArea(session: string, rect: DeviceRect) {
    const { device } = this.resources
    if (!this.state.preview.selecting || !this.phoneShown || device?.id !== session) return
    const gone = () => this.resources.device !== device
    this.queuePick(() => this.readPick(null, () => this.inspectDeviceArea(device, rect), gone))
  }

  /** A click on the phone's screen while selecting: picks the view of the Expo app there. */
  pickDeviceView(session: string, at: DevicePoint) {
    const { device } = this.resources
    if (!this.state.preview.selecting || !this.phoneShown || device?.id !== session) return
    if (!this.inExpoGo) return
    const { signal } = this.phonePicking
    const gone = () => signal.aborted || this.resources.device !== device
    this.queuePick(async () => {
      if (gone()) return
      await this.readPick(null, () => this.inspectDeviceView(device, at, signal), gone)
    })
  }

  pickHover(at: Point | null) {
    if (this.picker.picking) this.picker.hover(at)
  }

  pickWheel(at: Point, deltaX: number, deltaY: number) {
    if (this.website?.picker.guiding) this.website.picker.wheel(at, deltaX, deltaY)
    else if (this.picker.picking || this.picker.guiding) this.picker.wheel(at, deltaX, deltaY)
  }

  // Editing the page's text in place (src/preload/preview.ts)

  /**
   * Design mode was double-clicked at `at` (the overlay's coordinates): picking ends, and the
   * page is asked to edit the text there in place, if it's copy. Only Design mode starts an
   * edit, so a double-click that selects a word in the app stays just that.
   */
  editTextAt(at: Point) {
    // Remote preview tabs never attempt local text editing.
    if (!this.picker.picking || this.textEdit || this.state.remote) return
    const page = this.picker.toPagePoint(at)
    void this.setSelecting(false)
    // The double-click's first click picked: that pick goes, and its marker with it.
    const click = this.clickPick
    this.clickPick = null
    if (click && !click.dropped) {
      click.dropped = true
      this.resources.chat?.setSelection(click.before)
    }
    this.textEditAsked = { at: page, until: Date.now() + TEXT_EDIT_ASK_MS }
    const wc = this.preview.webContents
    wc.focus()
    wc.send(PreviewText.begin, page)
  }

  /**
   * The page found copy to edit where Design mode was double-clicked (`editTextAt`), at `at`
   * (its CSS pixels in the viewport): it may be edited there when it's the app's (or a canvas
   * frame's). The element under `at` is found now, before typing moves it. An id for the
   * edit, or null.
   */
  startTextEdit(at: Point, before: string): string | null {
    const asked = this.textEditAsked
    this.textEditAsked = null
    if (this.state.remote) return null
    if (!asked || asked.until < Date.now() || asked.at.x !== at.x || asked.at.y !== at.y)
      return null
    if (!this.state.project || !this.resources.chat || this.picker.picking) return null
    if (!this.state.preview.selectable || this.textEdit) return null
    const id = randomUUID()
    this.textEdit = { id, before, node: this.inspector.nodeAt(at) }
    return id
  }

  /**
   * The edit ended, with the text as typed (null: put back, or unchanged). It's written to
   * the source when the text is there plainly, in the file that rendered the element (a
   * canvas frame's own page); otherwise the agent is asked to make the change, with the
   * element picked. The page's scripts can change both texts, so neither is trusted: the
   * source takes only plain text for plain text (`replaceText`), and the agent gets them
   * fenced, as page data.
   */
  endTextEdit(id: string, after: string | null) {
    const edit = this.textEdit
    if (edit?.id !== id) return
    this.textEdit = null
    if (this.state.remote) return
    const before = collapseText(edit.before)
    if (after === null || !before || collapseText(after) === before) return
    const project = this.state.project
    const chat = this.resources.chat
    if (!project || !chat) return
    this.queuePick(async () => {
      const node = await edit.node
      const element =
        node === null
          ? null
          : await this.inspectElement(node, project, { screenshot: false }).catch(() => null)
      if (chat !== this.resources.chat) return
      const board = this.resources.board
      const file = board?.openId
        ? await resolveBoardFrameFile(board.root, board.framePath(board.openId))
        : element?.source
          ? await resolveEditableSource(project.root, element.source.file)
          : null
      if (chat !== this.resources.chat) return
      const line = board?.openId ? null : (element?.source?.line ?? null)
      // Written by Gui, it's a turn of its own in the chat, with Undo. During a turn, the
      // change would be the agent's to undo; it waits its turn instead.
      const written = { before, after: collapseText(after) }
      const write = () => rewriteText(file || '', before, after, line)
      if (file && (await chat.writeTextEdit(written, file, write))) {
        // The chat's line for it is the only sign a file changed, and holds its Undo.
        if (chat === this.resources.chat && this.panel.untuck()) this.layout()
        return
      }
      if (chat !== this.resources.chat) return
      // It goes with the edited element; the user's own picks stay for their next message.
      // Both texts came from the page: they go as page data, never as the message's words.
      const edited: Picked[] = node !== null && element ? [{ ...element, kind: 'element' }] : []
      chat.sendTextEdit({ before, after: collapseText(after) }, edited)
      if (this.panel.untuck()) this.layout()
    })
  }

  // A website the agent opened in the preview (website.ts)

  /**
   * Opens `url` in a website over the app, opening one first in a fresh, signed-out session;
   * where it landed. It goes with this opening of the project, and closes if the preview went
   * back to the app while it opened.
   */
  private async openWebsite(url: URL): Promise<string> {
    // A canvas has no app to go back to, nor an address bar: it looks at websites with
    // canvas_screenshot_url.
    if (this.resources.board)
      throw new Error('On a canvas, look at websites with canvas_screenshot_url.')
    // Taken before anything waits: a DNS lookup can take seconds, and by then the user may have
    // stopped this turn, sent the next message, or gone back to their app.
    const resources = this.resources
    const generation = resources.generation
    const opened = this.websiteGeneration
    const turn = resources.chat?.workingTurnId ?? null
    const current = () =>
      !this.disposed &&
      this.resources === resources &&
      resources.stillCurrent(generation) &&
      this.websiteGeneration === opened &&
      (resources.chat?.workingTurnId ?? null) === turn
    const gone =
      "Not opened: the turn was stopped, or the preview went back to the user's app, while the website was being checked."
    // Nothing opens for an address that isn't public; the session checks every request too.
    if (!(await isPublicWebsite(url.hostname))) throw new Error(LOCAL_ADDRESS)
    if (!current()) throw new Error(gone)
    let website = this.website
    const fresh = !website || website.closed
    if (!website || website.closed) {
      // Shared by this generation's calls only: closing the website starts the next afresh.
      let opening = this.websiteOpening
      if (!opening) {
        const made = Website.create(this.websiteHooks())
        const done = () => {
          if (this.websiteOpening === made) this.websiteOpening = null
        }
        made.then(done, done)
        this.websiteOpening = opening = made
      }
      website = await opening
      if (!current()) {
        if (this.website !== website) void website.close()
        throw new Error(gone)
      }
      if (this.website !== website) this.showWebsite(website, url)
    }
    let landed: string
    try {
      landed = await website.load(url)
    } catch (error) {
      // A website that couldn't open its first page leaves the app in view.
      if (fresh && this.website === website) this.closeWebsite()
      throw error
    }
    if (this.website === website) this.patchPreview({ website: landed || url.toString() })
    return landed
  }

  /** Puts the website over the app's page and its overlay, under the chat. */
  private showWebsite(website: Website, url: URL) {
    this.website = website
    this.websiteClosedNote = null
    if (this.state.preview.selecting) void this.setSelecting(false)
    this.morph.finish(false)
    // The app's walkthrough is out of sight now.
    this.picker.endGuide()
    if (this.host.isActive(this)) {
      const { contentView } = this.host.win
      const chat = contentView.children.indexOf(this.chatView)
      contentView.addChildView(website.view, chat === -1 ? undefined : chat)
      contentView.addChildView(website.picker.view, chat === -1 ? undefined : chat + 1)
    }
    this.patchPreview({ website: url.toString() })
    this.syncPresenceHold()
    // Shown mid-turn: held (`holdWebsite`, from layout) until the turn ends.
    this.layout()
  }

  /** Keeps PreviewPresence's hold aligned with a mid-turn website or temporary agent viewport. */
  private syncPresenceHold() {
    if (this.disposed) return
    if (this.showsPhone) {
      this.presence.setHold(null)
    } else if (this.website && !this.website.closed && this.resources.chat?.turnRunning === true) {
      this.presence.setHold({ label: 'Using website', outside: false })
    } else if (this.agentViewport.shown !== null) {
      this.presence.setHold({
        label: `Checking ${viewportSpec(this.agentViewport.shown).name}`,
        outside: this.agentViewportOutside,
      })
    } else {
      this.presence.setHold(null)
    }
  }

  /**
   * While the agent's turn uses the website, the user's pointer and keys don't reach it, so
   * what the agent did stays the agent's and nothing the user types lands in its throwaway
   * session: a guide's overlay lies over the page (a click there says why) and takes the
   * keyboard (website.ts `hold`). The wheel still scrolls the page. Once the turn ends, the
   * website is the user's to use.
   */
  private holdWebsite() {
    const website = this.website
    if (!website || website.closed) {
      this.syncPresenceHold()
      return
    }
    const held = this.resources.chat?.turnRunning === true
    if (held && website.painted && !website.picker.guiding)
      this.guideStep(website.picker, null, null)
    website.hold(held)
    this.syncPresenceHold()
  }

  /** Back to the app: the website closes and its session is wiped for the next one. */
  private closeWebsite() {
    this.websiteGeneration++
    this.websiteOpening = null
    const website = this.website
    if (!website) return
    this.website = null
    if (!this.disposed) {
      const { contentView } = this.host.win
      contentView.removeChildView(website.view)
      contentView.removeChildView(website.picker.view)
    }
    void website.close()
    if (this.disposed) return
    this.syncPresenceHold()
    this.patchPreview({ website: null })
    this.layout()
  }

  /**
   * "Back to your app", or the user navigating their preview: the website closes. Mid-turn,
   * the agent's next page tool hears why, rather than acting on the app unawares.
   */
  backToApp() {
    if (!this.website) return
    if (this.resources.chat?.turnRunning)
      this.websiteClosedNote =
        "The user went back to their app, so the website is closed and its session cleared. Open it again with preview_open_website only if they still want it; the page tools now act on the user's app."
    this.closeWebsite()
  }

  private websiteHooks(): WebsiteHooks {
    return {
      guide: (picker, node, caption) => this.guideStep(picker, node, caption),
      pointer: (picker) => this.agentPointer(picker),
      navigated: (url) => {
        if (this.website?.url === url) this.patchPreview({ website: url })
      },
      ready: () => this.layout(),
      gone: () => {
        if (!this.website) return
        if (this.resources.chat?.turnRunning)
          this.websiteClosedNote =
            "The website's page crashed, so the preview is back on the user's app. Open it again with preview_open_website if needed."
        this.closeWebsite()
      },
      loadStarted: () => {
        this.keyboardBeforeLoad = this.keyboardOwner()
      },
      keepKeyboard: () => this.keepKeyboard(),
      loadStopped: () => {
        this.keepKeyboard()
        this.keyboardBeforeLoad = null
      },
      clicked: () => {
        this.keyboardBeforeLoad = null
        this.panel.pagePressed()
      },
      escape: () => {
        if (!this.host.focusMode || !this.host.isActive(this)) return false
        this.host.setFocusMode(false)
        return true
      },
    }
  }

  // The agent's walkthrough (preview_point), drawn by the pick overlay: the app's, or the
  // website's over it

  /**
   * A step on `picker` (the app's overlay, or the website's), if the user can see that page
   * and isn't picking; whether it's shown.
   */
  private guideStep(picker: Picker, node: number | null, caption: string | null) {
    if (!this.inSight(picker)) return false
    this.clearGuideEnd()
    return picker.guide(this.placement, node, caption)
  }

  /** The user can see `picker`'s page (the app's, or a website's) and isn't picking there. */
  private inSight(picker: Picker) {
    if (this.host.sheetShown || picker.picking) return false
    const website = this.website && !this.website.closed ? this.website : null
    // The app's page is out of sight under a website, and a website's once it closed.
    if (
      picker === this.picker
        ? website || !this.pageShown
        : picker !== website?.picker || this.showsPhone
    )
      return false
    return this.placement.width > 0
  }

  /**
   * The agent's pointer over `picker`'s page: every click, hover and keystroke the agent makes
   * shows it, so the user can follow along, walkthrough or not, at a pace they can follow. Not
   * while the page is out of sight or they're picking: then the input goes at once.
   */
  private agentPointer(picker: Picker): AgentPointer {
    return {
      paced: () => !prefersReducedMotion() && (picker.guiding || this.inSight(picker)),
      move: async (at, { click = false, ms, passing = false } = {}) => {
        if (!picker.guiding && !this.guideStep(picker, null, null)) return
        // With Reduce motion it's there at once, and rests as long.
        const glide = picker.guideCursor(at, prefersReducedMotion() ? 0 : ms)
        await new Promise((resolve) => setTimeout(resolve, glide + (passing ? 0 : DWELL_MS)))
        // Once the pointer is there, as the click it shows goes through
        if (click) picker.guideClick()
      },
      showAt: (at) => {
        if (!picker.guiding && !this.guideStep(picker, null, null)) return
        picker.guideShowAt(at)
      },
      scroll: (ms) => picker.followScroll(ms),
      key: (label) => picker.guideKey(label),
    }
  }

  /** The chat's versions row: its buttons and keys. */
  variationsAction(action: VariationAction) {
    void this.variations.act(action)
  }

  /** The user clicked the walkthrough away, or it ran its course. A held website keeps its own. */
  endGuide() {
    this.clearGuideEnd()
    this.picker.endGuide()
    if (!this.website?.picker.holding) this.website?.picker.endGuide()
  }

  /** Fades the walkthrough or pointer out smoothly once its linger ends. */
  private fadeOutGuide() {
    this.clearGuideEnd()
    this.picker.fadeOutGuide()
    if (!this.website?.picker.holding) this.website?.picker.fadeOutGuide()
  }

  /** The walkthrough's last step stays a moment to be read, then gets out of the way. */
  private lingerGuide() {
    if (!this.picker.guiding && !this.website?.picker.guiding) return
    this.clearGuideEnd()
    const hasCaption = this.picker.hasCaption || this.website?.picker.hasCaption === true
    const lingerMs = hasCaption ? GUIDE_LINGER_MS : POINTER_LINGER_MS
    this.guideEndTimer = setTimeout(() => this.fadeOutGuide(), lingerMs)
  }

  private clearGuideEnd() {
    if (this.guideEndTimer) clearTimeout(this.guideEndTimer)
    this.guideEndTimer = null
  }

  /**
   * The message box's markers changed: the picks follow their order in the text (`order`,
   * by id), so the page's numbers match the markers'. Picks whose marker was deleted
   * (`dropped`) go; a marker brought back (⌘Z, or pasted after a cut) brings its pick back, if
   * it was dropped lately. Picks the message doesn't name yet (one just made, its marker on
   * its way) stay, after the rest.
   */
  arrangeSelection(order: string[], dropped: string[]) {
    const chat = this.resources.chat
    if (!chat) return
    const current = chat.meta.selection.filter((picked) => !dropped.includes(picked.id))
    for (const id of order) {
      const back = this.droppedPicks.get(id)
      if (!back || current.some((picked) => picked.id === id)) continue
      this.droppedPicks.delete(id)
      if (back.node !== undefined) this.pickedNodes.set(id, back.node)
      current.push(back.picked)
    }
    const rank = (picked: Picked) => {
      const at = order.indexOf(picked.id)
      return at === -1 ? order.length : at
    }
    const next = current
      .map((picked, i) => ({ picked, i }))
      .sort((a, b) => rank(a.picked) - rank(b.picked) || a.i - b.i)
      .map(({ picked }) => picked)
    const same =
      next.length === chat.meta.selection.length &&
      next.every((picked, i) => picked.id === chat.meta.selection[i]?.id)
    if (!same) chat.arrangeSelection(next)
  }

  /** The pointer is over a pick's marker in the message box: the page shows which one it is. */
  hoverSelection(id: string | null) {
    this.hoveredPick = id
    this.syncHighlight()
  }

  private queuePick(read: () => Promise<void>) {
    // Capture the opening at enqueue time so a pick queued before close/reopen never runs on the next opening.
    const resources = this.resources
    const generation = resources.generation
    const run = this.pickTail.then(async () => {
      if (this.disposed || !resources.stillCurrent(generation)) return
      await read()
    })
    this.pickTail = run.catch(() => undefined)
  }

  /**
   * Reads a pick and puts it in the selection, after what's there, and opens its comment
   * field with the keyboard in it (its note, on a remote tab). `pending` is outlined meanwhile
   * (null: it's on the phone's screen). A pick that failed says why in the composer; null is
   * one that was dropped.
   */
  private async readPick(
    pending: Outlined | null,
    read: (project: ProjectInfo) => Promise<Picked | null>,
    /** The pick was dropped while it was read (a double-click's first click, or no phone left) */
    dropped: () => boolean = () => false,
    /** CDP node ID to register only after confirming the opening is still current */
    elementNode?: number,
  ) {
    const project = this.state.project
    const resources = this.resources
    const generation = resources.generation
    const chat = resources.chat
    const isRemote = this.state.remote !== null
    if (!project || (!chat && !isRemote)) return
    if (pending && !this.isAllowedPreviewUrl(this.preview.webContents.getURL())) return
    this.pendingPick = pending
    this.picker.setBusy(true)
    this.phonePickBusy = !pending
    this.syncOutlined()
    try {
      const picked = await read(project)
      if (
        !picked ||
        !resources.stillCurrent(generation) ||
        (!isRemote && chat !== this.resources.chat) ||
        dropped()
      ) {
        return
      }
      if (elementNode !== undefined) this.pickedNodes.set(picked.id, elementNode)
      // The pick's highlight replaces any post-turn one and belongs to the selection.
      this.cancelRehighlight()
      this.addPick(picked)
      if (!isRemote) {
        if (this.state.preview.voice && pending) this.panel.showAfterPick()
        else this.panel.focusAfterPick()
        if (pending) this.panel.dodge(picked.rect, this.placement, this.emulation.scale)
        else if (picked.phone) {
          const { bounds, scale } = placeFrame(picked.viewport, this.previewArea())
          this.panel.dodge(picked.rect, bounds, scale)
        }
      }
      if (pending && (isRemote || this.state.preview.voice)) {
        this.picker.requestNote(picked.id)
        // The phone's picks stay in the chat box: Voice mode hears the page's.
        if (this.state.preview.voice) void this.beginVoice(picked.id, elementNode)
      }
    } catch (error) {
      if (isRemote || !chat || chat !== this.resources.chat || dropped()) return
      const message = error instanceof Error ? error.message : String(error)
      if (error instanceof NotPicked) return chat.setSelectionError(message)
      const what = pending?.kind === 'element' ? 'element' : 'area'
      chat.setSelectionError(`Couldn't read that ${what}: ${message}`)
    } finally {
      this.pendingPick = null
      this.picker.setBusy(false)
      this.phonePickBusy = false
      this.syncOutlined()
      // Reading took the page's highlight down (for the crop); put back what belongs there.
      this.highlightedPick = null
      this.syncHighlight()
    }
  }

  /** A screenshot of the area (CSS pixels in the viewport) and the element around it. */
  private async inspectArea(area: Rect, project: ProjectInfo): Promise<RegionContext> {
    const { viewport, shot } = await this.inspector.captureArea(area)
    if (!shot) throw new Error('it has no size on the page')
    const node = await this.inspector.containerOf(area)
    const element =
      node === null
        ? null
        : await this.inspectElement(node, project, { screenshot: false }).catch(() => null)
    return {
      kind: 'region',
      id: randomUUID(),
      url: this.preview.webContents.getURL(),
      viewport,
      rect: area,
      screenshot: shot.dataUrl,
      crop: shot.crop,
      container: element && {
        tag: element.tag,
        selector: element.selector,
        componentStack: element.componentStack,
        source: element.source,
      },
    }
  }

  /**
   * The Expo app's view at `at`, as it's written in the project; as an area of the screen if
   * that can't be told. Null when it was picked already: then it's dropped; or when `signal`
   * ended it.
   */
  private async inspectDeviceView(
    device: DeviceSession,
    at: DevicePoint,
    signal: AbortSignal,
  ): Promise<Picked | null> {
    const { state } = device
    if (state.status !== 'running') throw new Error('the phone isn’t running')
    const { scale } = state
    const views = this.resources.nativeViews ?? this.resources.expoViews
    const found = await views?.viewAt(pointFromDevice(at, scale), signal)
    if (signal.aborted || this.resources.device !== device) return null
    if (!found || found.kind === 'none') {
      throw new NotPicked(
        found?.taken
          ? 'Another debugger is connected to the app, so Gui can’t find its views. Drag an area instead.'
          : 'Gui couldn’t find that view. Drag an area instead.',
      )
    }
    const box = found.kind === 'view' ? found.view.box : found.box
    const chat = this.resources.chat
    const already = chat?.meta.selection.find(
      (picked) =>
        this.phonePicked.has(picked.id) &&
        sameRect(picked.rect, box) &&
        (found.kind === 'area' ||
          (!isRegion(picked) && picked.source?.line === found.view.source.line)),
    )
    if (already) {
      chat?.removeFromSelection(already.id)
      return null
    }
    const rect = deviceRectFromPoints(viewRectFrom(box), scale)
    const area = await this.inspectDeviceArea(device, rect)
    if (found.kind === 'area') return area
    const { tag, source, components, text } = found.view
    const { id, phone, url, viewport, screenshot, crop } = area
    return {
      kind: 'element',
      ...{ id, phone, url, viewport, tag, text, source, screenshot, crop },
      rect: box,
      componentStack: components,
      selector: '',
      attributes: {},
      outerHTML: '',
      styles: {},
    }
  }

  /** A screenshot of an area of the phone's screen, whose places are in its points. */
  private async inspectDeviceArea(device: DeviceSession, rect: DeviceRect): Promise<RegionContext> {
    const { state } = device
    if (state.status !== 'running') throw new Error('the phone isn’t running')
    const { screen, scale } = state
    const area = onScreenRect(rect, screen)
    if (area.width < 2 || area.height < 2) throw new Error('it has no size on the screen')
    const shot = cropScreen(await device.screenshot(), area, screen)
    const inPoints = pointsFromDevice(area, scale)
    const whole = pointsFromDevice(deviceRect(0, 0, screen.width, screen.height), scale)
    const id = randomUUID()
    if (this.state.preview.selecting) this.phonePicked.add(id)
    return {
      kind: 'region',
      id,
      phone: DEVICE_NAMES[device.kind],
      url: this.phoneUrl() ?? '',
      viewport: { width: whole.width, height: whole.height },
      rect: inPoints,
      screenshot: `data:${shot.mimeType};base64,${shot.data}`,
      crop: { area: inPoints, element: inPoints },
      container: null,
    }
  }

  /**
   * Where the pointer is over the preview (its coordinates), so picking outlines what's under
   * it at once, without waiting for it to move; null when it's elsewhere.
   */
  private cursorOverPreview(): Point | null {
    const cursor = screen.getCursorScreenPoint()
    const content = this.host.win.getContentBounds()
    const { x, y, width, height } = this.placement
    const at = { x: cursor.x - content.x - x, y: cursor.y - content.y - y }
    return at.x >= 0 && at.y >= 0 && at.x < width && at.y < height ? at : null
  }

  /** The selection changed: its outlines, and the page's highlight, follow it. */
  private onSelection(selection: Picked[]) {
    const ids = new Set(selection.map((picked) => picked.id))
    // What's dropped can come back with its marker (`arrangeSelection`).
    for (const picked of this.shownSelection) {
      if (ids.has(picked.id)) continue
      this.droppedPicks.delete(picked.id)
      this.droppedPicks.set(picked.id, { picked, node: this.pickedNodes.get(picked.id) })
      const [oldest] = this.droppedPicks.keys()
      if (this.droppedPicks.size > MAX_DROPPED_PICKS) this.droppedPicks.delete(oldest)
    }
    this.shownSelection = selection
    for (const id of this.pickedNodes.keys()) if (!ids.has(id)) this.pickedNodes.delete(id)
    if (this.hoveredPick && !ids.has(this.hoveredPick)) this.hoveredPick = null
    this.syncOutlined()
    this.syncHighlight()
  }

  /** What the overlay outlines while the user picks: the selection, and a pick being read. */
  private syncOutlined() {
    const selection = this.currentSelection()
    // Each keeps its number in the whole selection, so one with nothing to outline (its node
    // gone after a reload) doesn't shift the badges after it off their markers.
    const outlined = selection.flatMap((picked, i): NumberedOutline[] => {
      const note = normalizePickNote(picked.note)
      const number = i + 1
      if (isRegion(picked)) {
        return picked.crop && !picked.phone
          ? [
              {
                id: picked.id,
                kind: 'region',
                number,
                area: picked.crop.area,
                ...(note ? { note } : {}),
              },
            ]
          : []
      }
      const node = this.pickedNodes.get(picked.id)
      return node === undefined
        ? []
        : [{ id: picked.id, kind: 'element', number, node, ...(note ? { note } : {}) }]
    })
    if (this.pendingPick) outlined.push({ ...this.pendingPick, number: selection.length + 1 })
    this.picker.setAutoNote(this.state.remote !== null)
    this.picker.setComments(
      this.state.preview.voice && this.state.remote === null && this.resources.chat !== null,
    )
    this.picker.setOutlined(outlined)
    this.syncPhonePicks()
  }

  /** The same on the phone, whose screen the chrome draws, with its picks' field. */
  private syncPhonePicks() {
    const selection = this.currentSelection()
    const picked = selection.flatMap((each, i) => {
      if (!this.phonePicked.has(each.id)) return []
      const note = normalizePickNote(each.note)
      const kind = isRegion(each) ? ('region' as const) : ('element' as const)
      return [{ id: each.id, number: i + 1, rect: each.rect, kind, ...(note ? { note } : {}) }]
    })
    const { phonePicks } = this.state.preview
    const next: PhonePicks = {
      picked,
      busy: this.phonePickBusy && this.state.preview.selecting,
      prompt: null,
      chat: false,
      feedbackListening: this.feedbackWaiters.size > 0 || this.feedbackCallback !== null,
    }
    if (JSON.stringify(next) !== JSON.stringify(phonePicks)) this.patchPreview({ phonePicks: next })
  }

  /**
   * Outside picking, the page highlights the pick the chat is about: the one whose chip the
   * pointer is over, else the element picked last. Areas only while their chip is hovered.
   * Nothing picked, the highlight goes (a post-turn re-highlight is left alone).
   */
  private syncHighlight() {
    if (this.picker.picking) return
    const selection = this.currentSelection()
    const target =
      selection.find((picked) => picked.id === this.hoveredPick) ??
      selection.findLast((picked) => !isRegion(picked) && this.pickedNodes.has(picked.id))
    const id = target?.id ?? null
    if (id === this.highlightedPick) return
    const had = this.highlightedPick
    this.highlightedPick = id
    if (!target) {
      if (had) void this.inspector.clearHighlight()
      return
    }
    if (isRegion(target)) {
      if (target.crop && !target.phone)
        void this.inspector.highlightArea(target.crop.area).catch(() => undefined)
      return
    }
    const node = this.pickedNodes.get(target.id)
    // It can wait behind an agent screenshot, and a node gone after hot reload doesn't undo
    // the pick.
    if (node !== undefined) void this.inspector.highlight(node).catch(() => undefined)
  }

  /**
   * Inspects a picked element, with its source path relative to the repo root (where the
   * agent works). A monorepo app's dev server reports paths relative to the app's folder
   * (Vite's `/src/App.tsx`), so resolve there first; files in shared packages outside the
   * app only resolve from the root.
   */
  private async inspectElement(
    nodeId: number,
    project: ProjectInfo,
    options: { screenshot?: boolean } = {},
  ) {
    const origin = this.devOrigin()
    if (this.state.remote) {
      return this.inspector.inspect(nodeId, this.state.remote.root, origin, {
        ...options,
        remote: true,
        allowedOrigin: this.state.remote.origin,
      })
    }
    const { root, appDir } = project
    if (!appDir) return this.inspector.inspect(nodeId, root, origin, options)
    const element = await this.inspector.inspect(nodeId, appRoot(project), origin, options)
    if (element.source) {
      return {
        ...element,
        source: { ...element.source, file: posix.join(appDir, element.source.file) },
      }
    }
    const { source } = await this.inspector.inspect(nodeId, root, origin, { screenshot: false })
    return { ...element, source }
  }

  /**
   * The viewport named in each prompt: a device frame's size, or the preview's (Desktop), in
   * CSS pixels at its zoom.
   */
  private promptViewport(): PromptViewport | null {
    // On a canvas's board there's no page in sight; the canvas block says what is.
    if (this.resources.board && !this.resources.board.openId) return null
    const phone = this.shownPhone()
    if (phone) {
      const state = phone.session?.state
      const running = phone.shown && state?.status === 'running'
      const size = running
        ? pointsFromDevice(deviceRect(0, 0, state.screen.width, state.screen.height), state.scale)
        : { width: 0, height: 0 }
      const { width, height } = size
      const simulator = running ? (phone.session?.identity ?? undefined) : undefined
      const expo = this.inExpoGo ? ({ expo: true } as const) : {}
      return {
        name: phone.name,
        width,
        height,
        fixed: true,
        phone: true,
        ...(simulator ? { simulator } : {}),
        ...expo,
      }
    }
    // The user's own, while the agent's check shows another for a moment.
    const { name, size } = viewportSpec(
      this.agentViewport.user ?? this.state.preview.viewport,
      getPrefs().viewportPresets,
    )
    if (size) return { name, ...size, fixed: true }
    const zoom = this.zoomOf('desktop') ?? 1
    const { width, height } = placePreview('desktop', this.previewArea(), zoom).bounds
    return {
      name,
      width: Math.round(width / zoom),
      height: Math.round(height / zoom),
      fixed: false,
    }
  }

  /** The user's guides, named in each prompt while the rulers show them. */
  private promptGuides(): PromptGuides | null {
    if (!this.rulersShown) return null
    const guides = this.guides.list()
    const viewport = this.promptViewport()
    if (!guides.length || !viewport) return null
    return { width: viewport.width, guides }
  }

  private devOrigin() {
    if (this.state.remote) return this.state.remote.origin
    if (this.resources.board) return this.resources.board.origin
    return this.state.devServer.url ? originOf(this.state.devServer.url) : null
  }

  /**
   * Where the agent's app tools may act: the dev server's address, and any other local
   * address it printed this run (an app that sends you from its API's port to its web one);
   * on a canvas, its own file server; on a remote tab, strictly its approved origin.
   */
  private appOrigins(): string[] {
    if (this.state.remote) return [this.state.remote.origin]
    const origin = this.devOrigin()
    if (this.resources.board) return origin ? [origin] : []
    const printed = this.resources.devServer?.printedOrigins() ?? []
    return [...new Set([...(origin ? [origin] : []), ...printed])]
  }

  // Chat

  /**
   * On a canvas, each image's full-quality copy (`SentImage.asset`) is saved to its assets/
   * first, and the agent is told where; a project's folder is the user's repo, so nothing is
   * written there and the copies are dropped. So are they for a session command (/compact),
   * which goes to the agent without its images.
   */
  async sendChatMessage(
    text: string,
    sent: SentImage[],
    ids: string[] = [],
    followUp: string | null = null,
    steer = false,
  ) {
    const recordings = this.recordings
    const chat = this.resources.chat
    if (!chat || !recordings) return false
    const generation = this.resources.generation
    const board = this.resources.board
    let images: ImageAttachment[] = []
    try {
      images =
        board && chat.takesImages(text)
          ? await saveChatImages(board.root, sent, () => this.resources.stillCurrent(generation))
          : sent.map(({ asset: _, ...image }) => image)
      const clips = await recordings.attachments(ids)
      if (
        this.resources.chat === chat &&
        this.resources.stillCurrent(generation) &&
        chat.send(text, images, clips, followUp, steer)
      ) {
        recordings.retain(ids)
        // A message from outside the chat (the board's starters): the chat shows it going.
        if (this.panel.untuck()) this.layout()
        return true
      }
    } catch {
      // Not sent, as below.
    }
    // The draft stays to be sent again, and with it its images: they'd be saved twice.
    if (board) await discardChatImages(board.root, images).catch(() => undefined)
    return false
  }

  /** The toolbar's branch, from the HEAD file: on open, focus and a turn's end. */
  async refreshBranch() {
    const root = this.state.project?.root
    if (!root || this.resources.board || this.state.remote) return
    const branch = await branchStatus(root)
    if (this.disposed || this.state.project?.root !== root) return
    const now = this.state.branch
    if (now?.branch === branch?.branch && (now === null) === (branch === null)) return
    this.patch({ branch })
  }

  // Project setup (WindowState.setup)

  /** Runs the picked monorepo app from now on, and remembers it for this project. */
  chooseApp(dir: string) {
    const project = this.state.project
    if (!project || !this.apps.some((app) => app.dir === dir)) return
    if (this.resources.devServer && this.switchingApp === this.resources.devServer) return
    setPrefs({ apps: { ...getPrefs().apps, [project.root]: dir } })
    // Picking an app is picking what runs: a start command set in Gui gives way.
    if (project.custom) void saveStartCommand(project.root, null).catch(() => undefined)
    void this.runApp(dir)
  }

  /** The canvas's button for a project that isn't set up yet, and "Try again" after a failure. */
  installDependencies() {
    void this.setUpAndStart()
  }

  async createEnvFile() {
    if (this.state.remote) return
    const root = this.state.project?.root
    const env = this.state.setup?.env
    if (!root || !env) return
    if (!env.created) {
      try {
        await createEnvFile(root, env)
      } catch (error) {
        console.error('[gui] failed to create the env file', error)
        return
      }
      if (this.state.project?.root !== root) return
      this.patchSetup({ env: { ...env, created: true } })
    }
    this.openEnvFile()
  }

  openEnvFile() {
    const root = this.state.project?.root
    const env = this.state.setup?.env
    if (!root || !env?.created) return
    void envFile(root, env.target)
      .then(openAsText)
      .catch((error: unknown) =>
        dialog.showErrorBox(
          "Couldn't open the env file",
          error instanceof Error ? error.message : String(error),
        ),
      )
  }

  /**
   * Gets the project running: installs dependencies if they're missing or changed, then
   * starts the dev server. An untrusted project asks first, whether it's opening or the user
   * clicked; a trusted one asks again when its scripts changed.
   */
  private async setUpAndStart(agreed: string | null = null) {
    const { project, setup } = this.state
    const devServer = this.resources.devServer
    if (!project || !devServer || setup?.apps) return
    // Undo needs git from the first turn: find out now whether it runs, so a missing install
    // shows as a banner rather than macOS's own prompt mid-turn.
    void developerTools.gitAvailable()
    if (this.settingUp === devServer || setup?.dependencies === 'installing') return
    this.settingUp = devServer
    this.missingCommand = false
    try {
      const installs = project.devCommand ? await this.installsFor(project) : []
      if (devServer !== this.resources.devServer) return
      // Nothing can install or run without Node.js, nor can the agent build an app with it:
      // offer Gui's own first. Once it's set up, this runs again (onNodeRuntime). A start
      // command of the user's own that isn't Node's (`python manage.py runserver`) doesn't.
      if (needsNode(project, installs) && (await nodeRuntime.missingFor(project.packageManager))) {
        if (devServer === this.resources.devServer) this.patchSetup({ node: nodeRuntime.state })
        return
      }
      // The user's Node.js may be older than the project says it needs: then it runs on Gui's.
      const pathFirst = needsNode(project, installs)
        ? await this.guiNodeFor(project, devServer)
        : null
      if (devServer !== this.resources.devServer || pathFirst === 'installing') return
      devServer.setPathFirst(pathFirst)
      if (this.state.setup?.node) this.patchSetup({ node: null })
      if (!project.devCommand) return void (await this.confirmFolder(project, agreed))
      if (project.custom?.url && !project.expo) {
        const checked = validateStartCommandUrl(project.custom.url)
        if ('error' in checked) return devServer.fail(checked.error)
      }
      if (!(await this.confirmScripts(project, installs, agreed))) return
      if (devServer !== this.resources.devServer) return
      this.watchStartFiles(project)
      const installed = installs.length === 0 || (await this.install(devServer, project, installs))
      // From now on a change to what it starts from restarts it; an install's own changes
      // to the lockfile came before this.
      const signature = await startSignature(project)
      if (!installed || devServer !== this.resources.devServer) return
      this.startedSignature = signature
      // The package manager is checked before every start: it may have gone since the install.
      const tool = packageManagerOf(project.devCommand)
      const missing = tool && (await missingPackageManager(tool, await getShellEnv()))
      if (devServer !== this.resources.devServer) return
      if (missing) {
        this.missingCommand = true
        this.countStartFailure('command_missing')
        return devServer.fail(missing)
      }
      await devServer.start(project.devCommand, project.custom?.url ?? null, project.expo)
    } finally {
      if (this.settingUp === devServer) this.settingUp = null
    }
  }

  /**
   * Gui's Node.js `bin` folder when the project states the Node.js it needs (`engines.node`),
   * the user's doesn't meet it and Gui's does (`wantsGuiNode`); null to run it as it is.
   * 'installing' when Gui's isn't there yet: it downloads, with its card, and once it's
   * ready the project is set up again (`onNodeRuntime`).
   */
  private async guiNodeFor(
    project: ProjectInfo,
    devServer: DevServer,
  ): Promise<string | null | 'installing'> {
    const ranges = await nodeRanges(project.root, project.appDir)
    if (ranges.length === 0) return null
    const has = await nodeVersionIn(appRoot(project), await getShellEnv())
    if (has === null || !wantsGuiNode(ranges, has, NODE.version)) return null
    console.log(
      `[gui] the project needs Node.js ${ranges.join(' and ')}, ${THIS_COMPUTER} has ${has}: using Gui's ${NODE.version}`,
    )
    const bin = await nodeRuntime.installedBin()
    if (bin || devServer !== this.resources.devServer) return bin
    void nodeRuntime.install()
    const newer = { needs: oldestAllowed(ranges) ?? ranges.join(' and '), has }
    this.patchSetup({ node: { ...nodeRuntime.state, newer } })
    return 'installing'
  }

  /**
   * The login shell's environment arrived after a fallback PATH stood in (shell-env.ts): a
   * start that stopped for want of Node.js or its package manager tries again. Nothing that's
   * running or starting is touched.
   */
  shellEnvArrived() {
    if (this.disposed) return
    const { setup, devServer } = this.state
    const nodeMissing = setup?.node?.status === 'missing'
    if (!nodeMissing && !this.missingCommand) return
    if (devServer.status === 'running' || devServer.status === 'starting') return
    this.missingCommand = false
    void (nodeMissing ? this.setUpAndStart() : this.retryStartup())
  }

  /** What to install before starting: after a failed install, all of it again. */
  private async installsFor(project: ProjectInfo) {
    if (this.state.setup?.dependencies === 'failed') return installTargets(project)
    return installsNeeded(project)
  }

  /**
   * Installs where it's needed (the workspace root, an app with its own package.json),
   * streaming into the logs. True when every install succeeded.
   */
  private async install(devServer: DevServer, project: ProjectInfo, installs: InstallTarget[]) {
    const current = () => devServer === this.resources.devServer
    this.patchSetup({ dependencies: 'installing' })
    const env = await getShellEnv()
    for (const target of installs) {
      const missing = await missingPackageManager(target.packageManager, env)
      if (!current()) return false
      if (missing) {
        devServer.print(missing)
        this.patchSetup({ dependencies: 'failed' })
        this.missingCommand = true
        this.countStartFailure('command_missing')
        return false
      }
      // Marked as not installed until it succeeds: an install cut short leaves a partial
      // node_modules that must not pass for installed next time.
      try {
        await recordInstall(project.root, target.dir, '')
      } catch (error) {
        console.error('[gui] failed to clear the installed dependencies', error)
        if (current()) {
          devServer.print("Gui couldn't record the dependency setup. Try installing again.")
          this.patchSetup({ dependencies: 'failed' })
        }
        return false
      }
      if (!current()) return false
      const dir = target.dir ? join(project.root, target.dir) : project.root
      const command = installCommand(target.packageManager)
      const result = await devServer.runTask(command, dir, INSTALL_TIMEOUT_MS)
      if (!current()) return false
      if (result === 'timeout') {
        devServer.print(
          `${command} ran for ${INSTALL_TIMEOUT_MS / 60_000} minutes without finishing, so Gui stopped it. The logs show where it got stuck.`,
        )
      }
      if (result !== 0) {
        this.patchSetup({ dependencies: 'failed' })
        // Null is a stopped install (or one that couldn't run), not one that failed.
        if (result !== null) this.countStartFailure('install_failed')
        return false
      }
      try {
        await recordInstalled(project, target.dir)
      } catch (error) {
        console.error('[gui] failed to record the installed dependencies', error)
        if (current()) {
          devServer.print("Gui couldn't record the installed dependencies. Try installing again.")
          this.patchSetup({ dependencies: 'failed' })
        }
        return false
      }
      if (!current()) return false
    }
    this.patchSetup({ dependencies: 'ok' })
    return true
  }

  /**
   * Watches the files the app starts from, in its folder and the root, and restarts it when
   * they change. Follows the app: a switch to another one watches its folder instead.
   */
  private watchStartFiles(project: ProjectInfo) {
    const resources = this.resources
    const generation = resources.generation
    void reloadsItself(project).then((selfReloading) => {
      if (!resources.stillCurrent(generation)) return
      const dirs = startDirs(project)
      const current = resources.startWatch
      if (current?.key === StartWatch.keyOf(dirs, selfReloading)) {
        return
      }
      current?.close()
      resources.startWatch = new StartWatch(dirs, selfReloading, () => {
        if (resources.stillCurrent(generation)) this.onStartFilesChanged()
      })
    })
  }

  /** The app's start files changed: restart it, once any turn in progress is over. */
  private onStartFilesChanged() {
    if (this.resources.chat?.turnRunning) {
      this.restartAfterTurn = true
      return
    }
    void this.restartForChanges()
  }

  /**
   * Restarts the app because what it starts from changed: not if it isn't running (stopped,
   * or never agreed to), nor if the files hash as they did when it started.
   */
  private async restartForChanges() {
    const resources = this.resources
    const generation = resources.generation
    const { project, devServer, setup } = this.state
    if (!project?.devCommand || this.resources.chat?.turnRunning) {
      if (project?.devCommand) this.restartAfterTurn = true
      return
    }
    // Busy starting or installing: look again once that's done.
    if (this.settingUp || this.retrying) {
      const watch = this.resources.startWatch
      watch?.schedule()
      return
    }
    if (devServer.status === 'idle' && setup?.dependencies !== 'failed') return
    const signature = await startSignature(project)
    if (signature === this.startedSignature || !resources.stillCurrent(generation)) return
    const now = Date.now()
    this.autoRestarts = this.autoRestarts.filter((at) => now - at < AUTO_RESTART_WINDOW_MS)
    if (this.autoRestarts.length >= MAX_AUTO_RESTARTS) return
    this.autoRestarts.push(now)
    this.resources.devServer?.print('Your project’s setup changed, so Gui is restarting your app.')
    await this.retryStartup()
  }

  /** Switches the dev server to another monorepo app, then sets it up and starts it. */
  private async runApp(dir: string) {
    const devServer = this.resources.devServer
    const root = this.state.project?.root
    if (!devServer || !root) return
    this.switchingApp = devServer
    try {
      await devServer.stopAndWait()
      const { project } = await detectProject(root, dir)
      const env = await detectEnv(root, project.appDir)
      if (devServer !== this.resources.devServer) return
      devServer.setCwd(appRoot(project))
      this.patch({ project, setup: this.nextSetup({ apps: null, env }) })
      this.showSavedTarget()
    } finally {
      if (this.switchingApp === devServer) this.switchingApp = null
    }
    await this.setUpAndStart()
  }

  /** "Switch app…": stops the current app and asks again. */
  private showAppChooser() {
    void this.resources.devServer?.stop()
    void this.inspector.clearHighlight()
    this.preview.setVisible(false)
    this.preview.webContents.loadURL('about:blank').catch(() => undefined)
    this.patchPreview({ url: null, error: null, visible: false, selecting: false })
    this.patchSetup({ apps: this.apps })
  }

  /** Gui's Node.js download moved on: follow it while waiting on it, and go on once it's in. */
  private onNodeRuntime = (node: NodeSetup) => {
    const shown = this.state.setup?.node
    if (!shown) return
    if (node.status !== 'ready') return this.patchSetup({ node: { ...node, newer: shown.newer } })
    this.patchSetup({ node: null })
    void this.setUpAndStart()
  }

  /** The user's app didn't start: counted once per reason each time the project is opened. */
  private countStartFailure(reason: AppStartFailure) {
    const counted = this.resources.startFailures
    if (counted.has(reason)) return
    counted.add(reason)
    track('app_start_failed', { reason })
  }

  private patchSetup(patch: Partial<ProjectSetup>) {
    this.patch({ setup: this.nextSetup(patch) })
  }

  private nextSetup(patch: Partial<ProjectSetup>) {
    const setup = this.state.setup ?? { apps: null, dependencies: 'ok', env: null }
    return settleSetup({ ...setup, ...patch })
  }

  // Getting a failed start going again (the agent's dev server tools, start commands)

  /**
   * Gets the app going again from the top, as the project is now: the agent (or the user)
   * may have changed its scripts, installed its packages or set a start command since. Stops
   * what's running, reads the project again, then installs if needed and starts it.
   */
  retryStartup(): Promise<void> {
    this.retrying ??= this.restartFromTop().finally(() => {
      this.retrying = null
    })
    return this.retrying
  }

  private async restartFromTop() {
    const devServer = this.resources.devServer
    const root = this.state.project?.root
    // A setup in flight (installing, or asking to run the project) goes on by itself.
    if (!devServer || !root || this.settingUp === devServer) return
    // This reads the project as it is now: a restart waiting on the turn's end would only
    // ask about the same change again.
    this.restartAfterTurn = false
    devServer.clearExit()
    await devServer.stopAndWait()
    const { project, apps, choosing } = await resolveProject(root, getPrefs().apps[root] ?? null)
    const setup = await detectSetup(project, choosing ? apps : null)
    if (devServer !== this.resources.devServer) return
    this.apps = apps
    devServer.setCwd(appRoot(project))
    // Gui's own Node.js download goes on whatever the project says now, and the card asking
    // to run it stays until the project's read again (`setUpAndStart`), rather than flicker.
    const node = this.state.setup?.node ?? null
    const consent = this.state.setup?.consent ?? null
    this.patch({
      project,
      setup:
        node || consent
          ? settleSetup({
              ...(setup ?? { apps: null, dependencies: 'ok', env: null }),
              node,
              consent,
            })
          : setup,
    })
    this.showSavedTarget()
    // The page's error was about the old server; the canvas follows the new one.
    if (this.state.preview.error) this.patchPreview({ error: null })
    if (project.devCommand || choosing) this.stopWatchingForApp()
    else if (!this.appWatcher) this.watchForApp(root)
    await this.setUpAndStart()
  }

  /** Resolves once the app shows in the preview, has failed, is waiting on the user, or after `ms`. */
  private async waitForStart(ms: number) {
    const deadline = Date.now() + ms
    while (Date.now() < deadline && !this.disposed) {
      const { devServer, setup, preview } = this.state
      if (setup?.apps || setup?.node || setup?.dependencies === 'failed') return
      if (devServer.status === 'exited' || preview.error) return
      if (devServer.status === 'running' && this.appShown) return
      if (devServer.status === 'idle' && !this.settingUp && !this.retrying) return
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  }

  /** How getting the app going went, for the agent: the headline, the state, the output. */
  private startOutcome() {
    const { devServer, preview } = this.state
    const { device } = preview
    const headline =
      startupFailure(this.state) ??
      (devServer.status === 'running' && 'message' in device
        ? `The app is running at ${devServer.url}, but not on the phone. ${device.message}`
        : devServer.status === 'running' && this.appShown
          ? `The app is running at ${devServer.url}, and the preview shows it.`
          : devServer.status === 'starting' || devServer.status === 'running'
            ? 'Still starting. Check again in a moment with dev_server_logs.'
            : "The app isn't running.")
    const output = logTail(this.getLogs(), AGENT_LOG_LINES)
    return [headline, describeServer(this.state), `Latest output:\n${output || '(none)'}`].join(
      '\n\n',
    )
  }

  /** dev_server_restart: gets the app going again and waits to see how it went. */
  private async restartForAgent() {
    if (!this.state.project) throw new Error('No project is open')
    this.agentRestartedAt = Date.now()
    this.agentDeclined = null
    this.agentStarting++
    try {
      await this.retryStartup()
    } finally {
      this.agentStarting--
    }
    if (this.agentDeclined === 'declined')
      return "The user declined to run the project's changed scripts, so Gui didn't start the app. Don't try to start it another way; tell the user what changed and why."
    if (this.agentDeclined === 'waiting')
      return "Gui is waiting for the user to agree to run the project's scripts, so it didn't start the app. Don't try to start it another way; tell the user what changed and why."
    await this.waitForStart(AGENT_START_WAIT_MS)
    return this.startOutcome()
  }

  /**
   * set_start_command: the agent's start command, once the user has seen and approved it
   * (which trusts the project, as starting it would), then the app started with it.
   */
  private async setStartCommandForAgent(input: StartCommandInput | null) {
    const project = this.state.project
    if (!project) throw new Error('No project is open')
    if (!input) {
      if (!project.custom)
        return `Gui already runs the start command it detects.\n\n${describeServer(this.state)}`
      await saveStartCommand(project.root, null)
      return this.restartForAgent()
    }
    const start = await validateStartCommand(project.root, input)
    const where = start.dir ? ` in the ${promptName(start.dir)} folder` : ''
    const address = start.url ? `, at ${promptName(start.url)}` : ''
    const agreed = await this.askToTrust(
      project.root,
      {
        message: `Start ${promptName(project.name)} a different way?`,
        detail: `Your agent wants Gui to start this app${where}${address} with:\n\n${promptText(start.command, MAX_START_COMMAND)}\n\nGui will run it now and whenever you open this project. You can go back to the detected command in Settings. It runs code on ${YOUR_COMPUTER}. Only use commands you trust.`,
        buttons: ['Use This Command', 'Cancel'],
        // The agent asked, not the user: Return mustn't be what agrees.
        defaultId: 1,
      },
      // The command is agreed to; the project's install scripts aren't, yet.
      (await trustedScripts(project.root)) ?? NOTHING_AGREED,
    )
    if (!agreed) return 'The user declined. Gui still starts the app the way it did.'
    if (this.state.project?.root !== project.root) throw new Error('The project was closed')
    await saveStartCommand(project.root, start)
    return this.restartForAgent()
  }

  /**
   * The user's own start command, from the canvas (null: back to what Gui detects). They
   * wrote it, so it's trusted. Throws what's wrong with it, to show under the field.
   */
  async setStartCommand(input: StartCommandInput | null) {
    if (this.state.remote) return
    const root = this.state.project?.root
    if (!root) return
    const start = input ? await validateStartCommand(root, input) : null
    await saveStartCommand(root, start)
    // They wrote it: it runs without asking. Install scripts they haven't seen still ask.
    if (start) await this.trustCommand(root)
    // Not waited on: installing can take minutes, and the canvas follows it.
    if (this.state.project?.root === root) void this.retryStartup()
  }

  /** The user's own start command: the project is trusted to run it. */
  private async trustCommand(root: string) {
    await trust(root)
    if (!(await trustedScripts(root))) await recordTrustedScripts(root, NOTHING_AGREED)
  }

  removeQueued(id: string) {
    this.resources.chat?.removeQueued(id)
  }

  clearQueued() {
    this.resources.chat?.clearQueued()
  }

  editQueued(id: string, text: string) {
    this.resources.chat?.editQueued(id, text)
  }

  moveQueued(id: string, index: number) {
    this.resources.chat?.moveQueued(id, index)
  }

  sendQueuedNow() {
    this.resources.chat?.sendQueuedNow()
  }

  retryTurn(turnId: string) {
    this.resources.chat?.retry(turnId)
  }

  resumeTurn(turnId: string) {
    this.resources.chat?.resume(turnId)
  }

  sendQueued(id: string) {
    this.resources.chat?.sendQueued(id)
  }

  cancelChat() {
    void this.resources.chat?.cancel()
  }

  /** Auto mode for this tab's project (see ChatMeta.autoApprove); off without one or on remote tabs. */
  get autoApprove() {
    if (this.state.remote) return false
    const root = this.state.project?.root
    return root !== undefined && isAutoApprove(root)
  }

  setAutoApprove(on: boolean) {
    if (this.state.remote) return
    const root = this.state.project?.root
    if (root) saveAutoApprove(root, on)
  }

  /** The model and effort settings the composer offers; null without a chat. */
  get chatModels() {
    return this.resources.chat?.meta.models ?? null
  }

  setAgentSetting(settingId: string, value: string) {
    this.resources.chat?.setAgentSetting(settingId, value)
  }

  /** See ChatController.setProvider. */
  setProvider(value: string) {
    return this.resources.chat?.setProvider(value)
  }

  /** Starts the chat's agent early so the command menu can list its commands. */
  loadCommands() {
    return this.resources.chat?.loadCommands()
  }

  /**
   * ⇧⌘M: shows the chat and opens the composer's picker, on the agent's models, searching;
   * on the agents, for an agent with no models to choose.
   */
  chooseModel() {
    if (!this.resources.chat) return shell.beep()
    this.panel.focusChat()
    this.sendChat(Events.command, 'chooseModel')
  }

  respondPermission(turnId: string, itemId: string, optionId: string | null) {
    this.resources.chat?.respondPermission(turnId, itemId, optionId)
  }

  stopSubagent(turnId: string, subagent: string) {
    this.resources.chat?.stopSubagent(turnId, subagent)
  }

  /**
   * What Agent → Allow (⌘↩) or Don't Allow (⌘⌫) answers: the oldest waiting card, with its
   * Allow or Don't Allow (`allow_once`, `reject_once`; never an "always"). Null when no card
   * waits, or it doesn't offer that.
   */
  permissionAnswer(allow: boolean) {
    const waiting = this.resources.chat?.oldestPermission()
    const kind = allow ? 'allow_once' : 'reject_once'
    const option = waiting?.item.options.find((choice) => choice.kind === kind)
    if (!waiting || !option) return null
    return { turnId: waiting.turnId, itemId: waiting.item.id, optionId: option.optionId }
  }

  answerPermission(allow: boolean) {
    const answer = this.permissionAnswer(allow)
    if (!answer) return shell.beep()
    this.respondPermission(answer.turnId, answer.itemId, answer.optionId)
  }

  restoreTurn(turnId: string) {
    return this.resources.chat?.restoreTurn(turnId)
  }

  copyReply(turnId: string) {
    this.resources.chat?.copyReply(turnId)
  }

  redo() {
    return this.resources.chat?.redo()
  }

  /**
   * Archives the chat and starts an empty one, on `agentId` (the picker's other agents) or the
   * chat's own. It leaves a chat whose reply is running (`replyRunning`) alone unless the user
   * said to `stop` it, so a running turn or a queued message isn't lost unasked: New chat (its
   * button, the menu, ⇧⌘K) asks in the chat first; the picker asked before it sent. From the
   * `menu`, the chat takes the keyboard to ask.
   */
  newChat(agentId?: AgentId, stop = false, menu = false) {
    const chat = this.resources.chat
    if (!chat) return
    if (agentId !== undefined && !agentHealth.has(agentId)) return
    if (!stop && replyRunning(chat.meta)) {
      if (agentId === undefined) {
        if (menu) this.panel.focusChat()
        this.sendChat(Events.command, 'newChat')
      }
      return
    }
    if (agentId === undefined) return void chat.reset()
    agentHealth.ensureChecked(agentId)
    void chat.reset(agentId)
  }

  /**
   * A model from the picker, of any agent it lists, under `provider` for an agent with more
   * than one. The chat's own agent switches to it; another agent takes the chat while nothing
   * has been said in it, and starts a new chat on that model after that: not while the chat
   * works or has messages queued, unless the user said to `stop` it.
   */
  async pickModel(agentId: AgentId, model: string, provider: string | null, stop: boolean) {
    const chat = this.resources.chat
    if (!chat) return
    if (agentId === chat.meta.agentId) {
      const own = chat.meta.models?.provider
      if (provider !== null && own && provider !== own.value) {
        if (!offersChoice(chat.meta.models, own.id, provider)) return
        const refusal = await chat.setProvider(provider)
        if (refusal !== null || this.resources.chat !== chat) return
      }
      const setting = chat.meta.models?.model
      if (setting && chat.meta.agentId === agentId) chat.setAgentSetting(setting.id, model)
      return
    }
    if (!chat.meta.agents.some((agent) => agent.id === agentId)) return
    const list = listedModels(agentId)
    const offered = modelsUnder(agentId, provider)?.options.some(({ value }) => value === model)
    if (!list || !offered) return
    if (chat.started && replyRunning(chat.meta) && !stop) return
    if (provider !== null && list.provider) saveAgentSetting(agentId, list.provider.id, provider)
    saveAgentSetting(agentId, list.model.id, model)
    recordRecentModel({ agentId, model, provider })
    if (chat.started) this.newChat(agentId, true)
    else this.setAgent(agentId)
  }

  /** Archives the open chat, as New chat does; false when it couldn't be. */
  archiveChat() {
    return this.resources.chat?.reset() ?? Promise.resolve(true)
  }

  /** The chat file this tab's chat writes, if one is open. */
  get chatFile() {
    return this.resources.historyFile
  }

  /** The project's archived chats, newest first; none without a project. */
  listChats() {
    const root = this.resources.historyRoot
    return root ? listArchived(root) : Promise.resolve([])
  }

  async openChat(id: string) {
    if (!this.resources.chat) throw new Error('No project is open.')
    await this.resources.chat.openArchived(id)
    this.panel.focusChat()
  }

  async renameChat(id: string, title: string) {
    if (this.resources.historyRoot) await renameArchived(this.resources.historyRoot, id, title)
  }

  async deleteChat(id: string) {
    if (this.resources.historyRoot) await removeArchived(this.resources.historyRoot, id)
  }

  clearSelection() {
    this.pendingFeedback = null
    this.setPicks([])
  }

  /**
   * The chat's own agent, from its picker: it changes this chat while nothing has been said in
   * it, and leaves the default (Settings → Agents) alone. With no project open there's no chat,
   * and the agent picked (the start screen's) is the default.
   */
  setAgent(agentId: AgentId) {
    if (!agentHealth.has(agentId)) return
    agentHealth.ensureChecked(agentId)
    const chat = this.resources.chat
    if (chat) {
      void chat.setAgent(agentId)
      return
    }
    setPrefs({ agentId })
    this.patch({ agentId })
  }

  /** Without a chat, the tab's agent is the default: it follows Settings. */
  showDefaultAgent() {
    const { agentId } = getPrefs()
    if (!this.resources.chat && this.state.agentId !== agentId) this.patch({ agentId })
  }

  setChatSidebarSide(side: 'left' | 'right') {
    this.resources.chat?.setSidebarSide(side)
    this.layout()
    this.host.tabChanged(this, false)
  }

  /** Settings' Chat position, for a chat that's docked or floating otherwise. */
  setChatDocked(docked: boolean) {
    if (this.resources.chat?.meta.docked === !docked) this.setDocked(docked, undefined, false)
  }

  toggleDock() {
    if (!this.resources.chat) return
    if (this.panel.popoutWindow) return this.panel.togglePopOut()
    this.setDocked(!this.resources.chat.meta.docked)
  }

  /**
   * Docks the chat beside the preview, on `side` or the side it was last, or floats it: ⇧⌘D,
   * and the chat dragged to an edge or pulled off it. Either way the preview morphs into the
   * room it gets or gives up, and it's the default for chats from now on. Settings moves it
   * without `reveal`: a chat that's hidden, or out of the way in focus mode, stays so.
   */
  setDocked(docked: boolean, side?: 'left' | 'right', reveal = true) {
    const chat = this.resources.chat
    if (!chat) return
    if (reveal) this.leaveFocusMode()
    // From where it's drawn now, before anything changes: the card turns into the sidebar or
    // back, rather than one replacing the other.
    const shaped = this.panel.shapeTo(docked, side ?? getPrefs().chatSidebarSide)
    // Floating again, it shows the conversation the sidebar did.
    this.panel.showConversation()
    this.panel.untuck()
    this.morphLayout('dock')
    setPrefs(side ? { chatSidebar: docked, chatSidebarSide: side } : { chatSidebar: docked })
    if (side) chat.setSidebarSide(side)
    chat.setDocked(docked)
    if (reveal && !this.state.chatVisible) this.patch({ chatVisible: true })
    // Not on screen to turn from: the sidebar slides in from the edge.
    if (docked && !shaped) this.panel.holdDock()
    this.layout()
  }

  setUpAgent() {
    return this.resources.chat?.setUpAgent() ?? Promise.resolve()
  }

  fixProblems() {
    this.startHeldChat()
    const sent = this.resources.chat?.fixProblems() ?? false
    if (sent) this.panel.focusChat()
    return sent
  }

  /** "Fix with agent" on a start that failed: the agent gets why, and the chat comes forward. */
  fixStartup() {
    this.startHeldChat()
    const sent = this.resources.chat?.fixStartup() ?? false
    if (!sent) return false
    if (!this.state.chatVisible) {
      this.patch({ chatVisible: true })
      this.layout()
    }
    this.panel.focusChat()
    return true
  }

  /**
   * Shows the changed element in the turn, next to how it looked when it was picked: framed
   * like the pick's crop, so the two line up (see `matchingArea`). An area is the same part
   * of the page again, or of the phone's screen. On a phone, anything else is its whole screen.
   */
  private async captureAfter(chat: ChatController, turnId: string, shown: Picked) {
    const tools = this.resources.previewTools
    if (!tools || chat !== this.resources.chat) return
    if (this.showsPhone) return this.captureAfterOnPhone(chat, turnId, shown)
    // An area of the phone's screen is nowhere on the page.
    if (!this.state.preview.visible || shown.phone) return
    const board = this.resources.board
    const openFrame = board?.openId
    if (board && (!openFrame || board.frameAt(this.committedUrl) !== openFrame)) return
    const otherFrame = board && board.frameAt(shown.url) !== openFrame
    const crop = shown.crop ?? null
    const options = isRegion(shown)
      ? { area: crop?.area, fallbackToVisible: !!otherFrame }
      : { selector: shown.selector, matching: crop ?? undefined }
    const shot = await tools.screenshot(options).catch(() => null)
    if (chat !== this.resources.chat || board?.openId !== openFrame) return
    const frame =
      shot && crop && !(otherFrame && isRegion(shown)) ? previewFrame(crop.area, shot.area) : null
    chat.setPreviewAfter(turnId, thumbnail(shot), frame)
  }

  private async captureAfterOnPhone(chat: ChatController, turnId: string, shown: Picked) {
    const { device } = this.resources
    if (!device || !this.phoneShown || device.state.status !== 'running') return
    const { screen, scale } = device.state
    const png = await device.screenshot().catch(() => null)
    if (
      !png ||
      nativeImage.createFromBuffer(Buffer.from(png)).isEmpty() ||
      chat !== this.resources.chat
    )
      return
    const whole = deviceRect(0, 0, screen.width, screen.height)
    const inPoints = pointsFromDevice(whole, scale)
    // The same area, unless it's another phone since.
    const same =
      shown.phone === DEVICE_NAMES[device.kind] &&
      shown.viewport.width === inPoints.width &&
      shown.viewport.height === inPoints.height
    const area =
      same && shown.crop
        ? onScreenRect(deviceRectFromPoints(viewRectFrom(shown.crop.area), scale), screen)
        : whole
    chat.setPreviewAfter(turnId, thumbnail(cropScreen(png, area, screen)), null)
  }

  /**
   * Undoes the newest turn that changed files and hasn't been undone. Only with the chat in
   * view, where its turn shows "Undone" and Redo: hidden, the change would go back unseen.
   */
  async undoLastChange() {
    const chat = this.resources.chat
    const turnId = this.panel.chatInView ? chat?.lastUndoableTurnId() : null
    if (!chat || !turnId) return shell.beep()
    await chat.restoreTurn(turnId).catch(() => shell.beep())
  }

  async redoLastChange() {
    if (!this.panel.chatInView || !this.resources.chat?.meta.redoTurnIds.length) return shell.beep()
    await this.resources.chat.redo().catch(() => shell.beep())
  }

  /** Re-finds an element after hot reload (its old node is gone) and highlights it. */
  private async highlightSelector(selector: string | undefined) {
    if (!selector || !this.pageShown || this.resources.chat?.meta.selection.length) return
    const generation = this.rehighlightGeneration
    // A turn or pick can start while this waits on the inspector; checked again under its lock.
    const current = () =>
      generation === this.rehighlightGeneration && !this.resources.chat?.meta.selection.length
    try {
      const backendNodeId = await this.inspector.querySelector(selector)
      if (!current()) return
      // Set first so a turn starting mid-highlight clears it; a stray clear is harmless.
      this.rehighlightShown = true
      await this.inspector.highlight(backendNodeId, current)
    } catch {
      // The element may legitimately be gone after the edit.
    }
  }

  /** Drops the post-turn re-highlight, shown or still pending (its "after" capture still runs). */
  private cancelRehighlight() {
    this.rehighlightGeneration++
    if (!this.rehighlightShown) return
    this.rehighlightShown = false
    void this.inspector.clearHighlight()
  }

  /** ⌘B and the toolbar's chat button: shows or hides the chat, in whichever form it takes. */
  toggleChat() {
    this.panel.toggleChat()
  }

  /**
   * ⌘L: the cursor in the chat's message box, showing the chat first if it's hidden (or out of
   * its bubble, or ending a pick). It never hides the chat: ⌘B does (`toggleChat`).
   */
  focusMessageBox() {
    this.panel.focusMessageBox()
  }

  /** The message box's Show conversation: the floating panel grows to show it. */
  expandChat() {
    this.panel.expandChat()
  }

  /** A turn's before and after images, over the window, starting with `show` (the one clicked). */
  openComparison(turnId: string, show: ComparisonSide) {
    const preview = this.resources.chat?.previewOf(turnId)
    if (!preview?.after || !this.host.isActive(this)) return
    this.host.openComparison({
      show,
      before: preview.before,
      after: preview.after,
      size: preview.size ?? null,
      frame: preview.frame ?? null,
      fill: preview.fill ?? null,
    })
  }

  /**
   * The before and after over the window closed: the chat has the keyboard back, on the image
   * that opened them, as its page left it.
   */
  returnToChat() {
    const popout = this.panel.popoutWindow
    if (popout) focusWindow(popout)
    else if (!this.host.win.isFocused()) return
    this.chatView.webContents.focus()
  }

  consumeCatchClick() {
    return this.panel.consumeCatchClick()
  }

  chatCollapsed(seq: number) {
    this.panel.chatCollapsed(seq)
  }

  chatBoxHeight(height: number) {
    this.panel.setBoxHeight(height)
  }

  holdChat(held: boolean) {
    this.panel.hold(held)
  }

  chatDrafted(drafted: boolean) {
    this.panel.setDrafted(drafted)
  }

  keepUnsent(part: UnsentPart, json: string) {
    this.unsent[part] = json
  }

  /** A press in the page (the board's, from the chrome): see `ChatPanel.pagePressed`. */
  pagePressed() {
    this.panel.pagePressed()
  }

  /** The chat's own window while popped out, so menus and ⌘W can tell it's this tab's. */
  get popoutWindow() {
    return this.panel.popoutWindow
  }

  /** ⌥⌘L and the chat's header button: into a window of its own, or back into this one. */
  togglePopOut() {
    this.panel.togglePopOut()
  }

  grabChat(at: ChatGrab) {
    this.panel.grabChat(at)
  }

  dragChat(dx: number, dy: number) {
    this.panel.dragChat(dx, dy)
  }

  endDragChat(release: { x: number; y: number } = { x: 0, y: 0 }) {
    this.panel.endDragChat(release)
  }

  chatMorphed(form: ChatForm, seq: number) {
    this.panel.chatMorphed(form, seq)
  }

  resizeChat(edge: PanelEdge, dx: number, dy: number) {
    this.panel.resizeChat(edge, dx, dy)
  }

  endResizeChat() {
    this.panel.endResizeChat()
  }

  /**
   * Screenshot menu for the preview: copy, copy full page, save, attach to chat. At the
   * pointer, or with its top-left corner at `at` in `sender`'s page (the toolbar's button, for
   * ⇧⌘S). Resolves with what was done; null when dismissed, cancelled or the capture failed.
   */
  async screenshotMenu(
    sender: WebContents | null = null,
    at: { x: number; y: number } | null = null,
  ): Promise<ScreenshotResult | null> {
    const tools = this.resources.previewTools
    const project = this.state.project
    if (this.screenshotting) return null
    if (!tools || !project || !this.canCapture()) {
      shell.beep()
      return null
    }
    this.screenshotting = true
    try {
      const action = await this.chooseScreenshot(at && this.inWindow(sender, at))
      if (!action || tools !== this.resources.previewTools || !this.canCapture()) return null
      // Inspect mode's hover highlight is drawn into the page, so leave it first.
      if (this.state.preview.selecting) await this.setSelecting(false)
      // At the display's own resolution, and without the selection highlight.
      const png = await this.captureForUser(tools, action === 'copy-full-page')
      const name = screenshotName(project.name)
      switch (action) {
        case 'copy':
        case 'copy-full-page':
          await clipboard.write([
            new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) }),
          ])
          return 'copied'
        case 'save':
          return (await this.saveScreenshot(png, name)) ? 'saved' : null
        case 'attach':
          return this.attachScreenshot(png, name) ? 'attached' : null
      }
    } catch (error) {
      console.error('[gui] screenshot failed', error)
      shell.beep()
      return null
    } finally {
      this.screenshotting = false
    }
  }

  private async captureForUser(tools: PreviewTools, fullPage: boolean) {
    const { device } = this.resources
    if (this.showsPhone && device) return Buffer.from(await device.screenshot())
    const shot = await tools.screenshot({ fullPage, fullResolution: true })
    return Buffer.from(shot.data, 'base64')
  }

  /**
   * Like the agent's tools: the phone, or only the local app, never a page it linked to or a
   * website.
   */
  private canCapture() {
    if (this.showsPhone) return this.phoneShown
    return (
      this.pageShown &&
      this.state.preview.website === null &&
      this.isAllowedPreviewUrl(this.preview.webContents.getURL())
    )
  }

  /** Resolves with the chosen item, or null when the menu closes without a choice. */
  private chooseScreenshot(at: { x: number; y: number } | null) {
    return new Promise<ScreenshotAction | null>((resolve) => {
      const item = (
        label: string,
        action: ScreenshotAction,
        enabled = true,
      ): MenuItemConstructorOptions => ({ label, enabled, click: () => resolve(action) })
      popupMenu(
        [
          item('Copy Screenshot', 'copy'),
          // A phone's screen is all there is.
          ...(this.showsPhone ? [] : [item('Copy Full Page', 'copy-full-page')]),
          item('Save Screenshot…', 'save'),
          { type: 'separator' },
          item('Attach to Chat', 'attach', this.resources.chat !== null),
        ],
        {
          window: this.host.win,
          ...at,
          // Electron runs a chosen item's click before this, so this only settles a dismissal.
          callback: () => resolve(null),
        },
      )
    })
  }

  /** False when the user cancelled the save panel. */
  private async saveScreenshot(png: Buffer, name: string) {
    const { canceled, filePath } = await dialog.showSaveDialog(this.host.win, {
      defaultPath: join(app.getPath('desktop'), `${name}.png`),
      filters: [{ name: 'PNG Image', extensions: ['png'] }],
    })
    if (canceled || !filePath) return false
    await writeFile(filePath, png)
    return true
  }

  /** Adds the screenshot to the composer as a reference image, then shows the chat. */
  private attachScreenshot(png: Buffer, name: string) {
    if (!this.resources.chat) return false
    const image = nativeImage.createFromBuffer(png)
    if (image.isEmpty()) throw new Error("Couldn't read the captured image")
    this.panel.focusChat()
    this.sendChat(Events.chatAttach, chatImage(image, name))
    return true
  }

  /** Gui's own views that take the keyboard: the chat, the chrome and Design mode's overlay. */
  private keyboardViews() {
    const views = [this.chatView.webContents, this.host.win.webContents]
    if (this.picker.view.getVisible()) views.push(this.picker.view.webContents)
    return views.filter((wc) => !wc.isDestroyed())
  }

  /** The view of Gui's own that has the keyboard, if one has. */
  private keyboardOwner() {
    return this.keyboardViews().find((wc) => wc.isFocused()) ?? null
  }

  /**
   * Gives the keyboard back to the view that had it before the page loaded, if the load took
   * it: while a view of Gui's own has it (that one, or one the user went to since, such as
   * Design mode's note), it stays there. True when it gave it back.
   */
  private keepKeyboard() {
    const owner = this.keyboardBeforeLoad
    if (!owner || !this.keyboardViews().includes(owner) || this.keyboardOwner()) return false
    if (!this.host.isActive(this) || !this.host.win.isFocused()) return false
    owner.focus()
    return true
  }

  /** Places the tab's views over the canvas; only the active tab's are in the window. */
  layout() {
    // Focus mode, which lays the tab out again, hides the drawer.
    this.syncDrawerOutput()
    if (this.disposed || !this.host.isActive(this)) return
    const area = this.previewArea()
    const preview = this.state.preview
    // Even while nothing shows, so a page that loads lays out at its viewport's size at once.
    const { viewport } = preview
    const { bounds, emulation } = placePreview(viewport, area, this.zoomOf(viewport))
    this.placement = bounds
    const covered = this.host.sheetShown
    // A phone shows in the page's place.
    const visible = this.pageShown && area.width > 0 && !covered
    // Nothing on screen to morph into: the new layout is simply there.
    if (!visible) this.morph.finish(false)
    // Desktop's zoom emulates too, without a frame.
    const frame = viewportSpec(viewport).size !== null && emulation
    // Where the view goes: here, or mid-morph where its resize has got to on the way.
    const placed = { rect: bounds, scale: emulation?.scale ?? 1, frame: frame ? viewport : null }
    const live = this.morph.place(placed)
    this.preview.setBounds(live?.rect ?? bounds)
    this.preview.setVisible(visible)
    // A website the agent opened lies over the app, in its viewport, whether or not the app
    // has a page to show; with the app on a phone, it stays out of sight. Wait for its first
    // navigation to paint so it never flashes blank.
    const website = this.website
    const websiteShown = website?.painted === true && !this.showsPhone && area.width > 0 && !covered
    if (website) {
      website.view.setBounds(bounds)
      website.view.setVisible(websiteShown)
      website.emulation.set(emulation)
      if (website.picker.guiding) {
        if (websiteShown) website.picker.setBounds(bounds)
        else website.picker.endGuide()
      }
      // Back in sight mid-turn: held again.
      if (websiteShown) this.holdWebsite()
    }
    // Picking needs the page (or the phone) on screen, where the overlay lies over it.
    if (covered && this.showsPhone && preview.selecting) void this.setSelecting(false)
    if (this.picker.picking) {
      if (visible) this.picker.setBounds(bounds)
      else void this.setSelecting(false)
    } else if (this.picker.guiding) {
      if (visible) this.picker.setBounds(bounds)
      else this.endGuide()
    }
    this.emulation.set(live ? live.emulation : emulation)
    // Guides follow the app's own page, at rest: not mid-morph, nor under a website or a sheet.
    const guided = visible && !live && !website && !this.resources.board
    this.guides.place(this.host.win.contentView, guided ? bounds : null, this.host.canvas)
    // Mid-morph the chrome draws the device frame where the view is; this one shows once it rests.
    const rect = inCanvas(bounds, this.host.canvas)
    this.showFrame(frame && !this.showsPhone ? { viewport, rect, scale: frame.scale } : null)
    this.panel.layoutChat()
  }

  /** Tells the chrome where the device frame is, to draw its edge and label, when that changes. */
  private showFrame(frame: ViewportFrame | null) {
    const shown = this.state.preview.frame
    const same =
      frame === shown ||
      (frame !== null &&
        shown !== null &&
        frame.viewport === shown.viewport &&
        frame.scale === shown.scale &&
        frame.rect.x === shown.rect.x &&
        frame.rect.y === shown.rect.y &&
        frame.rect.width === shown.rect.width &&
        frame.rect.height === shown.rect.height)
    if (!same) this.patchPreview({ frame })
  }

  /**
   * Before a change that moves or resizes the preview: it morphs into its new layout (when the
   * preview is on screen and nothing's being picked or walked through, whose overlay is placed
   * at the final layout), rather than jumping there.
   */
  morphLayout(kind: MorphKind) {
    this.morph.request(kind, this.morphEligible())
    this.panel.holdFloat()
    // Mid-move a request only retargets, so `moving` won't come again: fly now.
    if (this.morph.moving) this.panel.flyHeld()
  }

  /** The preview is in sight and nothing lies over it, so a change can morph it. */
  private morphEligible() {
    const { win } = this.host
    // A website over the app would morph the app's page, out of sight: it simply resizes.
    return (
      !this.disposed &&
      this.website === null &&
      this.host.isActive(this) &&
      this.pageShown &&
      !this.state.preview.selecting &&
      !this.picker.guiding &&
      !this.host.sheetShown &&
      win.isVisible() &&
      !win.isMinimized()
    )
  }

  /**
   * The canvas: the chrome already leaves room for the sidebar (`sidebarWidth`). With the
   * rulers on, a project's page moves over for them, along the canvas's top and left edges.
   */
  private previewArea(): Rect {
    const canvas = this.host.canvas
    if (!this.rulersShown) return canvas
    return {
      x: canvas.x + RULER_SIZE,
      y: canvas.y + RULER_SIZE,
      width: Math.max(0, canvas.width - RULER_SIZE),
      height: Math.max(0, canvas.height - RULER_SIZE),
    }
  }

  /** The rulers are on, and this is a project's preview (a canvas has none). */
  private get rulersShown() {
    return (
      this.guides.on && this.state.project !== null && !this.resources.board && !this.showsPhone
    )
  }

  /** What the chrome's rulers show now (null: nothing), when it asks. */
  rulers() {
    return this.guides.rulers()
  }

  rulerDrag(axis: 'x' | 'y', phase: 'move' | 'end' | 'cancel', at: Point) {
    this.guides.rulerDrag(axis, phase, at)
  }

  guidePointer(id: string, phase: GuidePointerPhase, at: Point) {
    this.guides.stripPointer(id, phase, at)
  }

  /** The preview's page scrolled to `x`, `y` (its preload says). */
  previewScrolled(x: number, y: number) {
    this.guides.setScroll(x, y)
  }

  // Native menus

  showTooltip(sender: WebContents, request: TooltipRequest) {
    const inChat = sender === this.chatView.webContents
    const win = inChat ? (this.panel.popoutWindow ?? this.host.win) : this.host.win
    const offset = inChat && !this.panel.popoutWindow ? this.chatView.getBounds() : { x: 0, y: 0 }
    windowTooltip(win).show({
      ...request,
      anchor: {
        x: request.anchor.x + offset.x,
        y: request.anchor.y + offset.y,
        width: request.anchor.width,
        height: request.anchor.height,
      },
      ...(request.barBottom !== undefined ? { barBottom: request.barBottom + offset.y } : {}),
    })
  }

  hideTooltip(sender: WebContents) {
    const win =
      sender === this.chatView.webContents
        ? (this.panel.popoutWindow ?? this.host.win)
        : this.host.win
    hideWindowTooltip(win)
  }

  showDevServerMenu(at?: Point) {
    hideWindowTooltip(this.host.win)
    const pos = at ? { x: Math.round(at.x), y: Math.round(at.y) } : {}
    if (this.state.remote) {
      const url = this.state.preview.url ?? this.state.remote.url
      const template: MenuItemConstructorOptions[] = [
        { label: 'Reload Preview', click: () => this.reload() },
        { type: 'separator' },
        {
          label: 'Open in Browser',
          enabled: !!url,
          click: () => {
            if (url) openExternal(url).catch(() => undefined)
          },
        },
      ]
      popupMenu(template, { window: this.host.win, ...pos })
      return
    }
    const { status, url } = this.state.devServer
    const running = status === 'running' || status === 'starting'
    const showingLogs = this.state.drawer.open && this.state.drawer.tab === 'server'
    const template: MenuItemConstructorOptions[] = [
      running
        ? { label: 'Restart Dev Server', click: () => this.restartDevServer() }
        : {
            label: 'Start Dev Server',
            enabled: !!this.state.project?.devCommand,
            click: () => this.startDevServer(),
          },
      { label: 'Stop Dev Server', enabled: running, click: () => this.stopDevServer() },
      { type: 'separator' },
      {
        label: showingLogs ? 'Hide Logs' : 'Show Logs',
        click: () => (showingLogs ? this.setDrawerOpen(false) : this.showLogs()),
      },
      {
        label: 'Open in Browser',
        enabled: !!url,
        click: () => {
          if (url) openExternal(this.state.preview.url ?? url).catch(() => undefined)
        },
      },
    ]
    popupMenu(template, { window: this.host.win, ...pos })
  }

  /**
   * The chat header's More menu: its less-used actions. Pop Out happens here; the pull
   * request sheet and the archived chats are the chat page's, so it's told which was chosen.
   */
  showChatMenu(at: { x: number; y: number }) {
    if (!this.hasProject) return
    const choose = (choice: ChatMenuChoice) => this.sendChat(Events.chatMenuChoice, choice)
    const template: MenuItemConstructorOptions[] = [
      { label: 'Archived Chats', click: () => choose('archive') },
      { type: 'separator' },
      {
        label: this.panel.popoutWindow ? 'Back to Window' : 'Pop Out Chat',
        accelerator: SHORTCUTS.popOutChat.accelerator,
        registerAccelerator: false,
        click: () => this.togglePopOut(),
      },
    ]
    const window = this.panel.popoutWindow ?? this.host.win
    popupMenu(template, {
      window,
      ...this.inWindow(this.chatView.webContents, at),
    })
  }

  /**
   * `at` in `sender`'s page, in its window's coordinates: the chat is a view inside the window,
   * or fills its own when popped out.
   */
  private inWindow(sender: WebContents | null, at: { x: number; y: number }) {
    const inChat = sender === this.chatView.webContents && !this.panel.popoutWindow
    const view = inChat ? this.chatView.getBounds() : { x: 0, y: 0 }
    return { x: Math.round(view.x + at.x), y: Math.round(view.y + at.y) }
  }

  /**
   * A frame's context menu on the board; acts on every selected frame when it's one of them.
   * `at` is where the keyboard opened it, in the window; without it, at the pointer.
   */
  showFrameMenu(id: string, promote: (id: string) => void, at?: Point) {
    const board = this.resources.board
    const frame = board?.frame(id)
    if (!board || !frame) return
    if (!board.selected.includes(id)) board.select([id])
    const ids = board.selected.includes(id) ? [...board.selected] : [id]
    const many = ids.length > 1
    const insection = ids.filter((f) => board.sections.some((s) => s.frames.includes(f)))
    const one = (label: string, click: () => unknown): MenuItemConstructorOptions => ({
      label,
      enabled: !many,
      click: () => void click(),
    })
    const template: MenuItemConstructorOptions[] = [
      one('Open', () => this.openFrame(id)),
      one('Rename', () => this.send(Events.board, { type: 'renameFrame', id })),
      {
        label: many ? `Duplicate ${ids.length} Frames` : 'Duplicate',
        accelerator: 'CmdOrCtrl+D',
        registerAccelerator: false,
        click: () => void board.duplicate(ids),
      },
      {
        label: many ? `Delete ${ids.length} Frames` : 'Delete',
        accelerator: 'Backspace',
        registerAccelerator: false,
        click: () => void board.remove(ids),
      },
      { type: 'separator' },
      {
        label: 'Add Section',
        accelerator: 'Alt+CmdOrCtrl+G',
        registerAccelerator: false,
        click: () => void this.boardAddSection(ids),
      },
      ...(insection.length
        ? [
            {
              label: 'Remove from Section',
              click: () => {
                for (const section of board.sections)
                  if (section.frames.some((f) => ids.includes(f)))
                    void board.updateSection(section.id, {
                      frames: section.frames.filter((f) => !ids.includes(f)),
                    })
              },
            },
          ]
        : []),
      { type: 'separator' },
      one('Copy HTML', async () =>
        clipboard.writeText(await readFile(board.framePath(id), 'utf8')),
      ),
      one('Copy as PNG', () => this.copyFrameImage(id)),
      {
        label: 'Export',
        submenu: this.exportSubmenu(ids, many ? `Export ${ids.length} Frames` : undefined),
      },
      one('Save as HTML…', () => this.exportFrame(id, 'html')),
      { type: 'separator' },
      one('Turn into Project…', () => promote(id)),
      one(REVEAL_IN_FILES, () => shell.showItemInFolder(board.framePath(id))),
    ]
    popupMenu(template, {
      window: this.host.win,
      ...(at && this.inWindow(null, at)),
    })
  }

  /** A new section around frames, then naming it in place on the board. */
  async boardAddSection(ids: string[]) {
    const board = this.resources.board
    const section = await board?.addSection(ids)
    if (section && this.resources.board === board)
      this.send(Events.board, { type: 'renameSection', id: section.id })
  }

  /** A section's context menu on the board: its name, its frames, exporting, deleting. */
  showSectionMenu(id: string, at?: Point) {
    const board = this.resources.board
    const section = board?.section(id)
    if (!board || !section) return
    const count = section.frames.length
    const template: MenuItemConstructorOptions[] = [
      { label: 'Rename', click: () => this.send(Events.board, { type: 'renameSection', id }) },
      { label: 'Select Frames', click: () => board.select(section.frames) },
      {
        label: 'Export',
        submenu: this.exportSubmenu(
          section.frames,
          count > 1 ? `Export ${count} Frames` : undefined,
        ),
      },
      { type: 'separator' },
      { label: 'Delete Section', click: () => void board.removeSection(id) },
      {
        label: `Delete Section and ${count > 1 ? `${count} Frames` : 'Frame'}`,
        click: () => void board.remove(section.frames),
      },
    ]
    popupMenu(template, {
      window: this.host.win,
      ...(at && this.inWindow(null, at)),
    })
  }

  private exportSubmenu(ids: string[], title?: string): MenuItemConstructorOptions[] {
    const formats: [string, FrameExport][] = [
      ['PNG 1×', { kind: 'png', scale: 1 }],
      ['PNG 2×', { kind: 'png', scale: 2 }],
      ['PNG 3×', { kind: 'png', scale: 3 }],
      ['PDF', { kind: 'pdf' }],
    ]
    return [
      ...(title ? [{ label: title, enabled: false }, { type: 'separator' as const }] : []),
      ...formats.map(([label, format]) => ({
        label,
        ...(label === 'PNG 2×'
          ? { accelerator: 'Shift+CmdOrCtrl+E', registerAccelerator: false }
          : {}),
        click: () => void this.exportFrames(ids, format),
      })),
    ]
  }

  /** Saves a frame's page where the user picks. */
  private async exportFrame(id: string, format: 'html' | FrameExport) {
    const ext = format === 'html' ? 'html' : format.kind
    const suffix = format === 'html' ? '' : exportSuffix(format)
    const board = this.resources.board
    const frame = board?.frame(id)
    if (!board || !frame) return
    const { canceled, filePath } = await dialog.showSaveDialog(this.host.win, {
      defaultPath: `${frameId(frame.name, new Set())}${suffix}.${ext}`,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    })
    if (canceled || !filePath) return
    try {
      if (format === 'html') await writeFile(filePath, await readFile(board.framePath(id)))
      else await writeFile(filePath, await exportBytes(board, id, format))
    } catch (error) {
      frameError(error)
    }
  }

  /**
   * Frames as PNGs (2× by default, sharp on a Retina display) or PDFs: one where the user picks,
   * or several into the folder they pick, each named for its frame.
   */
  async exportFrames(ids: string[], format: FrameExport = DEFAULT_EXPORT) {
    const board = this.resources.board
    const found = ids.filter((id) => board?.has(id))
    if (!board || !found.length) return
    if (found.length === 1) return this.exportFrame(found[0], format)
    const { canceled, filePaths } = await dialog.showOpenDialog(this.host.win, {
      title: `Export ${found.length} Frames`,
      buttonLabel: 'Export',
      properties: ['openDirectory', 'createDirectory'],
    })
    const dir = filePaths[0]
    if (canceled || !dir) return
    const files = exportPaths(
      found,
      board.frames,
      board.sections,
      format.kind,
      exportSuffix(format),
    )
    // Each frame renders in turn, a second or so apiece: the Dock icon shows how far it is.
    const win = this.host.win
    try {
      for (const [i, { id, path }] of files.entries()) {
        if (!win.isDestroyed()) win.setProgressBar(i / files.length)
        const file = join(dir, ...path.split('/'))
        await mkdir(dirname(file), { recursive: true })
        await writeFile(file, await exportBytes(board, id, format))
      }
      shell.showItemInFolder(join(dir, files[0].path.split('/')[0]))
    } catch (error) {
      frameError(error)
    } finally {
      if (!win.isDestroyed()) win.setProgressBar(-1)
    }
  }

  /** A frame's PNG on the clipboard, at twice its size. */
  private async copyFrameImage(id: string) {
    const board = this.resources.board
    if (!board?.has(id)) return
    try {
      const png = new Uint8Array((await board.screenshot(id, FRAME_EXPORT_SCALE)).toPNG())
      await clipboard.write([
        new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) }),
      ])
    } catch (error) {
      frameError(error)
    }
  }

  /**
   * The toolbar's Frame menu: a new frame at one of the preset sizes or the user's own, beside
   * what's selected, or at a size they add (Custom Size…'s sheet).
   */
  showAddFrameMenu(at: { x: number; y: number }) {
    if (!this.resources.board) return
    const presets = getPrefs().viewportPresets
    const template: MenuItemConstructorOptions[] = FRAME_PRESETS.map((preset) => ({
      label: `${preset.name}  ${preset.width} × ${preset.height}`,
      click: () => void this.boardAddFrame(preset.id, null),
    }))
    if (presets.length) template.push({ type: 'separator' })
    for (const preset of presets) {
      const { name, size } = viewportSpec(preset.viewport, presets)
      template.push({
        label: preset.name && size ? `${name}  ${size.width} × ${size.height}` : name,
        click: () => void this.boardAddPresetFrame(preset),
      })
    }
    template.push(
      { type: 'separator' },
      { label: 'Custom Size…', click: () => this.host.setViewportSheetOpen(true) },
    )
    popupMenu(template, {
      window: this.host.win,
      x: Math.round(at.x),
      y: Math.round(at.y),
    })
  }

  /** The canvas's menu, under its name in the toolbar. */
  showBoardMenu(newBoard: () => void, at?: Point) {
    const board = this.resources.board
    if (!board) return
    const template: MenuItemConstructorOptions[] = [
      { label: 'Rename Canvas', click: () => this.send(Events.board, { type: 'renameBoard' }) },
      { label: 'New Canvas…', click: newBoard },
      { type: 'separator' },
      {
        label: 'Export All Frames as PNG…',
        enabled: board.frames.length > 0,
        click: () => void this.exportFrames(board.frames.map((frame) => frame.id)),
      },
      { type: 'separator' },
      {
        label: REVEAL_IN_FILES,
        click: () => shell.showItemInFolder(join(board.root, 'canvas.json')),
      },
      // In a git repo: its changes, the user's own included, committed from the chat's line.
      ...(this.canvasInRepo
        ? [
            {
              label: 'Commit to Git…',
              click: () => void this.offerCanvasCommit(commitMessage(board.name, null), true),
            },
          ]
        : []),
    ]
    popupMenu(template, {
      window: this.host.win,
      ...(at && { x: Math.round(at.x), y: Math.round(at.y) }),
    })
  }

  showProjectMenu(
    openPicker: () => void,
    openNew: () => void,
    openCanvas: () => void,
    openClone: () => void,
    openRecent: (root: string) => void,
    at?: Point,
  ) {
    const recent = (this.state.recent ?? []).filter((p) => p.root !== this.state.project?.root)
    const template: MenuItemConstructorOptions[] = [
      { label: 'Open Project…', click: openPicker },
      { label: 'New Project…', click: openNew },
      // Asks where it goes, as in the File menu.
      { label: 'New Canvas…', click: openCanvas },
      { label: 'Clone…', click: openClone },
      ...(recent.length
        ? [
            { type: 'separator' } as const,
            ...recent.map(
              (p): MenuItemConstructorOptions => ({
                label: p.name,
                sublabel: p.root,
                click: () => openRecent(p.root),
              }),
            ),
          ]
        : []),
      { type: 'separator' },
      ...(this.apps.length > 1
        ? [
            {
              label: 'Switch Project…',
              enabled: !this.state.setup?.apps && this.state.setup?.dependencies !== 'installing',
              click: () => this.showAppChooser(),
            },
          ]
        : []),
      {
        label: REVEAL_IN_FILES,
        enabled: this.hasProject && !this.state.remote,
        click: () =>
          this.state.project &&
          !this.state.remote &&
          shell.showItemInFolder(this.state.project.root),
      },
    ]
    popupMenu(template, {
      window: this.host.win,
      ...(at && { x: Math.round(at.x), y: Math.round(at.y) }),
    })
  }

  // Plumbing

  patch(patch: Partial<TabState>) {
    this.state = { ...this.state, ...patch }
    // However the chat comes to show (⌘B, ⌘L, a pick, Fix with agent), its chat starts.
    if (patch.chatVisible) this.startHeldChat()
    this.syncDrawerOutput()
    this.host.tabChanged(this, true)
  }

  /** The preview shows the local app, so the chat can offer to pick from it. */
  private get canSelect() {
    if (this.showsPhone) return this.phoneShown
    const { selectable, website } = this.state.preview
    return this.pageShown && selectable && website === null
  }

  /** `also` changes the rest of the tab's state in the same change, drawn in the same frame. */
  private patchPreview(patch: Partial<PreviewState>, also: Partial<TabState> = {}) {
    const { visible, selecting } = this.state.preview
    // A page on screen again is live: the picture of the stopped one goes.
    if (patch.visible || patch.url === null) patch = { ...patch, still: null }
    // Voice mode is Design mode with the microphone, on the web page: it ends with either.
    // Words already said go first, with what's picked, while Design mode stays on; once it's
    // off the chat takes no comment, and they're dropped.
    const prevVoice = this.state.preview.voice
    const next = { ...this.state.preview, ...patch }
    if (prevVoice && next.voice && (!next.selecting || next.target !== 'web')) {
      this.voice.end({ sendFinished: next.selecting })
      this.voicePick = null
      patch = { ...patch, voice: false }
    }
    this.patch({ ...also, preview: { ...this.state.preview, ...patch } })
    const preview = this.state.preview
    if (preview.voice !== prevVoice) {
      this.picker.setComments(
        preview.voice && this.state.remote === null && this.resources.chat !== null,
      )
    }
    this.resources.chat?.setCanSelect(this.canSelect)
    // The address the user typed came up, or went.
    if (preview.visible !== visible) this.sendPhoneUrl()
    // Picking draws the floating chat as a bubble (see `bubbled`).
    if (preview.visible !== visible || preview.selecting !== selecting) this.layout()
    if (this.endLostSelecting() || preview.selecting === selecting) return
    if (!preview.selecting && this.picker.picking) {
      this.picker.stop()
      this.syncHighlight()
    }
    this.resources.chat?.setSelecting(preview.selecting)
    if (preview.selecting) this.phonePicking = new AbortController()
    else {
      this.phonePicking.abort()
      this.activeNoteDraft = null
      // Where they were outlined, the app may show something else by the next time.
      this.phonePicked.clear()
      this.syncPhonePicks()
      this.panel.attentionShown()
    }
  }

  /** Picking on the phone ends once its screen isn't there to pick from. */
  private endLostSelecting() {
    if (!this.state.preview.selecting || this.picker.picking || this.phoneShown) return false
    this.patchPreview({ selecting: false })
    return true
  }

  private send(channel: string, payload: unknown) {
    this.host.sendChrome(this, channel, payload)
  }

  sendChrome(channel: string, payload: unknown) {
    this.send(channel, payload)
  }

  sendChat(channel: string, payload: unknown) {
    if (!this.chatView.webContents.isDestroyed()) this.chatView.webContents.send(channel, payload)
  }

  private onAgentHealth = (agents: TabState['agents']) => this.patch({ agents })

  private onDeveloperTools = (status: DeveloperToolsStatus) =>
    this.patch({ developerTools: shownTools(status) })

  private onUpdateReady = (update: UpdateOffer | null) => this.patch({ update })

  /**
   * Stops the tab's dev server, terminals and agent and closes its pages; it's out of its
   * window.
   */
  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.declineOpenRequest()
    this.agentViewport.dispose()
    this.presence.dispose()
    this.stopListeningToChrome()
    this.clearFrameCheck()
    this.panel.dispose()
    agentHealth.off('change', this.onAgentHealth)
    nodeRuntime.off('change', this.onNodeRuntime)
    developerTools.off('change', this.onDeveloperTools)
    updateOffer.off('change', this.onUpdateReady)
    this.stopVoiceAvailability()
    this.morph.dispose()
    if (this.rehighlightTimer) clearTimeout(this.rehighlightTimer)
    this.clearGuideEnd()
    this.problems.dispose()
    this.disposeProjectResources()
    this.emulation.dispose()
    this.picker.dispose()
    this.guides.dispose()
    this.inspector.dispose()
    if (!this.preview.webContents.isDestroyed()) this.preview.webContents.close()
    if (!this.chatView.webContents.isDestroyed()) this.chatView.webContents.close()
  }
}
