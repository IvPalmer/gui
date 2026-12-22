// The dev server of a native iOS app (an Xcode project), as Gui runs it: builds the app for the
// iOS Simulator, builds it again when a source file changes, and serves what was built to Gui
// at /gui-native.json. A project whose Mac app can draw without a window shows that at / too
// (gui-native-mac.mjs), and builds for the phone once it is asked for. Gui's phone installs and relaunches each new build (main/native-ios.ts).
//
//   gui-native-dev.mjs --project App.xcodeproj [--scheme App] [--port 4100]
//
// Runs under Gui's own Node (ELECTRON_RUN_AS_NODE), with no dependencies.

import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { watch } from 'node:fs'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { drawsWithoutWindow, MacApp } from './gui-native-mac.mjs'

const args = process.argv.slice(2)
const option = (name) => {
  const at = args.indexOf(`--${name}`)
  return at >= 0 ? args[at + 1] : undefined
}

const project = resolve(option('project') ?? '')
const isWorkspace = project.endsWith('.xcworkspace')
const root = dirname(project)
const port = Number(option('port') ?? process.env.PORT ?? 0)
const derived = join(
  homedir(),
  'Library',
  'Caches',
  'gui-native',
  createHash('sha256').update(project).digest('hex').slice(0, 16),
)
/** What a change to starts a build: code, resources and the project itself */
const BUILT = new Set([
  '.swift',
  '.m',
  '.mm',
  '.h',
  '.c',
  '.metal',
  '.plist',
  '.strings',
  '.json',
  '.yml',
  '.pbxproj',
  '.xcstrings',
  '.png',
  '.jpg',
  '.svg',
  '.pdf',
])
const IGNORED = /(^|\/)(\.git|DerivedData|build|\.build|node_modules|Pods|xcuserdata)(\/|$)/

const say = (line) => process.stdout.write(`${line}\n`)
const source = [`-${isWorkspace ? 'workspace' : 'project'}`, project]

function xcodebuild(rest) {
  const result = spawnSync('/usr/bin/xcrun', ['xcodebuild', ...source, ...rest], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.status !== 0) throw new Error(result.stderr || result.stdout || 'xcodebuild failed')
  return result.stdout
}

/** The scheme to build: the one asked for, else the first that makes an iOS app. */
function chooseScheme() {
  const asked = option('scheme')
  if (asked) return asked
  const listed = JSON.parse(xcodebuild(['-list', '-json']))
  const schemes = (listed.project ?? listed.workspace)?.schemes ?? []
  const ranked = [...schemes].sort((a, b) => Number(/ios/i.test(b)) - Number(/ios/i.test(a)))
  for (const scheme of ranked) {
    const app = appOf(scheme)
    if (app) return scheme
  }
  throw new Error(`None of this project's schemes (${schemes.join(', ')}) builds an iOS app.`)
}

/** Where `scheme`'s iOS app lands, and its bundle id; null when it isn't one. */
function appOf(scheme) {
  let settings
  try {
    settings = JSON.parse(
      xcodebuild([
        '-scheme',
        scheme,
        '-sdk',
        'iphonesimulator',
        '-configuration',
        'Debug',
        '-derivedDataPath',
        derived,
        '-showBuildSettings',
        '-json',
      ]),
    )
  } catch {
    return null
  }
  const apps = settings
    .map(({ buildSettings: s }) => s)
    .filter(
      (s) =>
        s.WRAPPER_EXTENSION === 'app' &&
        (s.SUPPORTED_PLATFORMS ?? '').split(' ').includes('iphonesimulator'),
    )
  const app = apps.find((s) => s.TARGET_NAME === scheme) ?? apps[0]
  if (!app) return null
  return { path: join(app.TARGET_BUILD_DIR, app.WRAPPER_NAME), id: app.PRODUCT_BUNDLE_IDENTIFIER }
}

/** An iPhone simulator to build for: building for any one, rather than all, skips a watch app's assets. */
function destination() {
  const { devices } = JSON.parse(
    spawnSync('/usr/bin/xcrun', ['simctl', 'list', '-j', 'devices', 'available'], {
      encoding: 'utf8',
    }).stdout,
  )
  const ios = Object.entries(devices)
    .filter(([runtime]) => /iOS/.test(runtime))
    .flatMap(([, list]) => list)
  const phone = ios.find((device) => /iPhone/.test(device.name)) ?? ios[0]
  return phone ? `platform=iOS Simulator,id=${phone.udid}` : 'generic/platform=iOS Simulator'
}

const state = { app: null, id: null, build: 0, building: false, error: null, scheme: null }
let again = false

function build() {
  if (state.building) {
    again = true
    return
  }
  state.building = true
  const started = Date.now()
  say(`Building ${state.scheme}…`)
  const child = spawn(
    '/usr/bin/xcrun',
    [
      'xcodebuild',
      ...source,
      '-scheme',
      state.scheme,
      '-configuration',
      'Debug',
      '-destination',
      dest,
      '-derivedDataPath',
      derived,
      'build',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const problems = []
  const warnings = new Set()
  let rest = ''
  const read = (chunk) => {
    const lines = (rest + String(chunk)).split('\n')
    rest = lines.pop() ?? ''
    for (const line of lines) {
      const said = /^(?:\S.*?: )?(error|warning): /.exec(line)
      if (!said) continue
      if (said[1] === 'warning') warnings.add(line.trim())
      else if (!problems.includes(line.trim())) {
        problems.push(line.trim())
        say(line.trim())
      }
    }
  }
  child.stdout.on('data', read)
  child.stderr.on('data', read)
  child.on('close', (code) => {
    state.building = false
    const seconds = ((Date.now() - started) / 1000).toFixed(1)
    if (code === 0) {
      state.build += 1
      state.error = null
      const warned = warnings.size ? `, ${warnings.size} warnings` : ''
      say(`Built ${basename(state.app)} in ${seconds}s (build ${state.build}${warned})`)
    } else {
      state.error = problems.slice(0, 20).join('\n') || `xcodebuild exited with ${code}`
      say(`Build failed in ${seconds}s`)
    }
    if (again) {
      again = false
      build()
    }
  })
}

let timer = null
let waiting = new Set()
/** When Gui's phone last asked for its app: with a Mac app to show, it's built only while wanted. */
let phoneAsked = 0
function changed(file) {
  if (!file || IGNORED.test(file) || !BUILT.has(extname(file).toLowerCase())) return
  waiting.add(join(root, file))
  clearTimeout(timer)
  timer = setTimeout(
    () => {
      const paths = [...waiting]
      waiting = new Set()
      mac?.changed(paths)
      if (!mac || Date.now() - phoneAsked < 10_000) build()
      else if (state.scheme) stalePhone = true
    },
    mac ? 120 : 400,
  )
}
let stalePhone = true

function startPhone() {
  try {
    state.scheme = chooseScheme()
    const app = appOf(state.scheme)
    if (!app) throw new Error(`The scheme ${state.scheme} doesn't build an iOS app.`)
    Object.assign(state, { app: app.path, id: app.id })
    dest = destination()
  } catch (error) {
    say(String(error.message ?? error))
    if (!mac) process.exit(1)
    state.error = String(error.message ?? error)
  }
}
let dest = ''

/** The scheme of the project's Mac app, by its platform. */
function macScheme() {
  const listed = JSON.parse(xcodebuild(['-list', '-json']))
  const schemes = (listed.project ?? listed.workspace)?.schemes ?? []
  const ranked = [...schemes].sort((a, b) => Number(/mac/i.test(b)) - Number(/mac/i.test(a)))
  return ranked.find((scheme) => {
    try {
      return JSON.parse(
        xcodebuild(['-scheme', scheme, '-configuration', 'Debug', '-showBuildSettings', '-json']),
      ).some(
        ({ buildSettings: s }) =>
          s.WRAPPER_EXTENSION === 'app' && (s.SUPPORTED_PLATFORMS ?? '').includes('macosx'),
      )
    } catch {
      return false
    }
  })
}

const desktop = drawsWithoutWindow(root) ? macScheme() : null
const mac = desktop
  ? new MacApp({ root, source, scheme: desktop, derived: `${derived}-mac`, say })
  : null
if (!mac) startPhone()

const server = createServer(async (request, response) => {
  if (request.url === '/gui-native.json') {
    phoneAsked = Date.now()
    if (mac && !state.scheme && !state.error) startPhone()
    if (mac && stalePhone && state.scheme) {
      stalePhone = false
      build()
    }
    response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    response.end(JSON.stringify(state))
    return
  }
  if (await mac?.respond(request, response)) return
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  response.end(
    `<!doctype html><meta charset="utf-8"><title>${state.scheme}</title>` +
      `<body style="font:15px -apple-system;padding:2em;color:#666">` +
      `${state.scheme} is a native iOS app: choose the iPhone above the preview to see it.`,
  )
})
server.listen(port, '127.0.0.1', () => {
  say(`Local: http://127.0.0.1:${server.address().port}/`)
  if (mac) mac.changed([])
  else build()
  watch(root, { recursive: true }, (_event, file) => changed(file))
})
