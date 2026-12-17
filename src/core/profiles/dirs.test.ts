import { mkdtempSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProfileDir, profileDirName, removeProfileDir } from './dirs'

describe('profile dirs', () => {
  it('builds a safe unique dir name', () => {
    expect(profileDirName('store', 'HongJiangChi 商行', 'a1b2c3d4e5')).toBe('store-hongjiangchi-a1b2c3')
    expect(profileDirName('jst', '聚水潭一号', 'abc123xyz')).toBe('jst-acct-abc123')
  })
  it('creates under root, refuses existing, and removes', () => {
    const root = mkdtempSync(join(tmpdir(), 'prof-'))
    const dir = createProfileDir(root, 'jst-01-abcdef')
    expect(existsSync(dir)).toBe(true)
    expect(readdirSync(root)).toEqual(['jst-01-abcdef'])
    expect(() => createProfileDir(root, 'jst-01-abcdef')).toThrow(/exists/i)
    expect(() => createProfileDir(root, '../escape')).toThrow(/invalid/i)
    removeProfileDir(root, 'jst-01-abcdef')
    expect(existsSync(dir)).toBe(false)
  })
})
