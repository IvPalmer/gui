import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ViewPoint } from '../shared/coords'
import type { Rect, SourceLocation } from '../shared/types'
import { type DeviceDriver, DeviceError } from './device/driver'
import type { FoundView, ViewAt } from './device/expo-views'
import type { Opening } from './device/session'

/**
 * A native iOS app: an Xcode project with no web app beside it. bin/gui-native-dev.mjs is its
 * dev server: it builds the app for the iOS Simulator, again whenever a source file changes,
 * and says what it built at /gui-native.json. The phone installs and relaunches every new
 * build, and a pick finds the view under it in the screen's accessibility tree, then where
 * the project writes its text or identifier.
 */

/** The Xcode project or workspace at the root (POSIX path relative to it), if there's one. */
export async function findXcodeProject(root: string): Promise<string | null> {
  const names = await readdir(root).catch(() => [] as string[])
  const workspace = names.find((name) => name.endsWith('.xcworkspace'))
  return workspace ?? names.find((name) => name.endsWith('.xcodeproj')) ?? null
}

/**
 * Whether the project's Mac app draws without a window when asked (GUI_DESIGN_PORT), so the dev
 * server can show it as a page (bin/gui-native-mac.mjs).
 */
export async function showsOnDesktop(root: string): Promise<boolean> {
  return (await sourceFiles(root)).some(({ text }) => text.includes('GUI_DESIGN_PORT'))
}

/** Tells an app it's here to be designed: one with example data shows that (a user default). */
const DESIGN = ['-GuiDesign', 'YES']

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`

/** Where Gui keeps the dev server's script: in the app once packaged, in the repo otherwise. */
function devScript(): string {
  const packaged = process.resourcesPath && join(process.resourcesPath, 'bin', 'gui-native-dev.mjs')
  if (packaged && existsSync(packaged)) return packaged
  return fileURLToPath(new URL('../../bin/gui-native-dev.mjs', import.meta.url))
}

/** The command that builds and serves `project` (relative to the root), on Gui's own Node. */
export function nativeDevCommand(project: string): string {
  return `ELECTRON_RUN_AS_NODE=1 ${quote(process.execPath)} ${quote(devScript())} --project ${quote(project)}`
}

interface Built {
  app: string | null
  id: string | null
  build: number
  building: boolean
  error: string | null
}

const POLL_MS = 1000
const FIRST_BUILD_MS = 15 * 60_000

async function built(url: string, signal: AbortSignal): Promise<Built | null> {
  try {
    const response = await fetch(new URL('/gui-native.json', url), { signal })
    return response.ok ? ((await response.json()) as Built) : null
  } catch {
    return null
  }
}

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    const stop = () => {
      clearTimeout(timer)
      resolve()
    }
    signal.addEventListener('abort', stop, { once: true })
  })

/**
 * Opens the app the dev server at `url` builds, once it has; and each build after, for as long
 * as the phone runs. Resolves once the first is open.
 */
export async function openNativeApp(url: string, phone: Opening): Promise<DeviceDriver | null> {
  const { signal } = phone
  phone.busy('Building your app…')
  const until = Date.now() + FIRST_BUILD_MS
  let now: Built | null = null
  while (!signal.aborted && Date.now() < until) {
    now = await built(url, signal)
    if (now?.build) break
    if (now?.error && !now.building) throw new DeviceError('open_failed', firstLine(now.error))
    await wait(POLL_MS, signal)
  }
  if (signal.aborted) return null
  if (!now?.build || !now.app || !now.id) {
    throw new DeviceError('open_failed', 'Your app didn’t build in time. The logs say why.')
  }
  const driver = await phone.ready()
  if (!driver) return null
  const launch = ({ app, id, build }: Built) =>
    driver.launch({ id: id ?? '', path: app ?? '', version: `gui-${build}`, refused: '' }, DESIGN)
  await launch(now)
  void (async () => {
    let last = now.build
    while (!signal.aborted) {
      await wait(POLL_MS, signal)
      const next = await built(url, signal)
      if (!next?.app || !next.id || next.build === last) continue
      last = next.build
      await launch(next).catch((error: unknown) => console.error('[gui] relaunch failed', error))
    }
  })()
  return driver
}

const firstLine = (text: string) => text.split('\n')[0]?.slice(0, 300) ?? text

/** One element of serve-sim's accessibility tree. */
interface AxNode {
  AXUniqueId: string | null
  AXLabel: string | null
  AXValue: string | null
  type: string
  frame: Rect
  children?: AxNode[]
}

interface Element {
  id: string | null
  label: string
  value: string
  type: string
  frame: Rect
  depth: number
}

/** Leaves on top: deeper elements drawn later come first. */
function flatten(roots: AxNode[]): Element[] {
  const out: Element[] = []
  const visit = (node: AxNode, depth: number) => {
    out.push({
      id: node.AXUniqueId || null,
      label: node.AXLabel ?? '',
      value: node.AXValue ?? '',
      type: node.type,
      frame: node.frame,
      depth,
    })
    for (const child of node.children ?? []) visit(child, depth + 1)
  }
  for (const root of roots) visit(root, 0)
  return out
}

const inside = (at: ViewPoint, { x, y, width, height }: Rect) =>
  at.x >= x && at.y >= y && at.x <= x + width && at.y <= y + height

/** The element under `at`: the smallest that holds it, of those that say something. */
export function elementAt(roots: AxNode[], at: ViewPoint): Element | null {
  const screen = roots[0]?.frame
  const area = ({ width, height }: Rect) => width * height
  const under = flatten(roots).filter(
    (element) =>
      element.depth > 0 &&
      inside(at, element.frame) &&
      (element.id || element.label || element.value) &&
      !(screen && area(element.frame) >= area(screen) * 0.95),
  )
  under.sort((a, b) => area(a.frame) - area(b.frame) || b.depth - a.depth)
  return under[0] ?? null
}

const SOURCE_EXTENSIONS = new Set(['.swift', '.m', '.mm'])
const SKIPPED = new Set(['.git', 'DerivedData', 'build', '.build', 'node_modules', 'Pods', 'Tests'])
const MAX_FILES = 4000
const MAX_FILE = 2 * 1024 * 1024

interface SourceFile {
  path: string
  text: string
}

async function sourceFiles(root: string): Promise<SourceFile[]> {
  const files: SourceFile[] = []
  const walk = async (dir: string) => {
    if (files.length >= MAX_FILES) return
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.name.startsWith('.') || SKIPPED.has(entry.name) || entry.isSymbolicLink()) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!entry.name.endsWith('.xcodeproj') && !entry.name.endsWith('.xcassets'))
          await walk(path)
      } else if (SOURCE_EXTENSIONS.has(entry.name.slice(entry.name.lastIndexOf('.')))) {
        const info = await stat(path).catch(() => null)
        if (!info || info.size > MAX_FILE) continue
        files.push({ path, text: await readFile(path, 'utf8').catch(() => '') })
      }
    }
  }
  await walk(root)
  return files
}

/** A string literal's text, with each interpolation `\(…)` as one break between pieces. */
function literalPieces(literal: string): string[] {
  const pieces: string[] = []
  let current = ''
  for (let i = 0; i < literal.length; i++) {
    if (literal[i] === '\\' && literal[i + 1] === '(') {
      pieces.push(current)
      current = ''
      let depth = 0
      for (i += 1; i < literal.length; i++) {
        if (literal[i] === '(') depth++
        else if (literal[i] === ')' && --depth === 0) break
      }
    } else if (literal[i] === '\\') {
      current += literal[i + 1] === 'n' ? '\n' : (literal[i + 1] ?? '')
      i++
    } else current += literal[i]
  }
  pieces.push(current)
  return pieces
}

interface Match {
  file: string
  line: number
  column: number
  score: number
  /** The literal is the whole text, not a part of it */
  exact: boolean
  literal: string
}

const LITERAL = /"((?:[^"\\\n]|\\.)*)"/g

/** How well a literal stands for `text`: 1 when it's the same, less for a part of it. */
function fit(pieces: string[], text: string): number {
  if (pieces.length === 1) {
    const [only = ''] = pieces
    if (only === text) return 1
    // The start of a text the code adds to: "Could not refresh: " + problem
    return only.length >= 8 && text.startsWith(only) ? (0.9 * only.length) / text.length : 0
  }
  let from = 0
  let covered = 0
  for (const piece of pieces) {
    if (!piece) continue
    const at = text.indexOf(piece, from)
    if (at < 0) return 0
    from = at + piece.length
    covered += piece.length
  }
  return covered >= 4 ? (0.9 * covered) / text.length : 0
}

/** What a literal's place says of it: a view's own text and identifiers are the best leads. */
function placeBonus(before: string): number {
  if (/accessibilityIdentifier\(\s*$/.test(before)) return 0.5
  if (
    /(Text|Label|Button|Toggle|Section|navigationTitle|accessibilityLabel|Tab)\(\s*$/.test(before)
  )
    return 0.2
  if (/\b(title|label|summary|placeholder|prompt):\s*$/.test(before)) return 0.15
  if (/\breturn\s*$/.test(before)) return 0.1
  return 0
}

/** Code that isn't the app's own screens: tests, fixtures, previews and render harnesses */
/** How far ahead of every other place the best must be to be taken as the one */
const CLEAR_LEAD = 0.1

const ASIDE = /(^|\/)(Tests?|UITests|Fixtures?|Previews?|\w*Harness)(\/|$)/i

const wordsOf = (text: string) => text.split(/\s+/).filter((word) => word.length >= 4)

/** How much of the rest of the screen a file writes: the file that draws it likely does. */
function nearby(text: string, screen: string[]): number {
  let seen = 0
  for (const other of screen) if (text.includes(`"${other}`)) seen++
  return Math.min(seen, 5) * 0.08
}

/**
 * Where the project writes `texts` (an identifier first): the best place, or null. `screen`
 * is the other text on the screen, which tells apart files that write the same word.
 */
export function findInSources(
  files: SourceFile[],
  root: string,
  texts: string[],
  screen: string[] = [],
): Match | null {
  let best: Match | null = null
  /** The best score of any other place */
  let second = 0
  for (const { path, text } of files) {
    // A quick look first: some word of it is in the file (text the code builds starts anywhere).
    if (!texts.some((wanted) => wordsOf(wanted).some((word) => text.includes(word)))) continue
    const context = nearby(text, screen) - (ASIDE.test(relative(root, path)) ? 0.3 : 0)
    for (const found of text.matchAll(LITERAL)) {
      const pieces = literalPieces(found[1] ?? '')
      const index = found.index ?? 0
      const lineStart = text.lastIndexOf('\n', index) + 1
      const before = text.slice(lineStart, index)
      if (/^\s*\/\//.test(before)) continue
      for (const [rank, wanted] of texts.entries()) {
        if (!wanted) continue
        const fits = fit(pieces, wanted)
        const score = fits && fits + placeBonus(before) + context - rank * 0.05
        if (!score) continue
        const line = text.slice(0, index).split('\n').length
        const match = {
          file: relative(root, path).split(sep).join('/'),
          line,
          column: index - lineStart + 1,
          score,
          exact: fits === 1,
          literal: found[1] ?? '',
        }
        if (!best || score > best.score) {
          if (best && (best.file !== match.file || best.line !== line)) second = best.score
          best = match
        } else if (best.file !== match.file || best.line !== line) {
          second = Math.max(second, score)
        }
      }
    }
  }
  // Another place nearly as likely: the pick is a lead to check, not a fact.
  return best && { ...best, exact: best.exact && best.score - second >= CLEAR_LEAD }
}

/** The SwiftUI views (or types) around `line` of `text`, innermost first. */
function enclosingTypes(text: string, line: number): string[] {
  const lines = text.split('\n').slice(0, line)
  const names: string[] = []
  for (let i = lines.length - 1; i >= 0 && names.length < 4; i--) {
    const declared =
      /^\s*(?:(?:private|fileprivate|public|internal)\s+)?(?:struct|class|enum|extension)\s+(\w+)/.exec(
        lines[i] ?? '',
      )
    if (declared?.[1] && !names.includes(declared[1])) names.push(declared[1])
  }
  return names
}

const CACHE_MS = 30_000
/** How many of the texts around a pick tell its file apart */
const NEAREST = 5

/** Finds a native app's views on its phone, and where the project writes them. */
export class NativeViews {
  private files: { at: number; files: SourceFile[] } | null = null

  constructor(
    private readonly root: string,
    private readonly describe: () => Promise<string | null>,
  ) {}

  private async sources() {
    if (!this.files || Date.now() - this.files.at > CACHE_MS) {
      this.files = { at: Date.now(), files: await sourceFiles(this.root) }
    }
    return this.files.files
  }

  async viewAt(at: ViewPoint, signal?: AbortSignal): Promise<ViewAt> {
    const json = await this.describe().catch(() => null)
    if (!json || signal?.aborted) return { kind: 'none', taken: false }
    let roots: AxNode[]
    try {
      roots = JSON.parse(json) as AxNode[]
    } catch {
      return { kind: 'none', taken: false }
    }
    const element = elementAt(roots, at)
    if (!element) return { kind: 'none', taken: false }
    const texts = [element.id ?? '', element.label, element.value].filter(Boolean)
    const files = await this.sources()
    // The text nearest the pick: the view that draws it most likely draws that too.
    const centre = ({ x, y, width, height }: Rect) => ({ x: x + width / 2, y: y + height / 2 })
    const from = centre(element.frame)
    const away = (frame: Rect) => {
      const to = centre(frame)
      return Math.hypot(to.x - from.x, to.y - from.y)
    }
    const screen = [
      ...new Set(
        flatten(roots)
          .filter(({ label, depth }) => depth > 0 && label.length >= 4 && !texts.includes(label))
          .sort((a, b) => away(a.frame) - away(b.frame))
          .map(({ label }) => label),
      ),
    ].slice(0, NEAREST)
    const match = findInSources(files, this.root, texts, screen)
    if (!match || signal?.aborted) return { kind: 'area', box: element.frame }
    const file = files.find(
      ({ path }) => relative(this.root, path).split(sep).join('/') === match.file,
    )
    const source: SourceLocation = {
      file: match.file,
      line: match.line,
      column: match.column,
      approximate: !match.exact,
    }
    const view: FoundView = {
      tag: element.type || 'View',
      source,
      components: file ? enclosingTypes(file.text, match.line) : [],
      text: element.label || element.value,
      box: element.frame,
    }
    return { kind: 'view', view }
  }

  close() {
    this.files = null
  }
}
