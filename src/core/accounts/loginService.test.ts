import { describe, expect, it } from 'vitest'
import type { ScriptResult } from '../collection/types'
import { migrate, openDatabase, type Db } from '../db/database'
import type { EgoProfile } from '../profiles/egoCli'
import type { LoginStatus } from './accounts'
import { createCategoryService, seedBuiltInCategories } from './categories'
import { BUILTIN_LOGIN_URLS } from './loginDefaults'
import { LOGIN_MESSAGES } from './loginFlow'
import { createLoginService, type LoginService } from './loginService'

const T0 = new Date('2026-01-01T00:00:00.000Z')
const T0_ISO = T0.toISOString()
const JST_LOGIN_URL = BUILTIN_LOGIN_URLS['聚水潭']
const JST_PROBE_URL = 'https://gyl.scm121.com/channel/my/exportOrder'
const JST_PROFILE = '聚水潭二号'
const CUSTOM_LOGIN_URL = 'https://custom.test/login'

function okResult(outcome: string, message = ''): ScriptResult {
  return { status: 'ok', downloads: [], data: { outcome, message } }
}

interface Harness {
  db: Db
  service: LoginService
  jstCategoryId: string
  customCategoryId: string
  state: {
    profiles: EgoProfile[]
    listError: Error | null
    listCalls: number
    result: ScriptResult
    scripts: string[]
    scriptCalls: number
    now: Date
    idSeq: number
  }
  insertAccount(input: {
    id: string
    categoryId?: string
    profileDirName?: string
    defaultLoginUrl?: string
    loginStatus?: LoginStatus
  }): void
  row(id: string): { login_status: LoginStatus; updated_at: string }
  advance(): void
  nowIso(): string
}

function setup(): Harness {
  const db = openDatabase(':memory:')
  migrate(db)
  seedBuiltInCategories(db, { now: () => T0 })
  const categories = createCategoryService(db, { now: () => T0 })
  const custom = categories.create({ name: '自建分类', profilePrefix: 'custom' })
  const jstCategoryId = (
    db.prepare("SELECT id FROM account_categories WHERE name = '聚水潭'").get() as { id: string }
  ).id

  const state: Harness['state'] = {
    profiles: [{ id: JST_PROFILE, name: '聚水潭二号', isDefault: false }],
    listError: null,
    listCalls: 0,
    result: okResult('already_logged_in'),
    scripts: [],
    scriptCalls: 0,
    now: T0,
    idSeq: 0,
  }

  const service = createLoginService(db, {
    ego: {
      async listProfiles() {
        state.listCalls += 1
        if (state.listError) throw state.listError
        return state.profiles
      },
    },
    runLoginScript: async (script: string) => {
      state.scripts.push(script)
      state.scriptCalls += 1
      return state.result
    },
    now: () => state.now,
    newId: () => `test-id-${String(++state.idSeq).padStart(4, '0')}`,
  })

  const insertAccount: Harness['insertAccount'] = (input) => {
    const status = input.loginStatus ?? 'pending_login'
    db.prepare(
      `INSERT INTO accounts (id, category_id, name, profile_dir_name, default_login_url, login_status, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, '', ?, ?)`,
    ).run(
      input.id,
      input.categoryId ?? jstCategoryId,
      input.id,
      input.profileDirName ?? JST_PROFILE,
      input.defaultLoginUrl ?? '',
      status,
      T0_ISO,
      T0_ISO,
    )
  }

  return {
    db,
    service,
    jstCategoryId,
    customCategoryId: custom.id,
    state,
    insertAccount,
    row: (id) =>
      db
        .prepare('SELECT login_status, updated_at FROM accounts WHERE id = ?')
        .get(id) as unknown as { login_status: LoginStatus; updated_at: string },
    advance: () => {
      state.now = new Date(state.now.getTime() + 60_000)
    },
    nowIso: () => state.now.toISOString(),
  }
}

describe('loginService – checkLoginStatus', () => {
  it('marks ready and bumps updated_at when the probe reports already_logged_in', async () => {
    const h = setup()
    h.insertAccount({
      id: 'acc-jst',
      defaultLoginUrl: JST_LOGIN_URL,
      loginStatus: 'expired',
    })
    h.advance()

    await expect(h.service.checkLoginStatus('acc-jst')).resolves.toEqual({
      accountId: 'acc-jst',
      status: 'ready',
      outcome: 'already_logged_in',
      message: '',
    })

    expect(h.row('acc-jst')).toEqual({ login_status: 'ready', updated_at: h.nowIso() })
    expect(h.row('acc-jst').updated_at).not.toBe(T0_ISO)
    expect(h.state.listCalls).toBe(1)
    expect(h.state.scriptCalls).toBe(1)
    const script = h.state.scripts[0]
    expect(script).toContain('"mode":"check"')
    expect(script).toContain('"profileDirName":"聚水潭二号"')
    expect(script).toContain('"taskSpaceName":"wb-login-test-id-"')
    expect(script).toContain(JST_LOGIN_URL)
    expect(script).toContain(JST_PROBE_URL)
  })

  it('marks ready when the check script auto-logs in successfully', async () => {
    const h = setup()
    h.insertAccount({ id: 'acc-jst', defaultLoginUrl: JST_LOGIN_URL, loginStatus: 'expired' })
    h.state.result = okResult('auto_login_success')
    h.advance()

    await expect(h.service.checkLoginStatus('acc-jst')).resolves.toEqual({
      accountId: 'acc-jst',
      status: 'ready',
      outcome: 'auto_login_success',
      message: '',
    })
    expect(h.row('acc-jst')).toEqual({ login_status: 'ready', updated_at: h.nowIso() })
    expect(h.state.scripts[0]).toContain('"mode":"check"')
  })

  it('marks expired and returns the script message when manual login is required', async () => {
    const h = setup()
    h.insertAccount({ id: 'acc-jst', defaultLoginUrl: JST_LOGIN_URL, loginStatus: 'ready' })
    h.state.result = okResult('manual_login_required', LOGIN_MESSAGES.verificationRequired)
    h.advance()

    await expect(h.service.checkLoginStatus('acc-jst')).resolves.toEqual({
      accountId: 'acc-jst',
      status: 'expired',
      outcome: 'manual_login_required',
      message: '需要完成验证或扫码，请打开环境手动登录',
    })
    expect(h.row('acc-jst')).toEqual({ login_status: 'expired', updated_at: h.nowIso() })
  })
})

describe('loginService – autoLoginAccount', () => {
  it('runs the script in auto-login mode and marks ready on success', async () => {
    const h = setup()
    h.insertAccount({ id: 'acc-jst', defaultLoginUrl: JST_LOGIN_URL, loginStatus: 'expired' })
    h.state.result = okResult('auto_login_success')
    h.advance()

    await expect(h.service.autoLoginAccount('acc-jst')).resolves.toEqual({
      accountId: 'acc-jst',
      status: 'ready',
      outcome: 'auto_login_success',
      message: '',
    })
    expect(h.state.scripts[0]).toContain('"mode":"auto-login"')
    expect(h.row('acc-jst')).toEqual({ login_status: 'ready', updated_at: h.nowIso() })
  })

  it('marks expired when auto-login requires manual intervention', async () => {
    const h = setup()
    h.insertAccount({ id: 'acc-jst', defaultLoginUrl: JST_LOGIN_URL, loginStatus: 'ready' })
    h.state.result = okResult('manual_login_required', LOGIN_MESSAGES.autoLoginFailed)
    h.advance()

    await expect(h.service.autoLoginAccount('acc-jst')).resolves.toEqual({
      accountId: 'acc-jst',
      status: 'expired',
      outcome: 'manual_login_required',
      message: LOGIN_MESSAGES.autoLoginFailed,
    })
    expect(h.state.scripts[0]).toContain('"mode":"auto-login"')
    expect(h.row('acc-jst')).toEqual({ login_status: 'expired', updated_at: h.nowIso() })
  })
})

describe('loginService – missing profile and unconfigured categories', () => {
  it('writes pending_login and skips the script when the ego profile is not registered', async () => {
    const h = setup()
    h.insertAccount({ id: 'acc-jst', defaultLoginUrl: JST_LOGIN_URL, loginStatus: 'expired' })
    h.state.profiles = [{ id: 'someone-else', name: JST_PROFILE, isDefault: true }]
    h.advance()

    await expect(h.service.checkLoginStatus('acc-jst')).resolves.toEqual({
      accountId: 'acc-jst',
      status: 'pending_login',
      outcome: 'profile_missing',
      message: LOGIN_MESSAGES.profileMissing,
    })
    expect(h.state.scriptCalls).toBe(0)
    expect(h.row('acc-jst')).toEqual({ login_status: 'pending_login', updated_at: h.nowIso() })
  })

  it('returns not_configured for a custom category without a default login page and leaves the row untouched', async () => {
    const h = setup()
    h.insertAccount({
      id: 'acc-custom',
      categoryId: h.customCategoryId,
      profileDirName: '自建分类一号',
      defaultLoginUrl: '',
      loginStatus: 'expired',
    })
    h.state.profiles = [{ id: '自建分类一号', name: '一号', isDefault: false }]
    h.advance()

    await expect(h.service.checkLoginStatus('acc-custom')).resolves.toEqual({
      accountId: 'acc-custom',
      status: 'expired',
      outcome: 'not_configured',
      message: LOGIN_MESSAGES.notConfigured,
    })
    expect(h.state.scriptCalls).toBe(0)
    expect(h.row('acc-custom')).toEqual({ login_status: 'expired', updated_at: T0_ISO })
  })

  it('uses the stored default login page of a custom category as loginUrl and probeUrl', async () => {
    const h = setup()
    h.insertAccount({
      id: 'acc-custom',
      categoryId: h.customCategoryId,
      profileDirName: '自建分类二号',
      defaultLoginUrl: CUSTOM_LOGIN_URL,
    })
    h.state.profiles = [{ id: '自建分类二号', name: '二号', isDefault: false }]

    await expect(h.service.checkLoginStatus('acc-custom')).resolves.toEqual({
      accountId: 'acc-custom',
      status: 'ready',
      outcome: 'already_logged_in',
      message: '',
    })
    expect(h.state.scriptCalls).toBe(1)
    const script = h.state.scripts[0]
    expect(script).toContain('"profileDirName":"自建分类二号"')
    expect(script).toContain(`"loginUrl":"${CUSTOM_LOGIN_URL}"`)
    expect(script).toContain(`"probeUrl":"${CUSTOM_LOGIN_URL}"`)
  })
})

describe('loginService – failures leave stored status untouched', () => {
  it('rejects with the script message when the script reports failed', async () => {
    const h = setup()
    h.insertAccount({ id: 'acc-jst', defaultLoginUrl: JST_LOGIN_URL, loginStatus: 'ready' })
    h.state.result = { status: 'failed', message: '登录检测失败：页面超时', downloads: [] }
    h.advance()

    await expect(h.service.checkLoginStatus('acc-jst')).rejects.toThrow('登录检测失败：页面超时')
    expect(h.row('acc-jst')).toEqual({ login_status: 'ready', updated_at: T0_ISO })
  })

  it('falls back to the default failure message when the script failed without a message', async () => {
    const h = setup()
    h.insertAccount({ id: 'acc-jst', defaultLoginUrl: JST_LOGIN_URL, loginStatus: 'ready' })
    h.state.result = { status: 'failed', downloads: [] }

    await expect(h.service.checkLoginStatus('acc-jst')).rejects.toThrow('登录检测失败')
    expect(h.row('acc-jst')).toEqual({ login_status: 'ready', updated_at: T0_ISO })
  })

  it.each([
    ['missing data', { status: 'ok', downloads: [] } as ScriptResult],
    ['null data', { status: 'ok', downloads: [], data: null } as ScriptResult],
    ['array data', { status: 'ok', downloads: [], data: [] } as ScriptResult],
    [
      'unknown outcome',
      { status: 'ok', downloads: [], data: { outcome: 'signed_in', message: '' } } as ScriptResult,
    ],
    [
      'missing outcome',
      { status: 'ok', downloads: [], data: { message: '' } } as ScriptResult,
    ],
    [
      'non-string message',
      { status: 'ok', downloads: [], data: { outcome: 'already_logged_in', message: 1 } } as ScriptResult,
    ],
  ])('rejects malformed script data (%s) without touching the database', async (_label, result) => {
    const h = setup()
    h.insertAccount({ id: 'acc-jst', defaultLoginUrl: JST_LOGIN_URL, loginStatus: 'expired' })
    h.state.result = result
    h.advance()

    await expect(h.service.checkLoginStatus('acc-jst')).rejects.toThrow()
    expect(h.row('acc-jst')).toEqual({ login_status: 'expired', updated_at: T0_ISO })
  })

  it('rejects and leaves the row untouched when ego.listProfiles throws', async () => {
    const h = setup()
    h.insertAccount({ id: 'acc-jst', defaultLoginUrl: JST_LOGIN_URL, loginStatus: 'ready' })
    const boom = new Error('ego-browser timed out')
    h.state.listError = boom
    h.advance()

    await expect(h.service.checkLoginStatus('acc-jst')).rejects.toBe(boom)
    expect(h.state.scriptCalls).toBe(0)
    expect(h.row('acc-jst')).toEqual({ login_status: 'ready', updated_at: T0_ISO })
  })

  it('rejects for an unknown account without calling ego or the script', async () => {
    const h = setup()

    await expect(h.service.checkLoginStatus('missing')).rejects.toThrow(/账号不存在/)
    expect(h.state.listCalls).toBe(0)
    expect(h.state.scriptCalls).toBe(0)
  })
})

describe('loginService – markLoginStatus', () => {
  it('updates login_status and updated_at', () => {
    const h = setup()
    h.insertAccount({ id: 'acc-jst', defaultLoginUrl: JST_LOGIN_URL, loginStatus: 'pending_login' })
    h.advance()

    h.service.markLoginStatus('acc-jst', 'ready')
    expect(h.row('acc-jst')).toEqual({ login_status: 'ready', updated_at: h.nowIso() })

    h.advance()
    h.service.markLoginStatus('acc-jst', 'expired')
    expect(h.row('acc-jst')).toEqual({ login_status: 'expired', updated_at: h.nowIso() })
    expect(h.state.listCalls).toBe(0)
    expect(h.state.scriptCalls).toBe(0)
  })

  it('rejects for an unknown account', () => {
    const h = setup()
    expect(() => h.service.markLoginStatus('missing', 'ready')).toThrow(/账号不存在/)
  })
})
