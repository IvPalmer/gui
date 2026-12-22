import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { elementAt, findInSources, findXcodeProject } from '../src/main/native-ios'
import { detectProject } from '../src/main/project'
import type { ViewPoint } from '../src/shared/coords'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function folder(files: Record<string, string>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'gui-native-')))
  roots.push(root)
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  return root
}

const at = (x: number, y: number) => ({ x, y }) as ViewPoint
const node = (
  type: string,
  label: string,
  x: number,
  y: number,
  width: number,
  height: number,
) => ({
  AXUniqueId: null,
  AXLabel: label,
  AXValue: null,
  type,
  frame: { x, y, width, height },
  children: [],
})

describe('a native iOS project', () => {
  test('is an Xcode project with no web app, run by Gui’s native dev server', async () => {
    const root = folder({ 'App.xcodeproj/project.pbxproj': '' })
    expect(await findXcodeProject(root)).toBe('App.xcodeproj')
    const { project } = await detectProject(root)
    expect(project.native).toEqual({ project: 'App.xcodeproj', desktop: false })
    expect(project.devCommand).toContain('gui-native-dev.mjs')
    expect(project.devCommand).toContain("--project 'App.xcodeproj'")
  })

  test('a workspace wins over the project inside it', async () => {
    const root = folder({
      'App.xcodeproj/project.pbxproj': '',
      'App.xcworkspace/contents.xcworkspacedata': '',
    })
    expect(await findXcodeProject(root)).toBe('App.xcworkspace')
  })

  test('a web app beside an Xcode project stays a web app', async () => {
    const root = folder({
      'package.json': JSON.stringify({ scripts: { dev: 'vite' } }),
      'ios/App.xcodeproj/project.pbxproj': '',
      'App.xcodeproj/project.pbxproj': '',
    })
    const { project } = await detectProject(root)
    expect(project.native).toBeNull()
    expect(project.devCommand).toBe('npm run dev')
  })
})

describe('the view under a pick', () => {
  const screen = [
    {
      ...node('Application', 'App', 0, 0, 402, 874),
      children: [
        node('Button', 'Find', 20, 66, 36, 36),
        node('StaticText', 'Tasks', 14, 130, 58, 28),
        node('StaticText', 'Progress, next actions and evidence', 14, 161, 204, 14),
        node('RadioButton', 'Sessions', 93, 795, 78, 54),
      ],
    },
  ]

  test('is the smallest element there that says something', () => {
    expect(elementAt(screen, at(38, 84))?.label).toBe('Find')
    expect(elementAt(screen, at(100, 168))?.label).toBe('Progress, next actions and evidence')
    expect(elementAt(screen, at(300, 400))).toBeNull()
  })
})

describe('where the project writes a view', () => {
  const files = [
    {
      path: '/p/Sources/TasksPage.swift',
      text: [
        'struct TasksPage: View {',
        '  var body: some View {',
        '    PageHead(title: "Tasks", summary: "Progress, next actions and evidence")',
        '    Text("Could not refresh tasks: " + problem)',
        '    Text("\\(count) running")',
        '  }',
        '}',
      ].join('\n'),
    },
    {
      path: '/p/Sources/Rail.swift',
      text: 'enum Tab {\n  var title: String {\n    switch self {\n    case .tasks: return "Tasks"\n    case .sessions: return "Sessions"\n    }\n  }\n}',
    },
    { path: '/p/Tests/Fixture.swift', text: 'let sample = Text("Sessions")' },
  ]

  test('finds the literal, by its line and column', () => {
    const found = findInSources(files, '/p', ['Progress, next actions and evidence'])
    expect(found).toMatchObject({ file: 'Sources/TasksPage.swift', line: 3, exact: true })
  })

  test('tells a shared word apart by the text around it', () => {
    const page = findInSources(files, '/p', ['Tasks'], ['Progress, next actions and evidence'])
    expect(page?.file).toBe('Sources/TasksPage.swift')
    const rail = findInSources(files, '/p', ['Tasks'], ['Sessions'])
    expect(rail?.file).toBe('Sources/Rail.swift')
  })

  test('matches text the code builds, as a lead to check', () => {
    const added = findInSources(files, '/p', ['Could not refresh tasks: offline'])
    expect(added).toMatchObject({ line: 4, exact: false })
    const interpolated = findInSources(files, '/p', ['3 running'])
    expect(interpolated).toMatchObject({ line: 5, exact: false })
  })

  test('passes over tests and fixtures for the app’s own code', () => {
    expect(findInSources(files, '/p', ['Sessions'])?.file).toBe('Sources/Rail.swift')
  })
})
