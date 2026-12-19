import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServerApiClient } from '../shared/serverApi'
import { createWorkbenchApp, type WorkbenchApp } from './app'
import type { TokenStore } from './settings/localConfig'

const USER = { id: 'u1', username: 'admin', displayName: '管理员' }

function memoryTokenStore(initial: string | null = null): TokenStore & { value: string | null } {
  const store = {
    value: initial,
    get: () => store.value,
    set: (token: string | null) => {
      store.value = token
    },
  }
  return store
}

describe('workbench auth', () => {
  let base: string
  let dataDir: string
  let defaultRoot: string
  let apps: WorkbenchApp[]

  const openApp = (
    overrides: {
      tokenStore?: TokenStore
      serverClientFactory?: (opts: {
        baseUrl: string
        token: string | null
        onUnauthorized: () => void
      }) => ServerApiClient
    } = {},
  ): WorkbenchApp => {
    const app = createWorkbenchApp({
      dataDir,
      defaultProfileRoot: defaultRoot,
      ego: { listProfiles: async () => [] },
      profileBrowser: { openProfile: async () => {}, removeProfile: async () => {} },
      ...overrides,
    })
    apps.push(app)
    return app
  }

  function makeFactory() {
    const calls: Array<{ baseUrl: string; token: string | null }> = []
    const logout = vi.fn(async () => {})
    const factory = (opts: {
      baseUrl: string
      token: string | null
      onUnauthorized: () => void
    }): ServerApiClient => {
      calls.push({ baseUrl: opts.baseUrl, token: opts.token })
      const client = {
        login: async (input: { username: string; password: string }) => {
          if (input.username !== 'admin' || input.password !== 'pw') {
            throw new Error('用户名或密码错误')
          }
          return { token: 'tok-1', expiresAt: '2026-12-26T00:00:00.000Z', user: USER }
        },
        me: async () => {
          if (opts.token !== 'tok-1') {
            opts.onUnauthorized()
            throw new Error('未登录或登录已过期')
          }
          return USER
        },
        logout,
      }
      return client as unknown as ServerApiClient
    }
    return { factory, calls, logout }
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'wb-auth-'))
    dataDir = join(base, 'data')
    defaultRoot = join(base, 'ego-default')
    apps = []
  })

  afterEach(() => {
    for (const app of apps) {
      try {
        app.close()
      } catch {
        // already closed
      }
    }
    rmSync(base, { recursive: true, force: true })
  })

  it('starts logged out with default profile root', async () => {
    const app = openApp({ tokenStore: memoryTokenStore(), serverClientFactory: makeFactory().factory })
    expect(await app.auth.status()).toEqual({ serverUrl: '', loggedIn: false, user: null })
    expect(app.settings.getProfileRoot()).toBe(defaultRoot)
  })

  it('logs in, persists config/token, reports status and logs out', async () => {
    const tokens = memoryTokenStore()
    const { factory, calls, logout } = makeFactory()
    const app = openApp({ tokenStore: tokens, serverClientFactory: factory })

    const user = await app.auth.login({ serverUrl: ' http://srv:4321/ ', username: 'admin', password: 'pw' })
    expect(user).toEqual(USER)
    expect(calls.some((c) => c.baseUrl === 'http://srv:4321' && c.token === null)).toBe(true)
    expect(tokens.value).toBe('tok-1')
    const config = JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8'))
    expect(config).toEqual({ serverUrl: 'http://srv:4321', profileRoot: defaultRoot })

    const status = await app.auth.status()
    expect(status).toEqual({ serverUrl: 'http://srv:4321', loggedIn: true, user: USER })
    expect(calls.some((c) => c.token === 'tok-1')).toBe(true)

    await app.auth.logout()
    expect(logout).toHaveBeenCalledTimes(1)
    expect(tokens.value).toBeNull()
    expect(await app.auth.status()).toEqual({
      serverUrl: 'http://srv:4321',
      loggedIn: false,
      user: null,
    })
  })

  it('rejects wrong credentials and invalid server urls without saving state', async () => {
    const tokens = memoryTokenStore()
    const { factory, calls } = makeFactory()
    const app = openApp({ tokenStore: tokens, serverClientFactory: factory })

    await expect(
      app.auth.login({ serverUrl: 'http://srv', username: 'admin', password: 'bad' }),
    ).rejects.toThrow('用户名或密码错误')
    expect(tokens.value).toBeNull()
    expect(await app.auth.status()).toEqual({ serverUrl: '', loggedIn: false, user: null })

    await expect(
      app.auth.login({ serverUrl: 'ftp://srv', username: 'admin', password: 'pw' }),
    ).rejects.toThrow('服务端地址必须是 http:// 或 https:// 开头的有效网址')
    expect(calls.every((c) => c.baseUrl !== 'ftp://srv')).toBe(true)
  })

  it('persists profileRoot into config.json and preserves serverUrl', async () => {
    const tokens = memoryTokenStore()
    const { factory } = makeFactory()
    const app = openApp({ tokenStore: tokens, serverClientFactory: factory })
    await app.auth.login({ serverUrl: 'http://srv', username: 'admin', password: 'pw' })
    const otherRoot = join(base, 'custom-ego')
    app.settings.setProfileRoot(`  ${otherRoot}  `)
    expect(app.settings.getProfileRoot()).toBe(resolve(otherRoot))
    const config = JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8'))
    expect(config).toEqual({ serverUrl: 'http://srv', profileRoot: resolve(otherRoot) })

    app.close()
    const reopened = openApp({ tokenStore: memoryTokenStore(), serverClientFactory: factory })
    expect(reopened.settings.getProfileRoot()).toBe(resolve(otherRoot))
  })
})
