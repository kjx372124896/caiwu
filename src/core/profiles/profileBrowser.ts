import { spawn as defaultSpawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { runEgoJavaScript } from './egoCli'
import { buildProfileRemovalScript } from './profileRemovalScript'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isValidProfileDirName, InvalidProfileDirError } from './dirs'

export interface ProfileOpenOptions {
  displayName?: string
  /** HTTP(S) page to open in the profile window; otherwise about:blank. */
  startUrl?: string
}

export interface ProfileBrowser {
  openProfile(profileRoot: string, dirName: string, options?: ProfileOpenOptions): Promise<void>
  removeProfile(profileRoot: string, dirName: string): Promise<void>
}

/** Chromium's process singleton reuses the running EGO instance for this shared User Data root. */
export function createProfileBrowser(options: {
  executable?: string
  spawnImpl?: typeof defaultSpawn
  timeoutMs?: number
  pollIntervalMs?: number
  runScript?: (script: string) => Promise<string>
} = {}): ProfileBrowser {
  const spawnImpl = options.spawnImpl ?? defaultSpawn
  const timeoutMs = options.timeoutMs ?? 20000
  const pollIntervalMs = options.pollIntervalMs ?? 100

  const findExecutable = (): string => {
    const candidates = options.executable ? [options.executable] : [
      join(process.env.ProgramFiles ?? 'C:/Program Files', 'Citro Labs', 'ego lite', 'Application', 'ego.exe'),
      join(process.env['ProgramFiles(x86)'] ?? 'C:/Program Files (x86)', 'Citro Labs', 'ego lite', 'Application', 'ego.exe'),
      ...(process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA, 'Citro Labs', 'ego lite', 'Application', 'ego.exe')] : []),
    ]
    const executable = candidates.find((candidate) => existsSync(candidate))
    if (!executable) throw new Error('找不到 EGO 浏览器，请先安装 ego lite')
    return executable
  }

  const initialized = (root: string, dirName: string): boolean => {
    try {
      // An empty directory is not a profile: require browser-written preferences and registration.
      const preferences: unknown = JSON.parse(readFileSync(join(root, dirName, 'Preferences'), 'utf8'))
      const state = JSON.parse(readFileSync(join(root, 'Local State'), 'utf8')) as {
        profile?: { info_cache?: Record<string, unknown> }
      }
      return typeof preferences === 'object' && preferences !== null
        && Object.hasOwn(state.profile?.info_cache ?? {}, dirName)
    } catch {
      // Chromium may be replacing these files while the profile is initializing.
      return false
    }
  }

  const registered = (root: string, dirName: string): boolean | null => {
    try {
      const state = JSON.parse(readFileSync(join(root, 'Local State'), 'utf8'))
      return Object.hasOwn(state.profile?.info_cache ?? {}, dirName)
    } catch {
      return null
    }
  }

  return {
    async removeProfile(profileRoot, dirName) {
      if (!isValidProfileDirName(dirName)) throw new InvalidProfileDirError(dirName)
      const root = resolve(profileRoot)
      const target = join(root, dirName)
      const registration = registered(root, dirName)
      if (registration === null) throw new Error('无法读取 EGO profile 注册信息，已取消删除')
      if (registration === false) {
        if (!existsSync(target)) return
        // Only legacy empty reservations are safe to remove without browser cooperation.
        if (readdirSync(target).length === 0) { rmdirSync(target); return }
        throw new Error('该 profile 尚未被 EGO 登记，请先打开环境完成初始化后再删除')
      }
      const runScript = options.runScript ?? ((script: string) => runEgoJavaScript(script, { timeoutMs: 60000 }))
      try {
        const output = await runScript(buildProfileRemovalScript(target, dirName, `workbench-remove-${randomUUID()}`))
        if (!output.includes('__WB_PROFILE_REMOVE_REQUESTED__')
          && !(registered(root, dirName) === false && !existsSync(target))) {
          throw new Error('EGO 未确认 profile 删除请求')
        }
      } catch (err) {
        if (registered(root, dirName) === false && !existsSync(target)) return
        throw new Error(`无法通过 EGO 删除 profile：${err instanceof Error ? err.message : String(err)}`)
      }
      const started = Date.now()
      while (registered(root, dirName) !== false || existsSync(target)) {
        if (Date.now() - started >= timeoutMs) {
          throw new Error('EGO profile 删除尚未完成，请处理该 profile 的待确认对话框后重试；账号记录已保留')
        }
        await delay(pollIntervalMs)
      }
    },
    async openProfile(profileRoot, dirName, openOptions) {
      if (!isValidProfileDirName(dirName)) throw new InvalidProfileDirError(dirName)
      const root = resolve(profileRoot)
      const executable = findExecutable()
      if (!existsSync(join(root, 'Local State'))) {
        throw new Error('环境根目录不是已初始化的 EGO User Data，请先启动现有 EGO 浏览器')
      }
      const displayName = openOptions?.displayName
      if (displayName !== undefined) {
        if (!displayName.trim()) throw new Error('个人资料名称不能为空')
        // Only seed a new profile; reopening an existing profile must preserve its browser-owned settings.
        if (registered(root, dirName) === false && existsSync(join(root, dirName))
          && readdirSync(join(root, dirName)).length === 0) {
          writeFileSync(join(root, dirName, 'Preferences'), JSON.stringify({
            profile: { name: displayName, using_default_name: false },
          }))
        }
      }
      const startUrl = openOptions?.startUrl
      if (startUrl !== undefined) {
        let valid = false
        try {
          const parsed = new URL(startUrl)
          valid = parsed.protocol === 'http:' || parsed.protocol === 'https:'
        } catch {
          // Reject invalid start pages before spawning the browser.
        }
        if (!valid) throw new Error('默认登录页必须是 http:// 或 https:// 开头的有效网址')
      }
      await new Promise<void>((resolveLaunch, rejectLaunch) => {
        try {
          const child = spawnImpl(executable, [
            `--user-data-dir=${root}`,
            `--profile-directory=${dirName}`,
            '--new-window',
            startUrl ?? 'about:blank',
          ], { stdio: 'ignore', shell: false, detached: true, windowsHide: false })
          child.once('error', (err) => rejectLaunch(new Error(`无法打开 EGO profile：${err.message}`)))
          child.once('spawn', () => {
            child.unref()
            resolveLaunch()
          })
        } catch (err) {
          rejectLaunch(err)
        }
      })
      const started = Date.now()
      while (!initialized(root, dirName)) {
        if (Date.now() - started >= timeoutMs) {
          throw new Error('EGO profile 初始化超时，请确认浏览器已正常启动后重试')
        }
        await delay(pollIntervalMs)
      }
    },
  }
}
