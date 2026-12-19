import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export interface LocalConfig {
  serverUrl: string
  profileRoot: string
}

export interface TokenStore {
  get(): string | null
  set(token: string | null): void
}

export function readLocalConfig(filePath: string): LocalConfig | null {
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<LocalConfig> | null
    if (!parsed || typeof parsed !== 'object') return null
    return {
      serverUrl: typeof parsed.serverUrl === 'string' ? parsed.serverUrl : '',
      profileRoot: typeof parsed.profileRoot === 'string' ? parsed.profileRoot : '',
    }
  } catch {
    return null
  }
}

export function writeLocalConfig(filePath: string, config: LocalConfig): void {
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, JSON.stringify(config, null, 2), 'utf8')
}
