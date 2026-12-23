import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import * as ConfigProvider from 'effect/ConfigProvider'
import * as Effect from 'effect/Effect'
import * as Redacted from 'effect/Redacted'
import { firstSet, loadLocalEnv, parseEnv, stageFromArgv } from './env.ts'
import { required } from './secrets.ts'

describe('parseEnv', () => {
  it('reads comments, exports, and quotes', () => {
    const parsed = parseEnv(
      ['# comment', '', 'export APP_NAME=miniplan', 'EXAMPLE_TOKEN="keep me"', "QUOTED='x'"].join('\n'),
      '.env',
    )
    assert.equal(parsed.get('APP_NAME'), 'miniplan')
    assert.equal(parsed.get('EXAMPLE_TOKEN'), 'keep me')
    assert.equal(parsed.get('QUOTED'), 'x')
  })

  it('rejects a bad line without echoing the value', () => {
    assert.throws(
      () => parseEnv('EXAMPLE_TOKEN super-secret', '.env'),
      (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.match(error.message, /Invalid \.env line 1/)
        assert.equal(error.message.includes('super-secret'), false)
        return true
      },
    )
  })
})

describe('loadLocalEnv', () => {
  it('lets the repo root override infra/.env, and the shell override both', () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'miniplan-env-'))
    const infra = resolve(dir, 'infra')
    mkdirSync(infra)
    writeFileSync(resolve(dir, '.env'), 'FROM_ROOT=root\nFROM_SHELL=file\n')
    writeFileSync(resolve(infra, '.env'), 'FROM_ROOT=infra\nFROM_INFRA=infra\n')
    const previousShell = process.env.FROM_SHELL
    const previousRoot = process.env.FROM_ROOT
    const previousInfra = process.env.FROM_INFRA
    process.env.FROM_SHELL = 'shell'
    delete process.env.FROM_ROOT
    delete process.env.FROM_INFRA
    try {
      loadLocalEnv(infra)
      assert.equal(process.env.FROM_ROOT, 'root')
      assert.equal(process.env.FROM_INFRA, 'infra')
      assert.equal(process.env.FROM_SHELL, 'shell')
    } finally {
      restore('FROM_SHELL', previousShell)
      restore('FROM_ROOT', previousRoot)
      restore('FROM_INFRA', previousInfra)
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

function restore(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}

describe('stageFromArgv', () => {
  it('reads --stage and otherwise defaults to live', () => {
    assert.equal(stageFromArgv(['node', 'alchemy', '--stage', 'prod']), 'prod')
    assert.equal(stageFromArgv(['node', 'alchemy']), 'live')
  })
})

describe('names changed from POSTPLAN_ to MINIPLAN_', () => {
  it('firstSet takes the new name, then the old one, and skips a blank value', () => {
    const previous = [process.env.NEW_NAME, process.env.OLD_NAME] as const
    try {
      process.env.OLD_NAME = 'old'
      delete process.env.NEW_NAME
      assert.equal(firstSet('NEW_NAME', 'OLD_NAME'), 'old')
      process.env.NEW_NAME = ' '
      assert.equal(firstSet('NEW_NAME', 'OLD_NAME'), 'old')
      process.env.NEW_NAME = 'new'
      assert.equal(firstSet('NEW_NAME', 'OLD_NAME'), 'new')
    } finally {
      restore('NEW_NAME', previous[0])
      restore('OLD_NAME', previous[1])
    }
  })

  it('the cluster gets the Bootstrap Key from either name', () => {
    const read = (env: Record<string, string>) =>
      Effect.runSync(
        required('MINIPLAN_BOOTSTRAP_API_KEY', 'POSTPLAN_BOOTSTRAP_API_KEY').pipe(
          Effect.map(Redacted.value),
          Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
        ),
      )
    assert.equal(read({ POSTPLAN_BOOTSTRAP_API_KEY: 'old' }), 'old')
    assert.equal(read({ MINIPLAN_BOOTSTRAP_API_KEY: '', POSTPLAN_BOOTSTRAP_API_KEY: 'old' }), 'old')
    assert.equal(read({ MINIPLAN_BOOTSTRAP_API_KEY: 'new', POSTPLAN_BOOTSTRAP_API_KEY: 'old' }), 'new')
    assert.throws(() => read({}), /MINIPLAN_BOOTSTRAP_API_KEY is missing/)
  })
})

describe('gen-env', () => {
  const generate = (before: string | undefined) => {
    const dir = mkdtempSync(resolve(tmpdir(), 'miniplan-gen-env-'))
    try {
      mkdirSync(resolve(dir, 'scripts'))
      copyFileSync(resolve(import.meta.dirname, '../scripts/gen-env.mjs'), resolve(dir, 'scripts/gen-env.mjs'))
      const file = resolve(dir, '.env')
      if (before !== undefined) writeFileSync(file, before)
      execFileSync(process.execPath, [resolve(dir, 'scripts/gen-env.mjs')], { stdio: 'pipe' })
      assert.ok(existsSync(file))
      return parseEnv(readFileSync(file, 'utf8'), '.env')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it('makes a Bootstrap Key under the new name for a fresh clone', () => {
    const env = generate(undefined)
    assert.match(env.get('MINIPLAN_BOOTSTRAP_API_KEY') ?? '', /^MP_[\w-]{43}$/)
    assert.equal(env.has('POSTPLAN_BOOTSTRAP_API_KEY'), false)
  })

  it('keeps a Bootstrap Key saved under the old name instead of making a second one', () => {
    for (const blank of ['', 'MINIPLAN_BOOTSTRAP_API_KEY=\n']) {
      const env = generate(`${blank}POSTPLAN_BOOTSTRAP_API_KEY=MP_mine\n`)
      assert.equal(env.get('POSTPLAN_BOOTSTRAP_API_KEY'), 'MP_mine')
      assert.equal(env.get('MINIPLAN_BOOTSTRAP_API_KEY') ?? '', '')
      assert.ok(env.get('POSTGRES_PASSWORD'))
    }
  })

  it('makes a new one when the old name is there but blank', () => {
    assert.match(generate('POSTPLAN_BOOTSTRAP_API_KEY=\n').get('MINIPLAN_BOOTSTRAP_API_KEY') ?? '', /^MP_/)
  })
})
