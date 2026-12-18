import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { migrate, openDatabase } from './db/database'

export interface WorkbenchApp {
  settings: {
    getProfileRoot(): string
    setProfileRoot(path: string): void
  }
  dataDir(): string
  close(): void
}

export function createWorkbenchApp(options: {
  dataDir: string
  defaultProfileRoot: string
}): WorkbenchApp {
  const { dataDir, defaultProfileRoot } = options

  mkdirSync(dataDir, { recursive: true })
  const db = openDatabase(join(dataDir, 'data.db'))
  migrate(db)

  const getProfileRoot = (): string => {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'profile_root'").get() as
      | { value: string }
      | undefined
    if (row) return row.value
    db.prepare("INSERT INTO settings (key, value) VALUES ('profile_root', ?)").run(defaultProfileRoot)
    return defaultProfileRoot
  }

  const setProfileRoot = (path: string): void => {
    const trimmed = path.trim()
    if (!trimmed) throw new Error('环境根目录不能为空')
    const resolved = resolve(trimmed)
    mkdirSync(resolved, { recursive: true })
    db.prepare(
      `INSERT INTO settings (key, value) VALUES ('profile_root', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    ).run(resolved)
  }

  return {
    settings: { getProfileRoot, setProfileRoot },
    dataDir: () => dataDir,
    close: () => db.close()
  }
}
