import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// @ts-expect-error The dev server is plain JavaScript, run by Gui's Node as it is.
import { onlyInsideFunctions, shellWords } from '../bin/gui-native-mac.mjs'
import { detectProject } from '../src/main/project'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const view = `struct Row: View {
  let title: String
  @State private var open = false

  var body: some View {
    let size = 12
    VStack(spacing: 4) {
      Text(title)
    }
  }

  private func tap() {
    open.toggle()
  }
}
`

describe('a saved Swift file', () => {
  const hot = (from: string, to: string) => {
    expect(view).toContain(from)
    return onlyInsideFunctions(view, view.replace(from, to))
  }

  test('loads into the running app when only the insides of functions changed', () => {
    expect(hot('spacing: 4', 'spacing: 8')).toBe(true)
    expect(hot('      Text(title)\n', '      Text(title)\n      Image(systemName: "star")\n')).toBe(
      true,
    )
    expect(hot('let size = 12', 'let size = 14')).toBe(true)
    expect(hot('open.toggle()', 'open = true')).toBe(true)
  })

  test('is built when a type’s own declarations changed', () => {
    expect(hot('  let title: String\n', '  let title: String\n  let note: String\n')).toBe(false)
    expect(hot('open = false\n', 'open = true\n')).toBe(false)
    expect(hot('private func tap()', 'private func tap(_ n: Int)')).toBe(false)
    expect(hot('struct Row: View', 'struct Row: View, Equatable')).toBe(false)
    expect(onlyInsideFunctions(view, `${view}\nlet more = 1\n`)).toBe(false)
  })
})

test('reads the compiler command as the shell would', () => {
  expect(shellWords(`/a\\ b/swiftc -o "x y" 'p "q"' @/l\\=1 ""`)).toEqual([
    '/a b/swiftc',
    '-o',
    'x y',
    'p "q"',
    '@/l=1',
    '',
  ])
})

test('an app that draws without a window opens on the page, not on a phone', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'gui-native-mac-')))
  roots.push(root)
  mkdirSync(join(root, 'App.xcodeproj'))
  writeFileSync(join(root, 'App.xcodeproj/project.pbxproj'), '')
  mkdirSync(join(root, 'Sources'))
  writeFileSync(join(root, 'Sources/Host.swift'), 'let port = env["GUI_DESIGN_PORT"]')
  const { project } = await detectProject(root)
  expect(project.native).toEqual({ project: 'App.xcodeproj', desktop: true })
})
