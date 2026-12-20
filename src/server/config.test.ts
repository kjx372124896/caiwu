import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadEnvFile, loadServerConfig, requireDatabaseUrl, testDatabaseUrl } from './config'

describe('loadServerConfig', () => {
  it('applies defaults for optional variables', () => {
    const config = loadServerConfig({
      WB_DATABASE_URL: 'postgres://u:p@localhost:5433/db',
    })
    expect(config).toEqual({
      host: '0.0.0.0',
      port: 4321,
      databaseUrl: 'postgres://u:p@localhost:5433/db',
      dataDir: expect.stringMatching(/[\\/]data$/),
      sessionTtlDays: undefined,
      adminUsername: undefined,
      adminPassword: undefined,
    })
  })

  it('reads all variables from env', () => {
    const config = loadServerConfig({
      WB_SERVER_HOST: '127.0.0.1',
      WB_SERVER_PORT: '5000',
      WB_DATABASE_URL: 'postgres://u:p@localhost:5433/db',
      WB_DATA_DIR: 'D:\\wb-server-data',
      WB_SESSION_TTL_DAYS: '14',
      WB_ADMIN_USERNAME: 'admin',
      WB_ADMIN_PASSWORD: 'secret',
    })
    expect(config).toEqual({
      host: '127.0.0.1',
      port: 5000,
      databaseUrl: 'postgres://u:p@localhost:5433/db',
      dataDir: 'D:\\wb-server-data',
      sessionTtlDays: 14,
      adminUsername: 'admin',
      adminPassword: 'secret',
    })
  })

  it('treats empty admin variables as unset', () => {
    const config = loadServerConfig({
      WB_DATABASE_URL: 'postgres://u:p@localhost:5433/db',
      WB_ADMIN_USERNAME: '',
      WB_ADMIN_PASSWORD: '',
    })
    expect(config.adminUsername).toBeUndefined()
    expect(config.adminPassword).toBeUndefined()
  })

  it('requires WB_DATABASE_URL and points to .env', () => {
    expect(() => loadServerConfig({})).toThrow(/WB_DATABASE_URL.*\.env/)
  })

  it('rejects invalid WB_SERVER_PORT', () => {
    expect(() =>
      loadServerConfig({ WB_DATABASE_URL: 'postgres://u:p@localhost:5433/db', WB_SERVER_PORT: 'abc' }),
    ).toThrow(/WB_SERVER_PORT/)
    expect(() =>
      loadServerConfig({ WB_DATABASE_URL: 'postgres://u:p@localhost:5433/db', WB_SERVER_PORT: '0' }),
    ).toThrow(/WB_SERVER_PORT/)
  })

  it('rejects invalid WB_SESSION_TTL_DAYS', () => {
    expect(() =>
      loadServerConfig({ WB_DATABASE_URL: 'postgres://u:p@localhost:5433/db', WB_SESSION_TTL_DAYS: 'x' }),
    ).toThrow(/WB_SESSION_TTL_DAYS/)
    expect(() =>
      loadServerConfig({ WB_DATABASE_URL: 'postgres://u:p@localhost:5433/db', WB_SESSION_TTL_DAYS: '-1' }),
    ).toThrow(/WB_SESSION_TTL_DAYS/)
  })
})

describe('requireDatabaseUrl', () => {
  it('returns configured url', () => {
    expect(requireDatabaseUrl({ WB_DATABASE_URL: 'postgres://x' })).toBe('postgres://x')
  })

  it('throws when missing', () => {
    expect(() => requireDatabaseUrl({})).toThrow(/WB_DATABASE_URL/)
  })
})

describe('testDatabaseUrl', () => {
  it('defaults to the local test database', () => {
    expect(testDatabaseUrl({})).toBe('postgres://workbench:workbench@localhost:5433/workbench_test')
  })

  it('uses WB_TEST_DATABASE_URL when set', () => {
    expect(testDatabaseUrl({ WB_TEST_DATABASE_URL: 'postgres://other' })).toBe('postgres://other')
  })
})

describe('loadEnvFile', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('ignores a missing file', () => {
    expect(() => loadEnvFile(join(tmpdir(), 'wb-no-such-env-file'))).not.toThrow()
  })

  it('loads variables without overriding existing ones', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wb-env-'))
    dirs.push(dir)
    const file = join(dir, '.env')
    writeFileSync(file, 'WB_CONFIG_TEST_LOADED=from-file\n')
    process.env.WB_CONFIG_TEST_LOADED = 'from-env'
    try {
      loadEnvFile(file)
      expect(process.env.WB_CONFIG_TEST_LOADED).toBe('from-env')
    } finally {
      delete process.env.WB_CONFIG_TEST_LOADED
    }
  })
})
