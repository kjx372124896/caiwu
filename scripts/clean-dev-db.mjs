/**
 * 打包前清理开发调试产生的业务数据库（Electron userData 下的 data.db 及其副本）。
 * 打包后的应用与开发模式共用同一个 userData 目录，因此需要在生成安装包前清空。
 */
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'

const APP_DIR_NAME = 'taobao-workbench'
// data.db、data.db-wal、data.db-shm、data.db-journal、data.db.malformed-* 等
const DB_FILE_RE = /^data\.db(?:$|[-.])/

export function resolveUserDataDir(env = process.env, platform = process.platform) {
  if (env.TAOBAO_WORKBENCH_DATA_DIR) return env.TAOBAO_WORKBENCH_DATA_DIR
  if (platform === 'win32') {
    const appData = env.APPDATA ?? join(env.USERPROFILE ?? homedir(), 'AppData', 'Roaming')
    return join(appData, APP_DIR_NAME)
  }
  if (platform === 'darwin') {
    return join(env.HOME ?? homedir(), 'Library', 'Application Support', APP_DIR_NAME)
  }
  return join(env.XDG_CONFIG_HOME ?? join(env.HOME ?? homedir(), '.config'), APP_DIR_NAME)
}

export function findBusinessDbFiles(root) {
  if (!existsSync(root)) return []
  const results = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.isFile() && DB_FILE_RE.test(entry.name)) {
        results.push(full)
      }
    }
  }
  walk(root)
  return results.sort()
}

export function cleanDevBusinessDbs(root = resolveUserDataDir()) {
  const files = findBusinessDbFiles(root)
  for (const file of files) rmSync(file, { force: true })
  return files
}

function main() {
  const root = resolveUserDataDir()
  if (!existsSync(root)) {
    console.log(`[clean-dev-db] 数据目录不存在，跳过：${root}`)
    return
  }
  const removed = cleanDevBusinessDbs(root)
  if (removed.length === 0) {
    console.log(`[clean-dev-db] 未发现业务数据库：${root}`)
    return
  }
  console.log(`[clean-dev-db] 已清除 ${removed.length} 个开发调试业务数据库：`)
  for (const file of removed) console.log(`  - ${file}`)
}

const entry = process.argv[1]
if (entry && import.meta.url === pathToFileURL(entry).href) {
  try {
    main()
  } catch (err) {
    console.error('[clean-dev-db] 清理失败（应用是否仍在运行？请先退出后重试）：', err)
    process.exitCode = 1
  }
}
