import { afterEach, describe, expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nodeListenersIn } from '../src/main/ports'
import { chooseDevScript } from '../src/main/project'
import { mapJsxPlace, mapPosition } from '../src/main/source-map-worker'
import { resolveFrame } from '../src/main/source-resolver'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const clean of cleanups.splice(0)) clean()
})

function project(...files: string[]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'gui-served-')))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  for (const file of files) {
    mkdirSync(join(root, file, '..'), { recursive: true })
    writeFileSync(join(root, file), '')
  }
  return root
}

const ORIGIN = 'http://localhost:5173'
const app = { url: `${ORIGIN}/src/App.tsx`, line: 9, column: 3 }
const map = async () => ({ source: `${ORIGIN}/src/App.tsx`, line: 4, column: 2 })

describe('a dev server that serves a folder of the project', () => {
  test('has its files found there', async () => {
    const root = project('web/src/App.tsx', 'dist/src/App.tsx')
    expect(await resolveFrame(app, root, ORIGIN, { map })).toEqual({
      file: 'web/src/App.tsx',
      line: 4,
      column: 2,
      approximate: false,
    })
  })

  test('names none when two folders have the file', async () => {
    const root = project('web/src/App.tsx', 'admin/src/App.tsx')
    expect(await resolveFrame(app, root, ORIGIN, { map })).toBeNull()
  })
})

test('what a Next server component wrote is found with its dev server’s map', async () => {
  const root = project('src/app/page.tsx', '.next/dev/server/chunks/ssr/a.js')
  const url = `file://${root}/.next/dev/server/chunks/ssr/a.js`
  const asked: string[] = []
  const location = await resolveFrame({ url, line: 111, column: 7 }, root, ORIGIN, {
    map: async (script) => {
      asked.push(script)
      return { source: `file://${root}/src/app/page.tsx`, line: 40, column: 13 }
    },
  })
  expect(asked).toEqual([`${ORIGIN}/__nextjs_source-map?filename=${encodeURIComponent(url)}`])
  expect(location).toEqual({ file: 'src/app/page.tsx', line: 40, column: 13, approximate: false })
})

test('Next’s endpoint answers with the map itself', async () => {
  const json = { version: 3, sources: ['file:///p/page.tsx'], names: [], mappings: 'AAEA' }
  const fetched = (async () => Response.json(json)) as unknown as typeof fetch
  const url = `${ORIGIN}/__nextjs_source-map?filename=x`
  expect(await mapPosition(url, 1, 1, undefined, fetched)).toEqual({
    source: 'file:///p/page.tsx',
    line: 3,
    column: 1,
  })
})

test('an element is where its file has it, not where Vite’s refresh code moved it', async () => {
  // The JSX's own line (4) is mapped; React was given line 23, 19 of them the plugin's.
  const map = { version: 3, sources: ['App.jsx'], names: [], mappings: 'AAGI' }
  const code = `jsxDEV("h1", {}, void 0, false, { lineNumber: 23,  columnNumber: 5 }, this)
//# sourceMappingURL=data:application/json;base64,${btoa(JSON.stringify(map))}`
  const fetched = (async () => new Response(code)) as unknown as typeof fetch
  const url = `${ORIGIN}/@fs/p/src/App.jsx`
  expect(await mapJsxPlace(url, 23, 5, undefined, fetched)).toMatchObject({ line: 4, column: 5 })
  expect(await mapJsxPlace(url, 24, 5, undefined, fetched)).toBeNull()
})

test.skipIf(process.platform !== 'darwin')('finds a server working in a folder', async () => {
  const root = project('a')
  const other = project('b')
  const script =
    "require('net').createServer().listen(0,'127.0.0.1',function(){console.log(this.address().port)})"
  const child = spawn('node', ['-e', script], { cwd: root })
  cleanups.push(() => child.kill())
  const port = await new Promise<number>((done) =>
    child.stdout.once('data', (chunk) => done(Number(String(chunk)))),
  )
  expect((await nodeListenersIn(root)).map((listener) => listener.port)).toEqual([port])
  expect(await nodeListenersIn(other)).toEqual([])
})

test('an app’s example-data server is what opens, not a design script that serves nothing', () => {
  const chosen = (design: string) =>
    chooseDevScript({ scripts: { dev: 'vite', design } }).script?.name
  expect(chosen('vite --config vite.design.config.js')).toBe('design')
  expect(chosen('DESIGN=1 next dev')).toBe('design')
  expect(chosen('vite build --config tokens.js')).toBe('dev')
  expect(chosen('style-dictionary build')).toBe('dev')
})
