import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProfileDir, profileDirName, removeProfileDir } from './dirs'

describe('profile dirs', () => {
  it('builds the directory name directly from category and account name', () => {
    expect(profileDirName('聚水潭', 'hongjiangchi')).toBe('聚水潭hongjiangchi')
    expect(profileDirName('店铺', 'Shop One')).toBe('店铺Shop One')
    expect(profileDirName('淘宝店铺', '一号')).toBe('淘宝店铺一号')
  })

  it('rejects names Windows cannot use as one directory', () => {
    for (const [category, name] of [
      ['店铺', 'A/B'], ['店铺', 'A\\B'], ['店铺', 'A:B'], ['店铺', 'A?'],
      ['店铺', 'A.'], ['C', 'ON'], ['分类', ' '],
    ]) {
      expect(() => profileDirName(category, name)).toThrow(/Invalid profile directory name/)
    }
  })

  it('creates a Chinese directory under root, refuses existing, and removes', () => {
    const root = mkdtempSync(join(tmpdir(), 'prof-'))
    try {
      const dir = createProfileDir(root, '聚水潭一号')
      expect(existsSync(dir)).toBe(true)
      expect(readdirSync(root)).toEqual(['聚水潭一号'])
      expect(() => createProfileDir(root, '聚水潭一号')).toThrow(/exists/i)
      expect(() => createProfileDir(root, '../escape')).toThrow(/invalid/i)
      removeProfileDir(root, '聚水潭一号')
      expect(existsSync(dir)).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps accepting legacy lowercase slug directories', () => {
    const root = mkdtempSync(join(tmpdir(), 'prof-'))
    try {
      expect(existsSync(createProfileDir(root, 'jst-01-abcdef'))).toBe(true)
      removeProfileDir(root, 'jst-01-abcdef')
      expect(readdirSync(root)).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
