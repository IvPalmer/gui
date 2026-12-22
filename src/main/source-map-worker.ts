import { parentPort } from 'node:worker_threads'
import { type RawSourceMap, SourceMapConsumer } from 'source-map-js'
import { readCapped } from './capped-body'
import { type MappedPosition, type MapRequest, NEXT_SOURCE_MAP } from './source-map-protocol'

interface IndexSourceMap {
  version: number | string
  sections: unknown[]
}
type SourceMapInput = RawSourceMap | IndexSourceMap
interface LoadedMap {
  consumer: SourceMapConsumer
  baseUrl: string
  /** Conservative charge for JSON plus decoded consumer structures, not exact heap usage. */
  bytes: number
}
const FETCH_TIMEOUT_MS = 3000
const MAX_FETCH_BYTES = 32 * 1024 * 1024
const MAX_REDIRECTS = 5
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const CACHE_TTL_MS = 5000
const CACHE_MAX = 20
const CACHE_BYTES = 64 * 1024 * 1024
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '0.0.0.0'])
const SCHEME = /^[a-z][a-z0-9+.-]*:/i
const SOURCE_MAPPING_URL = /\/[/*][#@]\s*sourceMappingURL\s*=\s*([^\s'"*]+)/g
const MapConsumer = SourceMapConsumer as unknown as new (map: SourceMapInput) => SourceMapConsumer
const mapCache = new Map<string, { expires: number; value: LoadedMap | null }>()

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

// --- source maps ---

/** Validates an explicit exact `scheme://host[:port]` origin; rejects wildcards or paths. */
function exactAllowedOrigin(origin: string | undefined): string | null {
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

/**
 * Only loopback hosts or an exact approved remote origin (`allowedOrigin`) may be fetched.
 * Strict origin equality: never wildcards, never other ports or hosts.
 */
export function isAllowedSourceMapUrl(url: URL, allowedOrigin?: string): boolean {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  if (url.username || url.password) return false
  if (allowedOrigin !== undefined) {
    const exact = exactAllowedOrigin(allowedOrigin)
    return exact !== null && url.origin === exact
  }
  return LOCAL_HOSTS.has(url.hostname)
}

export async function fetchText(
  url: string,
  allowedOrigin?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  try {
    let current = new URL(url)
    if (!isAllowedSourceMapUrl(current, allowedOrigin)) return null
    const initialOrigin = current.origin
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      // Follow redirects manually and ONLY while staying on the exact same origin.
      const res = await fetchImpl(current, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        redirect: 'manual',
      })
      if (REDIRECT_STATUSES.has(res.status)) {
        const location = res.headers.get('location')
        await res.body?.cancel()
        if (!location || hop === MAX_REDIRECTS) return null
        const next = new URL(location, current)
        if (next.origin !== initialOrigin || !isAllowedSourceMapUrl(next, allowedOrigin)) {
          return null
        }
        current = next
        continue
      }
      if (!res.ok || !res.body) {
        await res.body?.cancel()
        return null
      }
      return await readCapped(res.body, MAX_FETCH_BYTES)
    }
    return null
  } catch {
    return null
  }
}

function resolveUrl(ref: string, base: string): string {
  try {
    return new URL(ref, base).href
  } catch {
    return ref
  }
}

function lastSourceMappingUrl(code: string): string | null {
  let last: string | null = null
  for (const match of code.matchAll(SOURCE_MAPPING_URL)) last = match[1] ?? last
  return last
}

function decodeDataUrl(url: string): string | null {
  const comma = url.indexOf(',')
  if (comma < 0) return null
  const meta = url.slice('data:'.length, comma)
  const payload = url.slice(comma + 1)
  if (/;base64$/i.test(meta)) return Buffer.from(payload, 'base64').toString('utf8')
  return safeDecode(payload)
}

function isSourceMapInput(value: unknown): value is SourceMapInput {
  if (typeof value !== 'object' || value === null) return false
  if ('sections' in value) return Array.isArray(value.sections)
  return (
    'mappings' in value &&
    typeof value.mappings === 'string' &&
    'sources' in value &&
    Array.isArray(value.sources)
  )
}

async function fetchMap(
  scriptUrl: string,
  allowedOrigin?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<LoadedMap | null> {
  const code = await fetchText(scriptUrl, allowedOrigin, fetchImpl)
  return mapOf(code, scriptUrl, allowedOrigin, fetchImpl)
}

/** The map of the script `code`, fetched from `scriptUrl`. */
async function mapOf(
  code: string | null,
  scriptUrl: string,
  allowedOrigin?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<LoadedMap | null> {
  // Next's endpoint answers with the map itself.
  const isMap = new URL(scriptUrl).pathname === NEXT_SOURCE_MAP
  const ref = code === null || isMap ? null : lastSourceMappingUrl(code)
  if (!ref && !isMap) return null

  let text: string | null
  let baseUrl = scriptUrl
  if (!ref) {
    text = code
  } else if (ref.startsWith('data:')) {
    text = decodeDataUrl(ref)
  } else {
    baseUrl = new URL(ref, scriptUrl).href
    // Maps must come from the same server as the script that referenced them.
    if (new URL(baseUrl).origin !== new URL(scriptUrl).origin) return null
    text = await fetchText(baseUrl, allowedOrigin, fetchImpl)
  }
  if (text === null || Buffer.byteLength(text) > MAX_FETCH_BYTES) return null

  const raw: unknown = JSON.parse(text.replace(/^\)\]\}'[^\n]*\n/, '')) // strip XSSI prefix
  if (!isSourceMapInput(raw)) return null
  return { consumer: new MapConsumer(raw), baseUrl, bytes: Buffer.byteLength(text) * 4 }
}

async function loadMap(
  scriptUrl: string,
  allowedOrigin?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<LoadedMap | null> {
  const now = Date.now()
  for (const [key, entry] of mapCache) if (entry.expires <= now) mapCache.delete(key)
  const cacheKey = `${exactAllowedOrigin(allowedOrigin) ?? ''}\0${scriptUrl}`
  if (fetchImpl === fetch) {
    const hit = mapCache.get(cacheKey)
    if (hit) return hit.value
  }
  const value = await fetchMap(scriptUrl, allowedOrigin, fetchImpl).catch(() => null)
  // An oversized map may be used once, but is never retained by the cache.
  if (fetchImpl === fetch && (!value || value.bytes <= CACHE_BYTES)) {
    mapCache.set(cacheKey, { expires: Date.now() + CACHE_TTL_MS, value })
    let bytes = [...mapCache.values()].reduce((sum, entry) => sum + (entry.value?.bytes ?? 0), 0)
    while (mapCache.size > CACHE_MAX || bytes > CACHE_BYTES) {
      const oldest = mapCache.keys().next().value
      if (oldest === undefined) break
      bytes -= mapCache.get(oldest)?.value?.bytes ?? 0
      mapCache.delete(oldest)
    }
  }
  return value
}

export async function mapPosition(
  scriptUrl: string,
  line: number,
  column: number,
  allowedOrigin?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MappedPosition | null> {
  const loaded = await loadMap(scriptUrl, allowedOrigin, fetchImpl)
  // V8 columns are 1-based, source-map columns 0-based
  return loaded && originalOf(loaded, { line, column: Math.max(0, column - 1) })
}

/**
 * Where the JSX that `scriptUrl` places at `line` and `column` was written. Vite's React plugin
 * puts its refresh code on top of a file before the JSX is compiled, so the place React 18 is
 * given counts those lines too. The script's map knows better: it's asked about the code that
 * names the place.
 */
export async function mapJsxPlace(
  scriptUrl: string,
  line: number,
  column: number,
  allowedOrigin?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MappedPosition | null> {
  const code = await fetchText(scriptUrl, allowedOrigin, fetchImpl)
  if (code === null) return null
  const at = code.search(new RegExp(`\\blineNumber:\\s*${line},\\s*columnNumber:\\s*${column}\\b`))
  if (at < 0) return null
  const loaded = await mapOf(code, scriptUrl, allowedOrigin, fetchImpl)
  const above = code.slice(0, at).split('\n')
  return loaded && originalOf(loaded, { line: above.length, column: above.at(-1)?.length ?? 0 })
}

/** The original of a position in a script; its column is 0-based, the answer's 1-based. */
function originalOf(
  loaded: LoadedMap,
  generated: { line: number; column: number },
): MappedPosition | null {
  for (const bias of [
    SourceMapConsumer.GREATEST_LOWER_BOUND,
    SourceMapConsumer.LEAST_UPPER_BOUND,
  ]) {
    const pos: { source: string | null; line: number | null; column: number | null } =
      loaded.consumer.originalPositionFor({ ...generated, bias })
    if (!pos.source || pos.line === null || pos.line < 1) continue
    // sourceRoot is already applied by the consumer; resolve what's still relative
    const source =
      SCHEME.test(pos.source) || pos.source.startsWith('/')
        ? pos.source
        : resolveUrl(pos.source, loaded.baseUrl)
    return { source, line: pos.line, column: pos.column == null ? undefined : pos.column + 1 }
  }
  return null
}

parentPort?.on('message', async ({ scriptUrl, line, column, allowedOrigin, jsx }: MapRequest) => {
  try {
    const result = await (jsx ? mapJsxPlace : mapPosition)(scriptUrl, line, column, allowedOrigin)
    parentPort?.postMessage({ result })
  } catch {
    // Malformed/unavailable maps fall back to approximate locations in the caller.
    parentPort?.postMessage({ result: null })
  }
})
