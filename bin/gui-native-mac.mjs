// The Mac side of the native dev server: an app that can draw without a window (its code reads
// GUI_DESIGN_PORT) runs in the background, and Gui's page shows its pixels with an element over
// each view, tagged with the Swift function that drew it. A saved change inside functions is
// compiled alone and loaded into the running app; any other change rebuilds and relaunches it.

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { basename, dirname, join, relative } from 'node:path'

const LSREGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'

const SKIPPED = /^(\..*|DerivedData|build|node_modules|Pods|.*\.xcodeproj|.*\.xcassets)$/

/** Every Swift file under `root`. */
function swiftFiles(root) {
  const files = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (SKIPPED.test(entry.name) || entry.isSymbolicLink()) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name.endsWith('.swift')) files.push(path)
    }
  }
  walk(root)
  return files
}

/** Whether the project's app can draw without a window. */
export const drawsWithoutWindow = (root) =>
  swiftFiles(root).some((path) => readFileSync(path, 'utf8').includes('GUI_DESIGN_PORT'))

/** The words of a shell command, as xcodebuild prints it. */
export function shellWords(line) {
  const words = []
  let word = null
  let quote = null
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quote) {
      if (c === quote) quote = null
      else if (c === '\\' && quote === '"') word += line[++i] ?? ''
      else word += c
    } else if (c === '"' || c === "'") {
      quote = c
      word ??= ''
    } else if (c === '\\') word = (word ?? '') + (line[++i] ?? '')
    else if (/\s/.test(c)) {
      if (word !== null) words.push(word)
      word = null
    } else word = (word ?? '') + c
  }
  if (word !== null) words.push(word)
  return words
}

const TYPE =
  /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:private|fileprivate|public|internal|final|indirect|open)\s+)*(?:struct|class|enum|extension|actor|protocol)\b/
const DECLARES =
  /^\s*(?:@\w+(?:\([^)]*\))?\s*)*(?:(?:private|fileprivate|public|internal|static|final|nonisolated(?:\(unsafe\))?|override|mutating|lazy|weak|open)(?:\(set\))?\s+)*(?:var|let|func|init|subscript|typealias|case|struct|class|enum|extension|actor|protocol|import|deinit)\b/
const indent = (line) => line.length - line.trimStart().length

/** Whether the declaration at `at` is a type's or the file's own, not a local one in a function. */
function atTypeLevel(lines, at) {
  const own = indent(lines[at])
  if (own === 0) return true
  for (let i = at - 1; i >= 0; i--) {
    const line = lines[i]
    if (!line.trim() || line.trimStart().startsWith('//') || line.trimStart().startsWith('#'))
      continue
    if (indent(line) < own) return TYPE.test(line)
  }
  return true
}

/**
 * Whether going from `before` to `after` only touches the insides of functions, so the running
 * app can take the new code: a type's stored properties and signatures must stay as built.
 */
export function onlyInsideFunctions(before, after) {
  const a = before.split('\n')
  const b = after.split('\n')
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let end = 0
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end++
  const kept = new Set(a.slice(start, a.length - end).filter((line) => b.includes(line)))
  for (const lines of [a, b]) {
    for (let i = start; i < lines.length - end; i++) {
      const line = lines[i]
      if (/^\s*(#|\/\*|\*)/.test(line)) return false
      if (DECLARES.test(line) && !kept.has(line) && atTypeLevel(lines, i)) return false
    }
  }
  return true
}

/** The compiler options of a frontend job that write files the app's build owns. */
const WRITES = new Set([
  '-o',
  '-emit-dependencies-path',
  '-emit-reference-dependencies-path',
  '-serialize-diagnostics-path',
  '-emit-const-values-path',
  '-index-unit-output-path',
  '-index-store-path',
  '-supplementary-output-file-map',
  '-emit-localized-strings-path',
])

export class MacApp {
  constructor({ root, source, scheme, derived, say }) {
    Object.assign(this, { root, source, scheme, derived, say })
    this.state = { build: 0, building: true, error: null }
    this.app = null
    this.port = 0
    this.built = new Map()
    this.jobs = null
    this.names = new Map()
    this.queue = Promise.resolve()
    this.hot = join(derived, 'hot')
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      process.on(signal, () => {
        this.end()
        process.exit(0)
      })
    }
    process.on('exit', () => this.end())
  }

  stop() {
    const app = this.app
    this.app = null
    app?.kill('SIGKILL')
  }

  end() {
    this.stop()
    for (const child of running) child.kill()
  }

  /** Takes in saved files, one batch after another. */
  changed(paths) {
    this.queue = this.queue
      .then(() => this.take(paths))
      .catch((error) => this.failed(String(error)))
    return this.queue
  }

  failed(message) {
    Object.assign(this.state, { building: false, error: message.slice(0, 4000) })
    this.say(message)
  }

  async take(paths) {
    this.state.building = true
    const swift = paths.filter((path) => path.endsWith('.swift'))
    const texts = new Map(
      swift.map((path) => [path, existsSync(path) ? readFileSync(path, 'utf8') : null]),
    )
    const changed = swift.filter((path) => texts.get(path) !== this.built.get(path))
    if (swift.length === paths.length && !changed.length && this.app) {
      this.state.building = false
      return
    }
    const hot =
      this.app &&
      this.jobs &&
      swift.length === paths.length &&
      changed.length <= 4 &&
      changed.every((path) => {
        const [before, after] = [this.built.get(path), texts.get(path)]
        return before && after && onlyInsideFunctions(before, after)
      })
    if (hot && (await this.reload(changed, texts))) return
    await this.build()
  }

  // MARK: a real build

  async build(retries = 5) {
    this.state.building = true
    const started = Date.now()
    this.say(`Building ${this.scheme} for the Mac…`)
    const texts = new Map(swiftFiles(this.root).map((path) => [path, readFileSync(path, 'utf8')]))
    const options = [
      ...this.source,
      '-scheme',
      this.scheme,
      '-configuration',
      'Debug',
      '-destination',
      `platform=macOS,arch=${process.arch === 'arm64' ? 'arm64' : 'x86_64'}`,
      '-derivedDataPath',
      this.derived,
      'CODE_SIGN_IDENTITY=-',
      'PRODUCT_BUNDLE_IDENTIFIER=$(inherited).design',
      'SWIFT_ENABLE_OPAQUE_TYPE_ERASURE=YES',
      'OTHER_LDFLAGS=$(inherited) -Xlinker -interposable',
    ]
    const { code, output } = await run(
      '/usr/bin/xcrun',
      ['xcodebuild', ...options, 'build'],
      this.root,
    )
    const seconds = ((Date.now() - started) / 1000).toFixed(1)
    if (code !== 0) {
      // The build of a server just stopped may still be ending.
      if (output.includes('database is locked') && retries > 0) {
        await new Promise((done) => setTimeout(done, 2000))
        return this.build(retries - 1)
      }
      const errors = [
        ...new Set(output.split('\n').filter((line) => /^(\S.*?: )?error: /.test(line))),
      ]
      this.failed(`The Mac build failed in ${seconds}s\n${errors.slice(0, 20).join('\n')}`)
      return
    }
    const compile = output
      .split('\n')
      .filter((line) => /-module-name /.test(line) && /\bswiftc\b/.test(line))
      .pop()
    const saved = join(this.derived, 'compile.txt')
    if (compile) writeFileSync(saved, compile.trim().replace(/^builtin-\S+\s+--\s+/, ''))
    this.binary ??= this.findBinary(options)
    // The build registers itself with macOS: links and Spotlight must keep opening the real app.
    spawnSync(LSREGISTER, ['-u', this.binary.slice(0, this.binary.indexOf('.app/') + 4)])
    this.built = texts
    this.names.clear()
    rmSync(this.hot, { recursive: true, force: true })
    mkdirSync(this.hot, { recursive: true })
    await this.launch()
    this.jobs = existsSync(saved)
      ? await this.frontendJobs(shellWords(readFileSync(saved, 'utf8')))
      : null
    // An app that stopped meanwhile has said so: that stays on the page.
    const error = this.app ? null : this.state.error
    Object.assign(this.state, { build: this.state.build + 1, building: false, error })
    this.say(`Built ${this.scheme} for the Mac in ${seconds}s`)
  }

  findBinary(options) {
    const shown = spawnSync(
      '/usr/bin/xcrun',
      ['xcodebuild', ...options, '-showBuildSettings', '-json'],
      {
        cwd: this.root,
        encoding: 'utf8',
        maxBuffer: 64 << 20,
      },
    )
    const app = JSON.parse(shown.stdout)
      .map(({ buildSettings }) => buildSettings)
      .find((settings) => settings.WRAPPER_EXTENSION === 'app')
    if (!app) throw new Error(`The scheme ${this.scheme} doesn't build a Mac app.`)
    return join(app.TARGET_BUILD_DIR, app.EXECUTABLE_PATH)
  }

  async launch() {
    this.stop()
    this.port ||= await freePort()
    // A home of its own: the installed app's settings and files stay out of reach.
    const home = join(this.derived, 'home')
    mkdirSync(join(home, 'Library', 'Preferences'), { recursive: true })
    const app = spawn(this.binary, [], {
      cwd: this.derived,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: undefined,
        CFFIXED_USER_HOME: home,
        GUI_DESIGN_PORT: String(this.port),
      },
      stdio: 'ignore',
    })
    this.app = app
    app.on('error', (error) => this.failed(String(error)))
    app.on('exit', (code, signal) => {
      if (this.app !== app) return
      this.app = null
      this.failed(
        `${basename(this.binary)} stopped (${signal ?? code}). Save a file to start it again.`,
      )
    })
    for (let tries = 0; tries < 100 && this.app === app; tries++) {
      if (await this.ask('GET', '/tree').catch(() => null)) return
      await new Promise((done) => setTimeout(done, 100))
    }
    if (this.app === app) throw new Error(`${basename(this.binary)} didn't start drawing.`)
  }

  // MARK: hot reload

  /** The compiler's own command for each file, from the build's. */
  async frontendJobs(command) {
    const { output } = await run(command[0], [...command.slice(1), '-driver-print-jobs'], this.root)
    const list = command.find((word) => word.startsWith('@') && word.includes('FileList'))?.slice(1)
    const jobs = new Map()
    for (const line of output.split('\n')) {
      if (!line.includes('-primary-file')) continue
      const words = shellWords(line)
      const files = []
      const kept = []
      for (let i = 0; i < words.length; i++) {
        if (words[i] === '-primary-file') files.push(words[++i])
        else if (words[i] === '-filelist') kept.push('-filelist', list ?? words[i + 1]) && i++
        else if (WRITES.has(words[i])) i++
        else if (words[i] !== '-index-system-modules') kept.push(words[i])
      }
      for (const file of files) jobs.set(file, kept)
    }
    return jobs.size && list ? jobs : null
  }

  async reload(paths, texts) {
    const started = Date.now()
    const libraries = await Promise.all(
      paths.map(async (path, index) => {
        const job = this.jobs.get(path)
        if (!job) return null
        const name = join(this.hot, `inject-${started}-${index}`)
        const compiled = await run(
          job[0],
          [...job.slice(1), '-primary-file', path, '-o', `${name}.o`],
          this.root,
        )
        if (compiled.code !== 0) {
          return {
            error: compiled.output
              .split('\n')
              .filter((line) => /error: /.test(line))
              .slice(0, 20)
              .join('\n'),
          }
        }
        const sdk = job[job.indexOf('-sdk') + 1]
        const swift = join(dirname(dirname(job[0])), 'lib', 'swift', 'macosx')
        const linked = await run(
          '/usr/bin/xcrun',
          [
            'clang',
            '-dynamiclib',
            '-isysroot',
            sdk,
            '-target',
            job[job.indexOf('-target') + 1],
            '-undefined',
            'dynamic_lookup',
            '-Xlinker',
            '-interposable',
            '-L',
            join(sdk, 'usr/lib/swift'),
            '-L',
            swift,
            '-o',
            `${name}.dylib`,
            `${name}.o`,
          ],
          this.root,
        )
        return linked.code === 0 ? { path: `${name}.dylib` } : null
      }),
    )
    const error = libraries.find((library) => library?.error)?.error
    if (error) {
      this.failed(error)
      return true
    }
    if (libraries.includes(null)) return false
    for (const { path } of libraries) {
      const said = await this.ask('POST', `/inject?path=${encodeURIComponent(path)}`).catch(
        () => null,
      )
      if (!said?.body.toString().startsWith('ok')) return false
    }
    // A change the running code can't take shows as a crash right after: build it instead.
    if (!(await this.ask('GET', '/views').catch(() => null))) return false
    for (const path of paths) this.built.set(path, texts.get(path))
    Object.assign(this.state, { build: this.state.build + 1, building: false, error: null })
    this.say(
      `Reloaded ${paths.map((path) => basename(path)).join(', ')} in ${((Date.now() - started) / 1000).toFixed(1)}s`,
    )
    return true
  }

  // MARK: what the page asks

  ask(method, path) {
    return new Promise((done, fail) => {
      const asked = request(
        { host: '127.0.0.1', port: this.port, method, path, timeout: 20_000 },
        (response) => {
          const chunks = []
          response.on('data', (chunk) => chunks.push(chunk))
          response.on('end', () => done({ headers: response.headers, body: Buffer.concat(chunks) }))
          response.on('error', fail)
        },
      )
      asked.on('timeout', () => asked.destroy(new Error('timed out')))
      asked.on('error', fail)
      asked.end()
    })
  }

  /** What is on screen: each view with the function that drew it, then the text and controls. */
  async screen() {
    const [views, tree] = await Promise.all(
      ['/views', '/tree'].map(async (path) =>
        JSON.parse((await this.ask('GET', path)).body.toString()),
      ),
    )
    await this.name(views)
    const placed = views
      .map(({ image, base, at, x, y, w, h }) => ({
        ...this.names.get(`${image} ${BigInt(`0x${at}`) - BigInt(`0x${base}`)}`),
        x,
        y,
        w,
        h,
      }))
      .filter(({ file, w, h }) => file && w > 0 && h > 0)
    const said = tree
      .filter(
        ({ role, label, value, w, h }) =>
          (label || value) && w > 0 && h > 0 && role !== 'AXScrollArea',
      )
      .map(({ role, label, value, x, y, w, h }) => {
        const text = label || value
        return { role, text, x, y, w, h, wrote: this.wrote(text, placed, { x, y, w, h }) }
      })
    return { views: placed, said }
  }

  /** Where the function that drew a text writes it, when it is written out there. */
  wrote(text, views, box) {
    const x = box.x + box.w / 2
    const y = box.y + box.h / 2
    const around = views.filter(
      (view) => x >= view.x && x <= view.x + view.w && y >= view.y && y <= view.y + view.h,
    )
    const find = (file, from) => {
      const lines = (this.built.get(join(this.root, file)) ?? '').split('\n')
      const at = lines.findIndex(
        (line, i) =>
          i + 1 >= from && line.includes(`"${text}"`) && !line.trimStart().startsWith('//'),
      )
      return at < 0
        ? null
        : { file, line: at + 1, column: (lines[at]?.indexOf(`"${text}"`) ?? 0) + 1 }
    }
    around.reverse()
    // In the function around it first, innermost out; then anywhere in those files.
    for (const from of [(view) => view.line, () => 0]) {
      for (const view of around) {
        const found = find(view.file, from(view))
        if (found && (from(view) === 0 || found.line - view.line < 80)) return found
      }
    }
    return null
  }

  /** Resolves the addresses not seen before into function, file and line. */
  async name(views) {
    const unknown = new Map()
    for (const { image, base, at } of views) {
      const offset = BigInt(`0x${at}`) - BigInt(`0x${base}`)
      if (image && !this.names.has(`${image} ${offset}`)) {
        if (!unknown.has(image)) unknown.set(image, new Set())
        unknown.get(image).add(offset)
      }
    }
    await Promise.all(
      [...unknown].map(async ([image, offsets]) => {
        const list = [...offsets]
        const { output } = await run(
          '/usr/bin/atos',
          [
            '-o',
            image,
            '-fullPath',
            '-offset',
            ...list.map((offset) => `0x${offset.toString(16)}`),
          ],
          this.root,
        )
        const lines = output.split('\n')
        for (const [index, offset] of list.entries()) {
          const found = /^(.*?) \(in .*?\) \((.*):(\d+)\)$/.exec(lines[index] ?? '')
          const file = found && relative(this.root, found[2])
          this.names.set(
            `${image} ${offset}`,
            file && !file.startsWith('..')
              ? {
                  name: found[1].replace(/\.getter$/, '').replace(/^static /, ''),
                  file,
                  line: Number(found[3]),
                }
              : {},
          )
        }
      }),
    )
  }

  /** Answers the page's requests; false for a path that isn't one. */
  async respond(request, response) {
    const url = new URL(request.url, 'http://localhost')
    const json = (value) => {
      response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      response.end(JSON.stringify(value))
    }
    if (url.pathname === '/') {
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      })
      response.end(readFileSync(new URL('./gui-native-mac.html', import.meta.url)))
      return true
    }
    if (url.pathname === '/mac/state') return json(this.state) ?? true
    if (!url.pathname.startsWith('/mac/')) return false
    // Only Gui's page: another site must not press this app's buttons.
    if (request.headers['sec-fetch-site'] && request.headers['sec-fetch-site'] !== 'same-origin') {
      response.writeHead(403).end()
      return true
    }
    try {
      if (!this.app) throw new Error('not running')
      const path = url.pathname.slice(4)
      if (path === '/screen') return json(await this.screen()) ?? true
      if (!['/frame', '/press', '/scroll', '/size', '/theme'].includes(path))
        throw new Error('unknown')
      const { headers, body } = await this.ask(request.method, path + url.search)
      response.writeHead(200, {
        'content-type': headers['content-type'],
        'x-frame': headers['x-frame'] ?? '',
        'cache-control': 'no-store',
      })
      response.end(body)
    } catch {
      response.writeHead(503).end()
    }
    return true
  }
}

const running = new Set()

function run(command, args, cwd) {
  return new Promise((done) => {
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    running.add(child)
    child.on('close', () => running.delete(child))
    const chunks = []
    child.stdout.on('data', (chunk) => chunks.push(chunk))
    child.stderr.on('data', (chunk) => chunks.push(chunk))
    child.on('error', (error) => done({ code: 1, output: `error: ${error.message}` }))
    child.on('close', (code) => done({ code, output: Buffer.concat(chunks).toString() }))
  })
}

function freePort() {
  return new Promise((done, fail) => {
    const probe = createServer()
    probe.on('error', fail)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => done(port))
    })
  })
}
