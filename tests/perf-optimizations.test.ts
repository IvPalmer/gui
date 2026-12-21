import { afterEach, describe, expect, mock, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { NativeImage } from 'electron'
import { boardAssetSignature } from '../src/main/board-assets'
import { type BoardCaptureRenderer, BoardCaptures } from '../src/main/board-capture'
import { BoardCaptureQueue } from '../src/main/board-capture-queue'
import { dependencyStamp, fileStamp } from '../src/main/setup'
import { normalizeSourcePath } from '../src/main/source-resolver'
import { startSignature } from '../src/main/start-watch'
import { DrawPlan } from '../src/renderer/src/board/draw-plan'
import {
  overlayScene,
  type SceneInput,
  sameFrameLayout,
  snapshotFrameLayout,
} from '../src/renderer/src/board/scene'
import { SharpTextures } from '../src/renderer/src/board/sharp-textures'
import { type BoardFrameLayout, MID_THUMB_WIDTH, SMALL_THUMB_WIDTH } from '../src/shared/board'
import type { BoardFrame, ProjectInfo } from '../src/shared/types'

const tempDirs: string[] = []

async function makeTemp(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('setup and start-watch performance helpers', () => {
  test('fileStamp caches unchanged files and invalidates when modified or removed', async () => {
    const dir = await makeTemp('gui-perf-stamp-')
    const lock = join(dir, 'package-lock.json')
    await writeFile(lock, '{"lockfileVersion":3,"v":1}')
    const first = await fileStamp(lock)
    expect(first).toHaveLength(64)
    expect(await fileStamp(lock)).toBe(first)

    await writeFile(lock, '{"lockfileVersion":3,"v":22}')
    const second = await fileStamp(lock)
    expect(second).not.toBe(first)

    // Same-length rapid overwrites (e.g. within one Windows NTFS clock tick) must not hit stale cache.
    const envFile = join(dir, '.env')
    await writeFile(envFile, 'A=1')
    const envFirst = await fileStamp(envFile)
    await writeFile(envFile, 'A=2')
    const envSecond = await fileStamp(envFile)
    expect(envSecond).not.toBe(envFirst)

    await rm(lock)
    expect(await fileStamp(lock)).toBe('')
  })

  test('dependencyStamp and startSignature stay deterministic across parallel reads', async () => {
    const root = await makeTemp('gui-perf-mono-')
    const appDir = 'apps/web'
    await mkdir(join(root, appDir), { recursive: true })
    await mkdir(join(root, 'packages/ui'), { recursive: true })
    const rootPkg = {
      name: 'mono',
      workspaces: ['apps/*', 'packages/*'],
      dependencies: { react: '^19.0.0' },
    }
    await writeFile(join(root, 'package.json'), JSON.stringify(rootPkg))
    await writeFile(join(root, 'package-lock.json'), '{"lockfileVersion":3}')
    await writeFile(
      join(root, appDir, 'package.json'),
      JSON.stringify({
        name: 'web',
        scripts: { dev: 'vite' },
        devDependencies: { vite: '^7.0.0' },
      }),
    )
    await writeFile(
      join(root, 'packages/ui/package.json'),
      JSON.stringify({ name: 'ui', dependencies: { clsx: '^2.0.0' } }),
    )

    const stampA = await dependencyStamp(root, rootPkg, [appDir, 'packages/ui'])
    const stampB = await dependencyStamp(root, rootPkg, [appDir, 'packages/ui'])
    expect(stampA).toBe(stampB)

    const project: ProjectInfo = {
      root,
      appDir,
      name: 'web',
      packageManager: 'npm',
      devCommand: 'npm run dev',
      devScript: 'vite',
      productionScript: null,
      expo: null,
      native: null,
      custom: null,
    }
    const sigA = await startSignature(project)
    const sigB = await startSignature(project)
    expect(sigA).toBe(sigB)

    await writeFile(
      join(root, appDir, 'package.json'),
      JSON.stringify({
        name: 'web',
        scripts: { dev: 'vite --port 4000' },
        devDependencies: { vite: '^7.0.0' },
      }),
    )
    expect(await startSignature(project)).not.toBe(sigA)
  })
})

describe('board asset signature and capture coalescing', () => {
  test('boardAssetSignature detects changes across batched parallel directory stats', async () => {
    const root = await makeTemp('gui-perf-assets-')
    await mkdir(join(root, 'assets/icons'), { recursive: true })
    await mkdir(join(root, 'frames'), { recursive: true })
    await writeFile(join(root, 'canvas.json'), '{"version":1}')
    await writeFile(join(root, 'frames/f1.html'), '<h1>ignored</h1>')
    for (let i = 0; i < 80; i++) {
      await writeFile(
        join(root, 'assets/icons', `icon-${String(i).padStart(2, '0')}.svg`),
        `<svg>${i}</svg>`,
      )
    }

    const before = await boardAssetSignature(root)
    expect(await boardAssetSignature(root)).toBe(before)

    // Frame HTML changes do not invalidate shared asset signature.
    await writeFile(join(root, 'frames/f1.html'), '<h1>updated</h1>')
    expect(await boardAssetSignature(root)).toBe(before)

    // Shared asset modification invalidates signature.
    await writeFile(join(root, 'assets/icons/icon-42.svg'), '<svg>changed!</svg>')
    expect(await boardAssetSignature(root)).not.toBe(before)
  })

  test('BoardCaptures cascades downscales and coalesces burst cache writes until dispose', async () => {
    const root = await makeTemp('gui-perf-capture-')
    const thumbs = join(root, 'thumbs')
    await mkdir(join(root, 'frames'), { recursive: true })
    const frames: BoardFrameLayout[] = [
      { id: 'f1', name: 'One', x: 0, y: 0, width: 1440, height: 900 },
      { id: 'f2', name: 'Two', x: 1500, y: 0, width: 1440, height: 900 },
      { id: 'f3', name: 'Three', x: 3000, y: 0, width: 1440, height: 900 },
    ]
    for (const frame of frames) {
      await writeFile(join(root, 'frames', `${frame.id}.html`), `<h1>${frame.name}</h1>`)
    }

    const resizeFrom: Array<{ from: number; to: number }> = []
    const makeImage = (width: number, height: number): NativeImage =>
      ({
        getSize: () => ({ width, height }),
        resize: ({ width: nextWidth }: { width: number }) => {
          resizeFrom.push({ from: width, to: nextWidth })
          return makeImage(nextWidth, Math.round((height * nextWidth) / width))
        },
        toJPEG: () => Buffer.from(`jpg:${width}`),
      }) as unknown as NativeImage

    const renderer: BoardCaptureRenderer = {
      render: async () => makeImage(2880, 1800),
      region: async () => null,
      pdf: async () => null,
      dispose: () => {},
    }

    const captures = new BoardCaptures(
      {
        root,
        thumbs,
        frames: () => frames,
        frame: (id) => frames.find((frame) => frame.id === id) ?? null,
        url: (id) => `http://localhost/${id}`,
        changed: () => {},
      },
      renderer,
      new BoardCaptureQueue(),
    )

    await Promise.all(frames.map((frame) => captures.thumbnail(frame.id)))
    // Cascading downscale: 2880 -> MID_THUMB_WIDTH -> SMALL_THUMB_WIDTH (never 2880 -> SMALL_THUMB_WIDTH).
    expect(resizeFrom).toContainEqual({ from: 2880, to: MID_THUMB_WIDTH })
    expect(resizeFrom).toContainEqual({ from: MID_THUMB_WIDTH, to: SMALL_THUMB_WIDTH })
    expect(resizeFrom.some((entry) => entry.from === 2880 && entry.to === SMALL_THUMB_WIDTH)).toBe(
      false,
    )

    // Dispose flushes the coalesced cache.json cleanly with all captured frames.
    await captures.dispose()
    const saved = JSON.parse(await readFile(join(thumbs, 'cache.json'), 'utf8')) as Record<
      string,
      unknown
    >
    expect(Object.keys(saved).sort()).toEqual(['f1', 'f2', 'f3'])
  })
})

describe('board hot-path zero-allocation optimizations', () => {
  test('DrawPlan detects camera/frame movement without stringifying and SharpTextures keeps tiles identity when idle', () => {
    const plan = new DrawPlan(
      { upload: () => ({}), release: () => {} },
      {
        thumb: async () => ({ width: 100, height: 100, close() {} }) as ImageBitmap,
        sharp: async () => null,
      },
      () => {},
    )
    const input: SceneInput = {
      frames: [{ id: 'a', x: 0, y: 0, width: 400, height: 300, version: 1, captured: false }],
      sections: [],
      selected: new Set(),
      handle: null,
      hovered: null,
      marquee: null,
    }
    const camera = { x: 0, y: 0, zoom: 1 }
    const view = { width: 1200, height: 800 }

    // Initial draw marks movedAt = 0; resting is 150ms.
    plan.begin(input, camera, view, 2, 0)
    expect(plan.end(camera, 0)).toBe(150)

    // Unchanged state at t=100 keeps movedAt = 0 (resting = 50ms).
    plan.begin(input, camera, view, 2, 100)
    expect(plan.end(camera, 100)).toBe(50)

    // Moving a frame resets movedAt = 120 (resting = 150ms).
    const movedInput: SceneInput = {
      ...input,
      frames: [{ ...input.frames[0], x: 50 }],
    }
    plan.begin(movedInput, camera, view, 2, 120)
    expect(plan.end(camera, 120)).toBe(150)

    const sharp = new SharpTextures(
      { upload: () => ({}), release: () => {} },
      async () => null,
      () => {},
    )
    const initialTiles = sharp.tiles
    sharp.update(input.frames, camera, view, 2, true, false)
    expect(sharp.tiles).toBe(initialTiles)
    sharp.dispose()
    plan.dispose()
  })

  test('overlayScene.named matches brute-force overlap check across large boards and wide frames', () => {
    const frames: BoardFrame[] = []
    for (let i = 0; i < 300; i++) {
      const col = i % 20
      const row = Math.floor(i / 20)
      frames.push({
        id: `f-${i}`,
        name: `Frame ${i}`,
        x: col * 320,
        y: row * 240,
        width: 280,
        height: 200,
        version: 1,
        captured: true,
        rendering: false,
      })
    }
    // Add a huge frame intersecting viewport whose top sits far above viewport, plus a frame right over its label band.
    frames.push(
      {
        id: 'tall',
        name: 'Tall',
        x: 100,
        y: -2000,
        width: 300,
        height: 2300,
        version: 1,
        captured: true,
        rendering: false,
      },
      {
        id: 'above-tall',
        name: 'Above tall',
        x: 120,
        y: -2100,
        width: 200,
        height: 95,
        version: 1,
        captured: true,
        rendering: false,
      },
    )
    const camera = { x: 0, y: 0, zoom: 0.5 }
    const size = { width: 1000, height: 700 }
    const scene = overlayScene(frames, [], camera, size, {
      frames: ['f-299'],
      section: null,
    })

    const nameBand = 22 / camera.zoom
    const bruteNamed = (frame: BoardFrame) => {
      const top = frame.y - nameBand
      return !frames.some(
        (other) =>
          other.id !== frame.id &&
          other.x < frame.x + frame.width &&
          frame.x < other.x + other.width &&
          other.y < frame.y &&
          other.y + other.height > top,
      )
    }

    for (const frame of scene.shown) {
      expect(scene.named(frame)).toBe(bruteNamed(frame))
    }
    // Also verify calling named() on a frame completely outside shown matches brute-force.
    expect(scene.named(frames[250])).toBe(bruteNamed(frames[250]))
    const tall = frames.find((f) => f.id === 'tall')
    expect(tall).toBeDefined()
    if (tall) expect(scene.named(tall)).toBe(false)
  })

  test('sameFrameLayout and snapshotFrameLayout detect geometry changes without mutation leaks', () => {
    const original = [{ id: 'a', x: 10, y: 20, width: 300, height: 200 }]
    const snap = snapshotFrameLayout(original)
    expect(sameFrameLayout(snap, [{ id: 'a', x: 10, y: 20, width: 300, height: 200 }])).toBe(true)
    expect(sameFrameLayout(snap, [{ id: 'a', x: 11, y: 20, width: 300, height: 200 }])).toBe(false)
    original[0].x = 999
    expect(sameFrameLayout(snap, original)).toBe(false)
  })
})

describe('source-resolver projectRoots memoization', () => {
  test('normalizeSourcePath resolves symlinked project roots consistently on repeated calls', async () => {
    const base = await makeTemp('gui-perf-roots-')
    const real = join(base, 'real-project')
    const link = join(base, 'link-project')
    await mkdir(join(real, 'src'), { recursive: true })
    await symlink(real, link)

    const target = join(await realpath(real), 'src', 'App.tsx')
    expect(normalizeSourcePath(target, link)).toBe('src/App.tsx')
    expect(normalizeSourcePath(target, link)).toBe('src/App.tsx')
    expect(normalizeSourcePath(join(link, 'src', 'App.tsx'), link)).toBe('src/App.tsx')
  })
})

describe('checkpoints fast repeat setup', () => {
  test('repeat init preserves already-configured shadow repo config and repairs missing keys', async () => {
    const actualShellEnv = { ...(await import('../src/main/shell-env')) }
    mock.module('../src/main/shell-env', () => ({
      ...actualShellEnv,
      getShellEnv: async () => ({ PATH: process.env.PATH }),
      addToPath: async () => {},
    }))
    try {
      const { Checkpoints, shadowRepoName } = await import('../src/main/checkpoints')
      const { developerTools } = await import('../src/main/developer-tools')
      if (!(await developerTools.gitAvailable())) return

      const base = await makeTemp('gui-perf-cp-')
      const project = join(base, 'project')
      const store = join(base, 'store')
      await mkdir(project, { recursive: true })
      await writeFile(join(project, 'index.ts'), 'export const a = 1\n')

      const env: NodeJS.ProcessEnv = {
        PATH: process.env.PATH,
        HOME: base,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
      }

      const cp1 = new Checkpoints(project, store, env)
      await cp1.init()
      const sha1 = await cp1.snapshot('first')
      expect(sha1).toMatch(/^[0-9a-f]{40}$/)

      const realProject = await import('node:fs/promises').then((fs) => fs.realpath(project))
      const gitDir = join(store, shadowRepoName(realProject))
      const configPath = join(gitDir, 'config')
      const excludePath = join(gitDir, 'info', 'exclude')
      const configMtimeBefore = (await stat(configPath, { bigint: true })).mtimeNs
      const excludeMtimeBefore = (await stat(excludePath, { bigint: true })).mtimeNs

      // Repeat init on a new Checkpoints instance should skip git init/config/exclude rewrite.
      const cp2 = new Checkpoints(project, store, env)
      await cp2.init()
      expect((await stat(configPath, { bigint: true })).mtimeNs).toBe(configMtimeBefore)
      expect((await stat(excludePath, { bigint: true })).mtimeNs).toBe(excludeMtimeBefore)

      // Snapshot still works cleanly after fast repeat init.
      await writeFile(join(project, 'index.ts'), 'export const a = 2\n')
      const sha2 = await cp2.snapshot('second')
      expect(sha2).not.toBe(sha1)

      // Tampering with a required config setting causes next init to repair it.
      const brokenConfig = (await readFile(configPath, 'utf8')).replace(
        'quotepath = false',
        'quotepath = true',
      )
      await writeFile(configPath, brokenConfig)
      const cp3 = new Checkpoints(project, store, env)
      await cp3.init()
      expect(await readFile(configPath, 'utf8')).toContain('quotepath = false')
    } finally {
      mock.module('../src/main/shell-env', () => actualShellEnv)
    }
  })
})
