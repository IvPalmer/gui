import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  chooseDevScript,
  detectProject,
  servesProduction,
  startFramework,
  startsExpo,
  stripJsonComments,
} from '../src/main/project'
import type { ProjectInfo } from '../src/shared/types'

const roots: string[] = []

/** A throwaway project from `files` (path → contents; objects are written as JSON). */
function project(files: Record<string, unknown>) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'gui-detect-'))
  roots.push(root)
  for (const [path, contents] of Object.entries(files)) {
    const file = join(root, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, typeof contents === 'string' ? contents : JSON.stringify(contents))
  }
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('choosing the dev script', () => {
  test('dev comes before start', () => {
    const { script } = chooseDevScript({ scripts: { start: 'node server.js', dev: 'vite' } })
    expect(script).toEqual({ name: 'dev', body: 'vite' })
  })

  test("a web app's own dev script stands in for a missing dev", () => {
    const pkg = { scripts: { 'dev:api': 'tsx api.ts', 'dev:web': 'vite', start: 'node .' } }
    expect(chooseDevScript(pkg).script?.name).toBe('dev:web')
    expect(chooseDevScript({ scripts: { 'web:dev': 'vite' } }).script?.name).toBe('web:dev')
    expect(chooseDevScript({ scripts: { 'dev:frontend': 'vite' } }).script?.name).toBe(
      'dev:frontend',
    )
    // A backend's own script isn't the app.
    expect(chooseDevScript({ scripts: { 'dev:api': 'tsx api.ts' } }).script).toBeNull()
  })

  test('start runs when it starts a server, not when it serves a build', () => {
    const express = { scripts: { start: 'node server.js' }, dependencies: { express: '5' } }
    expect(chooseDevScript(express).script?.name).toBe('start')

    const next = {
      scripts: { start: 'next start', build: 'next build' },
      dependencies: { next: '16' },
    }
    expect(chooseDevScript(next)).toEqual({ script: null, production: 'start' })

    const cra = { scripts: { start: 'react-scripts start' } }
    expect(chooseDevScript(cra).script?.name).toBe('start')

    // A production start, but a serve script that is a dev server.
    const vue = { scripts: { start: 'serve -s dist', serve: 'vue-cli-service serve' } }
    expect(chooseDevScript(vue)).toEqual({
      script: { name: 'serve', body: 'vue-cli-service serve' },
      production: null,
    })
  })

  test('production servers', () => {
    const framework = { dependencies: { nuxt: '4' } }
    for (const script of [
      'next start',
      'next start -p 4000',
      'npx next start',
      'NODE_ENV=production next start',
      'nuxt preview',
      'nuxi start',
      'astro preview',
      'vite preview --port 4173',
      'svelte-kit preview',
      'remix-serve ./build/server/index.js',
      'react-router-serve ./build/server/index.js',
      'serve -s build',
      'gatsby serve',
      'docusaurus serve',
    ]) {
      expect([script, servesProduction(script)]).toEqual([script, true])
    }
    expect(servesProduction('node .output/server/index.mjs', framework)).toBe(true)
    expect(servesProduction('node build', { dependencies: { '@sveltejs/kit': '2' } })).toBe(true)

    for (const script of [
      'next dev',
      'next',
      'vite',
      'astro dev',
      'nuxt dev',
      'node server.js',
      'remix vite:dev',
      'react-router dev',
      'node --watch index.js',
    ]) {
      expect([script, servesProduction(script)]).toEqual([script, false])
    }
    // Node running a build without a web framework is someone's own server.
    expect(servesProduction('node dist/index.js', { dependencies: { express: '5' } })).toBe(false)
  })
})

describe('detecting a project', () => {
  test('a single app runs its dev script', async () => {
    const root = project({ 'package.json': { name: 'site', scripts: { dev: 'vite' } } })
    const { project: info, apps, choosing } = await detectProject(root)
    expect(info.devCommand).toBe('npm run dev')
    expect(info.devScript).toBe('vite')
    expect(info.productionScript).toBeNull()
    expect(apps).toEqual([])
    expect(choosing).toBe(false)
  })

  test('the package manager comes from packageManager, else the lockfile', async () => {
    const declared = project({
      'package.json': { packageManager: 'pnpm@9.0.0', scripts: { dev: 'vite' } },
      'yarn.lock': '',
    })
    expect((await detectProject(declared)).project.devCommand).toBe('pnpm run dev')
    const locked = project({ 'package.json': { scripts: { dev: 'vite' } }, 'bun.lock': '' })
    expect((await detectProject(locked)).project.devCommand).toBe('bun run dev')
  })

  test('only a production start: nothing runs, and it says which script it passed over', async () => {
    const root = project({
      'package.json': {
        scripts: { build: 'next build', start: 'next start' },
        dependencies: { next: '16' },
      },
    })
    const { project: info } = await detectProject(root)
    expect(info.devCommand).toBeNull()
    expect(info.productionScript).toBe('start')
  })

  test('a monorepo with one app runs it in its folder', async () => {
    const root = project({
      'package.json': { workspaces: ['apps/*', 'packages/*'], scripts: { dev: 'turbo dev' } },
      'apps/web/package.json': {
        name: 'web',
        scripts: { dev: 'next dev' },
        dependencies: { next: '16' },
      },
      'packages/ui/package.json': {
        name: 'ui',
        main: 'index.js',
        scripts: { dev: 'tsup --watch' },
      },
    })
    const { project: info, apps, choosing } = await detectProject(root)
    expect(choosing).toBe(false)
    expect(apps).toEqual([{ dir: 'apps/web', name: 'web' }])
    expect(info.appDir).toBe('apps/web')
    expect(info.devCommand).toBe('npm run dev')
  })

  test('a monorepo app with only dev:web is found', async () => {
    const root = project({
      'package.json': { workspaces: ['apps/*'] },
      'apps/web/package.json': {
        name: 'web',
        scripts: { 'dev:web': 'vite' },
        devDependencies: { vite: '7' },
      },
    })
    const { project: info } = await detectProject(root)
    expect(info.appDir).toBe('apps/web')
    expect(info.devCommand).toBe('npm run dev:web')
  })

  const expoApp = (more: object) => ({ name: 'mobile', dependencies: { expo: '58' }, ...more })
  const detect = async (files: Record<string, unknown>, app: string | null = null) =>
    (await detectProject(project(files), app)).project

  test('an Expo app is one whose dev script, the one that would run, runs Expo', async () => {
    const main = 'expo-router/entry'
    const native = { ios: 'expo run:ios', web: 'expo start --web', build: 'expo export' }
    for (const [more, is] of [
      [{ scripts: { start: 'expo start' } }, true],
      [{ scripts: { start: 'expo' } }, true],
      [{ scripts: { start: 'expo start --ios' } }, true],
      [{ scripts: { dev: 'expo run:ios' } }, true],
      [{ scripts: { dev: './node_modules/.bin/expo start' } }, true],
      [{ scripts: { dev: 'node --inspect node_modules/.bin/expo start' } }, true],
      [{ scripts: { dev: 'APP_VARIANT=development expo start' } }, true],
      [{ scripts: { dev: 'NODE_OPTIONS="--a --b; c" expo start' } }, true],
      [{ scripts: { dev: 'env A=1 npx --yes expo@latest start' } }, true],
      [{ scripts: { dev: 'cross-env A=1 bunx --bun expo start' } }, true],
      [{ scripts: { dev: 'npm run codegen && dotenvx run -f .env -- expo start' } }, true],
      [{ scripts: { dev: 'dotenv -e .env -- pnpm exec expo start' } }, true],
      [{ scripts: { dev: 'doppler run -- yarn expo start' } }, true],
      [{ main }, true],
      [{ main: 'node_modules/expo/AppEntry.js', scripts: native }, true],
      [{ main, scripts: { ...native, start: 'next start', dev: ' ' } }, true],
      // Its own app is another's.
      [{ main, scripts: { ...native, start: 'next dev' } }, false],
      [{ main, scripts: { ...native, start: 'vite' } }, false],
      [{ main, scripts: { ...native, start: 'react-scripts start' } }, false],
      [{ main, scripts: { ...native, dev: './node_modules/.bin/next dev' } }, false],
      [{ main, scripts: { ...native, dev: 'bun run dev:web', 'dev:web': 'vite' } }, false],
      [{ main, scripts: { ...native, dev: 'one dev' } }, false],
      [{ main, scripts: { ...native, dev: 'tauri dev' } }, false],
      [{ main, scripts: { ...native, dev: 'storybook dev' } }, false],
      [{ main, scripts: { ...native, dev: 'node server.js' } }, false],
      [{ main, scripts: { ...native, start: 'react-native start' } }, false],
      [{ main, scripts: { 'dev:web': 'vite', start: 'expo start' } }, false],
      [{ scripts: { dev: 'next dev', native: 'expo start' } }, false],
      [{ scripts: { dev: 'expo export && node server.js' } }, false],
      [{ scripts: { dev: 'node expo.js start' } }, false],
      [{ scripts: { dev: 'echo expo start' } }, false],
      // Only uses Expo's packages: a library, a monorepo's root.
      [{ main: 'index.js' }, false],
      [{ main: 'index.js', scripts: { dev: 'tsup --watch' } }, false],
      [{ main, scripts: { dev: 'turbo dev', mobile: 'expo start' } }, false],
      [{ scripts: { start: 'pnpm --filter mobile expo start' } }, false],
      [
        { dependencies: {}, devDependencies: { expo: '58' }, scripts: { start: 'expo start' } },
        false,
      ],
      [{ dependencies: { 'expo-server-sdk': '3' }, scripts: { start: 'node .' } }, false],
    ] as const)
      expect([more, !!(await detect({ 'package.json': expoApp(more) })).expo]).toEqual([more, is])
  })

  test('a script whose wrappers go on and on is no Expo app, and is read in a moment', async () => {
    const app = expoApp({ scripts: { dev: `${'env '.repeat(60_000)}expo start` } })
    expect((await detect({ 'package.json': app })).expo).toBeNull()
  })

  test('an Expo app’s own start script runs, told its host and port where it names none', async () => {
    const others = { codegen: 'graphql-codegen && node open.js', prestart: 'true' }
    const start = async (script: string, lockfile = 'package-lock.json', scripts = {}) => {
      const app = expoApp({ scripts: { ...others, ...scripts, start: script } })
      const { devCommand, devScript, expo } = await detect({ 'package.json': app, [lockfile]: '' })
      // The script as it is, or Gui's own command, is what the user agrees to.
      expect(devScript).toBe(devCommand?.includes('expo start') ? devCommand : script)
      // As the dev server puts it together.
      return expo?.portArg ? `${devCommand}${expo.portArg} N` : `${devCommand} at ${expo?.port}`
    }
    for (const script of [
      'expo start',
      'APP_VARIANT=development expo start --clear',
      'npm run codegen && dotenvx run -- expo start',
      'doppler run -- expo start --dev-client',
    ]) {
      expect(await start(script)).toBe('npm run start -- --localhost --port N')
      expect(await start(script, 'bun.lock')).toBe('bun run start --localhost --port N')
      expect(await start(script, 'pnpm-lock.yaml')).toBe('pnpm run start --localhost --port N')
      expect(await start(script, 'yarn.lock')).toBe('yarn run start --localhost --port N')
    }
    for (const host of ['--localhost', '--lan', '--tunnel', '--offline', '--host lan', '-m lan']) {
      expect(await start(`expo start ${host}`)).toBe('npm run start -- --port N')
      expect(await start(`expo start ${host}`, 'bun.lock')).toBe('bun run start --port N')
    }
    expect(await start('expo start --lan --port=8090')).toBe('npm run start at 8090')
    for (const port of ['--port 8090', '--port=8090', '-p 8090'])
      expect(await start(`expo start ${port} -c`)).toBe('npm run start -- --localhost at 8090')
    expect(await start('expo start --port 99999')).toBe('npm run start -- --localhost --port N')

    // What it runs before is looked at too.
    for (const script of [
      'npm run codegen && expo start',
      'npm run --silent codegen -- --force && expo start',
      'yarn codegen && yarn expo start',
      'pnpm install && pnpm run codegen && pnpm exec expo start',
      'bun scripts/types.ts && bun codegen && expo start',
      'node pre.js; sh -c "npm run codegen" && expo start',
    ])
      expect([script, await start(script)]).toEqual([
        script,
        'npm run start -- --localhost --port N',
      ])
    const native = {
      ios: 'expo run:ios',
      sim: 'open -a Simulator',
      deep: 'npm run codegen',
      both: 'run-p ios',
      hooked: 'true',
      posthooked: 'osascript x',
      native: 'npx react-native run-ios',
      go: 'expo start --ios',
      'go:i': 'expo start -i',
    }
    for (const script of [
      'open -a Simulator && expo start',
      '/usr/bin/open -a Simulator; expo start',
      'nohup open x & expo start',
      '(sleep 5; open x) & expo start',
      'sh -c "sleep 5; open x" && expo start',
      'npm run ios & expo start',
      'npm run sim && expo start',
      'time npm run sim && expo start',
      'if true; then npm run sim; fi; expo start',
      'npm run both && expo start',
      'node --run ios & expo start',
      'yarn ios & expo start',
      'yarn run -s ios & expo start',
      'pnpm native & expo start',
      'bun run go & expo start',
      'cross-env A=1 bun go:i & expo start',
      'npm run hooked && expo start',
      'npm run deep && expo start',
      'npm run missing && expo start',
      'yarn missing && expo start',
      'npm run codegen --prefix ../other && expo start',
      'npm run codegen -- --ios && expo start',
      'yarn codegen -i && expo start',
      'npx react-native run-ios & expo start',
    ])
      expect([script, await start(script, undefined, native)]).toEqual([
        script,
        'npx expo start --localhost --port N',
      ])
    const opened = 'npx expo start --localhost --port N'
    expect(await start('expo start', undefined, { prestart: 'open -a Simulator' })).toBe(opened)
    expect(await start('expo start', undefined, { poststart: 'npm run ios' })).toBe(opened)

    // What opens something, or wouldn't pass Gui's arguments on, isn't run.
    for (const script of [
      ...['--ios', '-i', '--android', '-a', '--web', '-w', '-ci', '"--ios"', '$FLAGS', '`f`'].map(
        (flag) => `A=1 expo start ${flag}`,
      ),
      'expo run:ios',
      'expo run:ios && expo start',
      'expo start --web & expo start',
      'expo start & node api.js',
      'expo start &',
      'expo start | tee log',
      'expo start > log',
      'expo start # dev',
      'expo start --',
    ]) {
      const command = 'npx expo start --localhost --port N'
      expect([script, await start(script)]).toEqual([script, command])
    }
    expect(await start('expo start -i', 'bun.lock')).toBe('bunx expo start --localhost --port N')
    expect(await start('expo start -i', 'pnpm-lock.yaml')).toBe(
      'pnpm exec expo start --localhost --port N',
    )
    expect(await start('expo start -i', 'yarn.lock')).toBe('yarn expo start --localhost --port N')
    expect(
      (await detect({ 'package.json': expoApp({ main: 'expo-router/entry' }) })).devCommand,
    ).toBe('npx expo start --localhost')
  })

  test('a monorepo’s web app opens as if its Expo app weren’t there, which is offered', async () => {
    const root = project({
      'package.json': {
        packageManager: 'pnpm@9.0.0',
        workspaces: ['apps/*'],
        devDependencies: { turbo: '2' },
      },
      'turbo.json': { tasks: { dev: {}, start: {} } },
      'apps/web/package.json': {
        name: 'web',
        scripts: { dev: 'next dev' },
        dependencies: { next: '16' },
      },
      'apps/mobile/package.json': expoApp({
        main: 'expo-router/entry',
        scripts: { start: 'expo start' },
      }),
    })
    const { project: web, apps, choosing } = await detectProject(root)
    expect(choosing).toBe(false)
    expect(web).toMatchObject({ appDir: 'apps/web', expo: null })
    expect(apps.map((app) => app.dir)).toEqual(['apps/mobile', 'apps/web'])
    const mobile = (await detectProject(root, 'apps/mobile')).project
    expect(mobile).toMatchObject({
      devCommand: 'pnpm run start --localhost',
      appDir: 'apps/mobile',
      expo: { port: null, portArg: ' --port' },
    })
  })

  test('an Expo app is no reason to ask which app to run, and runs where nothing else would', async () => {
    const root = { workspaces: ['apps/*'] }
    const web = { name: 'web', scripts: { dev: 'vite' }, devDependencies: { vite: '7' } }
    const api = { name: 'api', scripts: { dev: 'node server.js' } }
    const ui = { name: 'ui', main: 'a.js', scripts: { dev: 'tsup --watch' } }
    const bare = expoApp({ main: 'expo-router/entry' })
    const mobile = expoApp({ main: 'expo-router/entry', scripts: { start: 'expo start' } })
    const plain = expoApp({ scripts: { start: 'expo start' } })
    const opens = async (apps: Record<string, object>, pkg: object = root) => {
      const files = Object.entries(apps).map(([dir, app]) => [`apps/${dir}/package.json`, app])
      const found = await detectProject(
        project({ 'package.json': pkg, ...Object.fromEntries(files) }),
      )
      const offered = found.apps.map((app) => app.dir.replace('apps/', '')).join(' ')
      return `${found.choosing ? 'asks' : (found.project.appDir ?? '.')} of ${offered}`
    }
    for (const app of [mobile, bare, plain])
      expect(await opens({ web, app })).toBe('apps/web of app web')
    expect(await opens({ api, mobile })).toBe('apps/api of api mobile')
    expect(await opens({ bare }, { ...root, scripts: { dev: 'vite' } })).toBe('. of . bare')
    expect(await opens({ web }, { ...root, ...bare })).toBe('apps/web of . web')
    // Nothing else there is an app.
    expect(await opens({ bare })).toBe('apps/bare of bare')
    expect(await opens({ mobile, ui })).toBe('apps/mobile of mobile')
    expect(await opens({ bare, ui })).toBe('apps/bare of bare')
    // It asked before, too.
    expect(await opens({ api, plain })).toBe('asks of api plain')
    expect(await opens({ web, two: web, mobile })).toBe('asks of mobile two web')
  })

  test('a start command set in Gui is an Expo app’s when it starts Expo’s server itself', () => {
    for (const [command, is] of [
      ['expo start', true],
      ['A=1 npx expo start --clear --port 8090', true],
      ['npm run codegen && dotenvx run -- expo start', true],
      ['npx expo start --web', false],
      ['npx expo start -w', false],
      ['npm run storybook', false],
      ['npm run start', false],
      ['expo run:ios', false],
      ['expo export && npx serve dist', false],
    ] as const)
      expect([command, startsExpo(command)]).toEqual([command, is])
  })

  test('a Turborepo app runs through turbo, so its dependsOn builds run first', async () => {
    const files = {
      'package.json': {
        packageManager: 'pnpm@9.0.0',
        devDependencies: { turbo: '^2.5.0' },
        scripts: { dev: 'turbo run dev' },
      },
      'pnpm-workspace.yaml': 'packages:\n  - apps/*\n',
      // Comments and trailing commas, as turbo.json allows.
      'turbo.json':
        '{\n  // tasks\n  "tasks": {\n    "dev": { "dependsOn": ["^build"], "persistent": true, },\n    "build": {},\n  },\n}\n',
      'apps/web/package.json': {
        name: '@acme/web',
        scripts: { dev: 'next dev' },
        dependencies: { next: '16' },
      },
    }
    const { project: info } = await detectProject(project(files))
    expect(info.appDir).toBe('apps/web')
    expect(info.devCommand).toBe('pnpm exec turbo run dev --filter=@acme/web')
    expect(info.devScript).toBe('next dev')

    // A task turbo.json doesn't define runs as the package's own script.
    const other = { ...files, 'turbo.json': '{ "tasks": { "build": {} } }' }
    expect((await detectProject(project(other))).project.devCommand).toBe('pnpm run dev')

    // Turbo 2 won't run without a declared package manager.
    const undeclared = {
      ...files,
      'package.json': { devDependencies: { turbo: '^2.5.0' }, workspaces: ['apps/*'] },
    }
    expect((await detectProject(project(undeclared))).project.devCommand).toBe('npm run dev')
  })

  test('several apps: nothing runs until one is picked, and the pick is kept', async () => {
    const root = project({
      'package.json': { workspaces: ['apps/*'] },
      'apps/docs/package.json': {
        name: 'docs',
        scripts: { dev: 'astro dev' },
        dependencies: { astro: '5' },
      },
      'apps/web/package.json': {
        name: 'web',
        scripts: { dev: 'vite' },
        dependencies: { vite: '7' },
      },
    })
    const asking = await detectProject(root)
    expect(asking.choosing).toBe(true)
    expect(asking.project.devCommand).toBeNull()
    const picked = await detectProject(root, 'apps/docs')
    expect(picked.choosing).toBe(false)
    expect(picked.project.appDir).toBe('apps/docs')
  })
})

describe('turbo.json comments', () => {
  test('strips comments and trailing commas, leaving strings alone', () => {
    const text = '{ "a": "x // not a comment", /* gone */ "b": [1, 2,], // end\n "c": "/*kept*/", }'
    expect(JSON.parse(stripJsonComments(text))).toEqual({
      a: 'x // not a comment',
      b: [1, 2],
      c: '/*kept*/',
    })
  })
})

describe('the framework usage data names', () => {
  const project = (devScript: string | null): ProjectInfo => ({
    root: '/p',
    name: 'p',
    packageManager: 'npm',
    devCommand: devScript ? 'npm run dev' : null,
    devScript,
    appDir: null,
    custom: null,
    productionScript: null,
    expo: null,
    native: null,
  })

  test('the dev server command its start script runs', () => {
    expect(startFramework(project('next dev --turbopack'), false)).toBe('next')
    expect(startFramework(project('vite dev --port 3000'), false)).toBe('vite')
    expect(startFramework(project('NODE_ENV=development astro dev'), false)).toBe('astro')
    expect(startFramework(project('nuxi dev'), false)).toBe('nuxt')
    expect(startFramework(project('ng serve'), false)).toBe('angular')
    expect(startFramework(project('webpack-dev-server --mode development'), false)).toBe('webpack')
    expect(startFramework(project('expo start'), false)).toBe('expo')
    expect(startFramework(project('npx expo start --localhost'), false)).toBe('expo')
    expect(startFramework(project('APP_VARIANT=dev expo start --clear'), false)).toBe('expo')
    expect(
      startFramework(project('bun run build:css && ./node_modules/.bin/next dev'), false),
    ).toBe('next')
  })

  test('other for a command it does not know, none with nothing to start, unknown while choosing', () => {
    expect(startFramework(project('python manage.py runserver'), false)).toBe('other')
    expect(startFramework(project('node server.js'), false)).toBe('other')
    expect(startFramework(project('expo export'), false)).toBe('other')
    expect(startFramework(project(null), false)).toBe('none')
    expect(startFramework(project(null), true)).toBe('unknown')
  })
})
