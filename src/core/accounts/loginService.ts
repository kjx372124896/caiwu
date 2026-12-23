import { randomUUID } from 'node:crypto'
import type { ScriptResult } from '../collection/types'
import type { Db } from '../db/database'
import type { EgoCli } from '../profiles/egoCli'
import type { LoginStatus } from './accounts'
import { resolveAccountLoginUrl } from './loginDefaults'
import {
  LOGIN_MESSAGES,
  resolveLoginPlatform,
  type LoginScriptData,
  type LoginScriptOutcome,
} from './loginFlow'
import { buildLoginScript, type LoginScriptMode } from './loginScript'

export type LoginCheckOutcome =
  | 'already_logged_in'
  | 'auto_login_success'
  | 'manual_login_required'
  | 'profile_missing'
  | 'not_configured'

export interface LoginCheckResult {
  accountId: string
  status: LoginStatus
  outcome: LoginCheckOutcome
  message: string
}

export interface LoginCheckProgress {
  accountId: string
  accountName: string
  index: number
  total: number
}

export interface LoginBatchError {
  accountId: string
  accountName: string
  message: string
}

export interface LoginBatchResult {
  results: LoginCheckResult[]
  errors: LoginBatchError[]
}

export interface LoginService {
  checkLoginStatus(accountId: string): Promise<LoginCheckResult>
  autoLoginAccount(accountId: string): Promise<LoginCheckResult>
  markLoginStatus(accountId: string, status: LoginStatus): void
}

interface AccountRow {
  id: string
  profile_dir_name: string
  default_login_url: string
  login_status: LoginStatus
  category_name: string
}

const SCRIPT_OUTCOMES: ReadonlySet<string> = new Set<LoginScriptOutcome>([
  'already_logged_in',
  'auto_login_success',
  'manual_login_required',
])

/** Validates the script payload shape without inspecting any page or credential data. */
function parseLoginScriptData(result: ScriptResult): LoginScriptData {
  if (result.status !== 'ok') throw new Error(result.message || '登录检测失败')
  const data: unknown = result.data
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('登录检测返回数据无效')
  }
  const record = data as Record<string, unknown>
  if (typeof record.outcome !== 'string' || !SCRIPT_OUTCOMES.has(record.outcome)) {
    throw new Error('登录检测返回数据无效')
  }
  if (typeof record.message !== 'string') {
    throw new Error('登录检测返回数据无效')
  }
  return { outcome: record.outcome as LoginScriptOutcome, message: record.message }
}

export function createLoginService(
  db: Db,
  deps: {
    ego: Pick<EgoCli, 'listProfiles'>
    runLoginScript: (script: string) => Promise<ScriptResult>
    now?: () => Date
    newId?: () => string
  },
): LoginService {
  const now = deps.now ?? (() => new Date())
  const newId = deps.newId ?? randomUUID

  const requireAccount = (accountId: string): AccountRow => {
    const row = db
      .prepare(
        `SELECT a.id AS id, a.profile_dir_name AS profile_dir_name,
                a.default_login_url AS default_login_url, a.login_status AS login_status,
                c.name AS category_name
         FROM accounts a
         JOIN account_categories c ON c.id = a.category_id
         WHERE a.id = ?`,
      )
      .get(accountId) as unknown as AccountRow | undefined
    if (!row) throw new Error(`账号不存在：${accountId}`)
    return row
  }

  const writeStatus = (accountId: string, status: LoginStatus): void => {
    db.prepare('UPDATE accounts SET login_status = ?, updated_at = ? WHERE id = ?').run(
      status,
      now().toISOString(),
      accountId,
    )
  }

  const run = async (accountId: string, mode: LoginScriptMode): Promise<LoginCheckResult> => {
    const account = requireAccount(accountId)
    // EgoCliError (and any other failure) propagates; stored status stays untouched.
    const profiles = await deps.ego.listProfiles()
    const profileRegistered =
      Array.isArray(profiles) && profiles.some((p) => p.id === account.profile_dir_name)
    if (!profileRegistered) {
      writeStatus(accountId, 'pending_login')
      return {
        accountId,
        status: 'pending_login',
        outcome: 'profile_missing',
        message: LOGIN_MESSAGES.profileMissing,
      }
    }

    const loginUrl = resolveAccountLoginUrl(account.category_name, account.default_login_url ?? '')
    const platform = resolveLoginPlatform({
      categoryName: account.category_name,
      defaultLoginUrl: loginUrl,
    })
    if (!platform) {
      return {
        accountId,
        status: account.login_status,
        outcome: 'not_configured',
        message: LOGIN_MESSAGES.notConfigured,
      }
    }

    const script = buildLoginScript({
      taskSpaceName: 'wb-login-' + newId().slice(0, 8),
      profileDirName: account.profile_dir_name,
      platform,
      mode,
    })
    const result = await deps.runLoginScript(script)
    const data = parseLoginScriptData(result)
    const status: LoginStatus = data.outcome === 'manual_login_required' ? 'expired' : 'ready'
    writeStatus(accountId, status)
    return { accountId, status, outcome: data.outcome, message: data.message }
  }

  return {
    checkLoginStatus: (accountId) => run(accountId, 'check'),
    autoLoginAccount: (accountId) => run(accountId, 'auto-login'),
    markLoginStatus: (accountId, status) => {
      requireAccount(accountId)
      writeStatus(accountId, status)
    },
  }
}
