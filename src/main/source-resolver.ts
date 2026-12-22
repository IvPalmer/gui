import { realpathSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BackgroundWorker } from './background-worker'
import { type MappedPosition, type MapRequest, NEXT_SOURCE_MAP } from './source-map-protocol'

export interface StackFrame {
  url: string
  line: number
  column: number
  functionName?: string
}

export interface SourceLocation {
  file: string // POSIX path relative to projectRoot
  line: number // 1-based
  column?: number // 1-based if known
  approximate: boolean // true when no real source map was applied
}

export interface ResolveOptions {
  /** Exact `scheme://host[:port]` origin approved for remote source-map fetching. */
  allowedOrigin?: string
  /**
   * Remote dev server: files live on the remote machine, not Gui's local disk, so skip local
   * `realpathSync` / `stat` checks after normalizing/mapping paths.
   */
  remote?: boolean
  /** Optional mapper override for unit testing without spawning a worker. */
  map?: (
    scriptUrl: string,
    line: number,
    column: number,
    allowedOrigin?: string,
  ) => Promise<MappedPosition | null>
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '0.0.0.0'])

function exactOrigin(origin: string | undefined): string | null {
  if (!origin) return null
  try {
    const parsed = new URL(origin)
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      parsed.username ||
      parsed.password ||
      parsed.origin === 'null'
    ) {
      return null
    }
    return parsed.origin === origin ? parsed.origin : null
  } catch {
    return null
  }
}

const FRAME_WITH_FN = /^\s*at\s+(?<fn>.+?)\s+\((?<url>.+):(?<line>\d+):(?<col>\d+)\)\s*$/
const FRAME_BARE = /^\s*at\s+(?:async\s+)?(?<url>\S.*):(?<line>\d+):(?<col>\d+)\s*$/
const SCHEME = /^[a-z][a-z0-9+.-]*:/i
const WINDOWS_ABS = /^[a-z]:\//i

const FRAMEWORK_URL = new RegExp(
  [
    '^node:',
    '/node_modules/',
    'node_modules_', // Turbopack chunk names
    '/\\.vite/deps/',
    '/@vite/',
    '/@react-refresh',
    '/@id/',
    'react-dom',
    'react[-_]jsx[-_](?:dev[-_])?runtime',
    'react-server-dom',
    '/next/dist/',
    '\\[turbopack\\]',
    '/_next/static/chunks/(?:turbopack-|webpack[.-]|main-app[.-]|main[.-]|framework[.-]|polyfills[.-]|react-refresh[.-])',
  ].join('|'),
)
const FRAMEWORK_FN = /(?:^|\.)(?:jsxDEV|jsxs?|createElement|jsxWithValidation\w*)$/

const mapWorker = new BackgroundWorker<MapRequest, MappedPosition | null>(
  new URL(
    import.meta.url.endsWith('.ts') ? './source-map-worker.ts' : './source-map-worker.js',
    import.meta.url,
  ),
)

export function parseStack(stack: string): StackFrame[] {
  const frames: StackFrame[] = []
  for (const raw of stack.split('\n')) {
    const withFn = FRAME_WITH_FN.exec(raw)
    const groups = (withFn ?? FRAME_BARE.exec(raw))?.groups
    const url = groups?.url
    const line = Number(groups?.line)
    const column = Number(groups?.col)
    if (!url || !Number.isFinite(line) || !Number.isFinite(column)) continue
    // eval frames report positions inside the eval'd code, not the script
    if (url.includes('eval at ') || url.includes('<anonymous>')) continue
    const frame: StackFrame = { url, line, column }
    const fn = withFn?.groups?.fn?.replace(/^async\s+/, '')
    if (fn) frame.functionName = fn
    frames.push(frame)
  }
  return frames
}

export function isFrameworkFrame(frame: StackFrame): boolean {
  if (FRAMEWORK_URL.test(safeDecode(frame.url))) return true
  return frame.functionName !== undefined && FRAMEWORK_FN.test(frame.functionName)
}

export function normalizeSourcePath(
  source: string,
  projectRoot: string | null,
  remote = false,
): string | null {
  const roots = remote
    ? remoteProjectRoots(projectRoot)
    : projectRoot
      ? projectRoots(projectRoot)
      : []
  let s = source.trim().replace(/\\/g, '/')
  // Turbopack module idents can carry a " [app-client] (ecmascript)" suffix
  s = s.replace(/\s+\[[^\]]+\](?:\s+\([^)]*\))*\s*$/, '')
  const lower = s.toLowerCase()

  if (lower.startsWith('turbopack://')) {
    const rest = safeDecode(stripQuery(s.slice('turbopack://'.length))).replace(/^\/+/, '')
    return rest.startsWith('[project]/') ? cleanRelative(rest.slice('[project]/'.length)) : null
  }
  if (lower.startsWith('webpack-internal://')) {
    return fromWebpackPath(s.slice('webpack-internal://'.length).replace(/^\/+/, ''), roots, remote)
  }
  if (lower.startsWith('webpack://')) {
    let rest = s.slice('webpack://'.length)
    if (rest.startsWith('/')) {
      rest = rest.slice(1)
      if (!/^[.(]/.test(rest)) rest = `/${rest}` // webpack:///abs/path
    } else if (!rest.startsWith('.')) {
      rest = rest.replace(/^[^/]*\/?/, '') // drop namespace, e.g. _N_E
    }
    return fromWebpackPath(rest, roots, remote)
  }
  if (lower.startsWith('file://')) {
    try {
      const fsPath = remote
        ? safeDecode(new URL(stripQuery(s)).pathname)
        : fileURLToPath(stripQuery(s))
      return fromAbsolute(fsPath, roots, remote)
    } catch {
      return null
    }
  }
  if (/^https?:\/\//.test(lower)) {
    try {
      return fromRootedPath(safeDecode(new URL(s).pathname), roots, remote)
    } catch {
      return null
    }
  }
  if (SCHEME.test(s) && !WINDOWS_ABS.test(s)) return null

  s = stripQuery(s)
  if (s.startsWith('/') || WINDOWS_ABS.test(s)) return fromRootedPath(s, roots, remote)
  return cleanRelative(s)
}

/**
 * A filesystem path a page reported (absolute, or relative to the root) as a path
 * relative to `projectRoot`; null when it's outside the root or in node_modules.
 */
export function projectRelativePath(
  path: string,
  projectRoot: string | null,
  remote = false,
): string | null {
  const s = path.trim().replace(/\\/g, '/')
  const roots = remote
    ? remoteProjectRoots(projectRoot)
    : projectRoot
      ? projectRoots(projectRoot)
      : []
  if (s.startsWith('/') || WINDOWS_ABS.test(s)) return fromAbsolute(s, roots, remote)
  return SCHEME.test(s) ? null : cleanRelative(s)
}

/**
 * `origin` restricts which server we fetch scripts and maps from. Stacks come from
 * the previewed page, so without it a page could make us probe any loopback port.
 * `options.allowedOrigin` permits fetching from one exact remote dev-server origin.
 */
export async function resolveFrame(
  frame: StackFrame,
  projectRoot: string | null,
  origin?: string,
  options: ResolveOptions = {},
): Promise<SourceLocation | null> {
  try {
    const { url, line, column } = frame
    if (!Number.isInteger(line) || line < 1) return null
    const remote = options.remote === true
    const allowedOrigin = exactOrigin(options.allowedOrigin) ?? undefined

    // What a Next server component wrote is in a script on the server: its dev server has the map.
    const next = remote ? allowedOrigin : exactOrigin(origin)
    if (next && /^(?:webpack-internal:|file:.*\/\.next\/)/i.test(url)) {
      const mapper = options.map ?? mapPosition
      const script = `${next}${NEXT_SOURCE_MAP}?filename=${encodeURIComponent(url)}`
      const mapped = await mapper(script, line, column, allowedOrigin)
      const rel = mapped && normalizeSourcePath(mapped.source, projectRoot, remote)
      const loc =
        mapped && (await locate(rel, mapped.line, mapped.column, false, projectRoot, remote))
      if (loc) return loc
    }

    if (/^webpack-internal:/i.test(url)) {
      return await locate(
        normalizeSourcePath(url, projectRoot, remote),
        line,
        undefined,
        true,
        projectRoot,
        remote,
      )
    }

    if (/^https?:/i.test(url)) {
      const parsed = new URL(url)
      const isAllowed = remote
        ? allowedOrigin !== undefined && parsed.origin === allowedOrigin
        : LOCAL_HOSTS.has(parsed.hostname) ||
          (allowedOrigin !== undefined && parsed.origin === allowedOrigin)
      if (!isAllowed) return null
      const mapper = options.map ?? mapPosition
      const mapped =
        !origin || parsed.origin === origin
          ? await mapper(parsed.href, line, column, allowedOrigin)
          : null
      if (mapped) {
        const rel = normalizeSourcePath(mapped.source, projectRoot, remote)
        const loc = await locate(rel, mapped.line, mapped.column, false, projectRoot, remote)
        if (loc) return loc
      }
      // e.g. Vite serving /src/App.tsx without a usable map
      return await locate(
        normalizeSourcePath(url, projectRoot, remote),
        line,
        undefined,
        true,
        projectRoot,
        remote,
      )
    }

    if (/^file:/i.test(url) || isAbsolute(url) || (remote && url.startsWith('/'))) {
      return await locate(
        normalizeSourcePath(url, projectRoot, remote),
        line,
        undefined,
        true,
        projectRoot,
        remote,
      )
    }
    return null
  } catch {
    return null
  }
}

export async function resolveStack(
  stack: string,
  projectRoot: string | null,
  origin?: string,
  options: ResolveOptions = {},
): Promise<SourceLocation | null> {
  for (const frame of parseStack(stack)) {
    if (isFrameworkFrame(frame)) continue
    const loc = await resolveFrame(frame, projectRoot, origin, options)
    if (loc) return loc
  }
  return null
}

/**
 * Where the JSX that Vite's `file` (absolute) places at `line` and `column` was written, in
 * that same file; null when its map can't say. See `mapJsxPlace`.
 */
export async function resolveJsxPlace(
  file: string,
  line: number,
  column: number,
  origin: string,
): Promise<{ line: number; column?: number } | null> {
  const server = exactOrigin(origin)
  if (!server) return null
  const path = file.replace(/\\/g, '/').replace(/^\/?/, '/')
  const scriptUrl = `${server}/@fs${path.split('/').map(encodeURIComponent).join('/')}`
  const mapped = await mapWorker.run({ scriptUrl, line, column, jsx: true }).catch(() => null)
  const name = (at: string) => safeDecode(stripQuery(at)).split('/').at(-1)
  return mapped && name(mapped.source) === name(path)
    ? { line: mapped.line, column: mapped.column }
    : null
}

// --- path helpers ---

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function stripQuery(value: string): string {
  return value.replace(/[?#].*$/, '')
}

const PROJECT_ROOTS_CACHE_MAX = 32
const projectRootsCache = new Map<string, string[]>()

function projectRoots(projectRoot: string): string[] {
  const abs = resolve(projectRoot)
  const cached = projectRootsCache.get(abs)
  if (cached) {
    projectRootsCache.delete(abs)
    projectRootsCache.set(abs, cached)
    return cached
  }
  let roots: string[]
  try {
    const real = realpathSync(abs)
    roots = real === abs ? [abs] : [abs, real]
  } catch {
    return [abs]
  }
  projectRootsCache.set(abs, roots)
  if (projectRootsCache.size > PROJECT_ROOTS_CACHE_MAX) {
    const oldest = projectRootsCache.keys().next().value
    if (oldest !== undefined) projectRootsCache.delete(oldest)
  }
  return roots
}

function remoteProjectRoots(projectRoot: string | null): string[] {
  const trimmed = projectRoot?.trim()
  if (!trimmed) return []
  const normalized = posix.normalize(trimmed.replace(/\\/g, '/')).replace(/\/+$/, '')
  return normalized ? [normalized] : []
}

function cleanRelative(value: string): string | null {
  const rel = posix.normalize(value.replace(/\\/g, '/')).replace(/^(?:\.\/)+/, '')
  if (!rel || rel === '.' || rel === '..' || rel.startsWith('../') || rel.startsWith('/'))
    return null
  if (WINDOWS_ABS.test(rel) || rel.split('/').includes('node_modules')) return null
  return rel
}

function cleanRemoteAbsolute(value: string): string | null {
  const normalized = posix.normalize(value.replace(/\\/g, '/'))
  if (!normalized || normalized === '/' || normalized.split('/').includes('node_modules'))
    return null
  if (normalized.split('/').includes('..')) return null
  return normalized
}

function relativeToRoots(abs: string, roots: string[], remote = false): string | null {
  if (remote) {
    const absPosix = posix.normalize(abs.replace(/\\/g, '/'))
    for (const root of roots) {
      const rel = posix.relative(root, absPosix)
      if (!rel || rel === '..' || rel.startsWith('../') || posix.isAbsolute(rel)) continue
      return rel
    }
    return null
  }
  for (const root of roots) {
    const rel = relative(root, abs)
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) continue
    return rel.split(sep).join('/')
  }
  return null
}

function fromAbsolute(abs: string, roots: string[], remote = false): string | null {
  const rel = relativeToRoots(abs, roots, remote)
  if (rel !== null) return cleanRelative(rel)
  if (remote && roots.length === 0) return cleanRemoteAbsolute(abs)
  return null
}

// A leading-slash path is either an absolute fs path or a dev-server URL path (Vite's /src/x.tsx)
function fromRootedPath(path: string, roots: string[], remote = false): string | null {
  if (path.startsWith('/@fs/')) return fromAbsolute(path.slice('/@fs'.length), roots, remote)
  if (path.startsWith('/@')) return null
  const rel = relativeToRoots(path, roots, remote)
  if (rel !== null) return cleanRelative(rel)
  if (WINDOWS_ABS.test(path)) return null
  const first = path.split('/')[1]
  if (
    roots.some((root) =>
      remote
        ? root.split('/').filter(Boolean)[0] === first
        : root.split(sep).filter(Boolean)[0] === first,
    )
  ) {
    return null
  }
  return cleanRelative(path.slice(1))
}

function fromWebpackPath(value: string, roots: string[], remote = false): string | null {
  const rest = stripQuery(value).replace(/^(?:\([^)]*\)\/)+/, '') // layer prefix, e.g. (app-pages-browser)/
  return rest.startsWith('/') ? fromAbsolute(rest, roots, remote) : cleanRelative(rest)
}

// Turbopack's [project] can be a monorepo root above projectRoot; also try stripping a leading
// run of segments that matches projectRoot's tail (apps/web/components/x.tsx → components/x.tsx)
function candidatePaths(rel: string, projectRoot: string): string[] {
  const out = [rel]
  const relSegs = rel.split('/')
  const rootSegs = resolve(projectRoot).split(sep).filter(Boolean)
  for (let k = Math.min(rootSegs.length, relSegs.length - 1); k >= 1; k--) {
    const tail = rootSegs.slice(-k)
    if (tail.every((seg, i) => seg === relSegs[i])) out.push(relSegs.slice(k).join('/'))
  }
  return out
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

async function locate(
  rel: string | null,
  line: number,
  column: number | undefined,
  approximate: boolean,
  projectRoot: string | null,
  remote = false,
): Promise<SourceLocation | null> {
  if (!rel) return null
  if (remote) {
    // A remote path is the other machine's say-so: one clean line, no controls or bidi marks.
    const file = rel
      .replace(/\p{Cf}+/gu, '')
      .replace(/[\s\p{Cc}\u2028\u2029]+/gu, ' ')
      .trim()
    if (!file) return null
    return column === undefined ? { file, line, approximate } : { file, line, column, approximate }
  }
  if (!projectRoot) return null
  for (const file of candidatePaths(rel, projectRoot)) {
    if (!(await isFile(join(projectRoot, file)))) continue
    return column === undefined ? { file, line, approximate } : { file, line, column, approximate }
  }
  const file = await inServedFolder(rel, projectRoot)
  if (!file) return null
  return column === undefined ? { file, line, approximate } : { file, line, column, approximate }
}

/** A dev server may serve a folder of the project (`vite web`): `src/App.tsx` is web/src/App.tsx. */
async function inServedFolder(rel: string, projectRoot: string): Promise<string | null> {
  const entries = await readdir(projectRoot, { withFileTypes: true }).catch(() => [])
  const found: string[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || /^(?:\.|node_modules$|dist$|build$|out$)/.test(entry.name)) continue
    if (await isFile(join(projectRoot, entry.name, rel))) found.push(`${entry.name}/${rel}`)
  }
  // Two that fit: no telling which.
  return found.length === 1 ? (found[0] ?? null) : null
}

/** Main only exchanges small positions; parsing and map caches live in the worker. */
function mapPosition(scriptUrl: string, line: number, column: number, allowedOrigin?: string) {
  return mapWorker
    .run({ scriptUrl, line, column, ...(allowedOrigin ? { allowedOrigin } : {}) })
    .catch(() => null)
}
