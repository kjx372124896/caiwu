import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { migrate, openDatabase, type Db } from '../db/database'
import { profileDirName } from '../profiles/dirs'
import { EgoCliError, type EgoCli, type EgoProfile } from '../profiles/egoCli'
import { createAccountTypeRegistry, type AccountTypeRegistry } from './registry'
import { createAccountService, type AccountService } from './service'

function fakeEgo(result: EgoProfile[] | Error): EgoCli & { calls: number } {
  const ego = {
    calls: 0,
    async listProfiles(): Promise<EgoProfile[]> {
      ego.calls++
      if (result instanceof Error) throw result
      return result
    }
  }
  return ego
}

describe('account service', () => {
  let db: Db
  let root: string
  let registry: AccountTypeRegistry
  let idSeq: string[]

  const makeService = (ego: EgoCli, now?: () => Date): AccountService =>
    createAccountService(db, {
      registry,
      profileRoot: () => root,
      ego,
      now,
      newId: () => idSeq.shift() ?? 'abcdef123456'
    })

  beforeEach(() => {
    db = openDatabase(':memory:')
    migrate(db)
    root = mkdtempSync(join(tmpdir(), 'acct-root-'))
    registry = createAccountTypeRegistry()
    idSeq = ['abcdef123456']
  })

  afterEach(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('creates account row and profile dir; stays pending_login when profile not visible yet', async () => {
    const ego = fakeEgo([])
    const svc = makeService(ego)
    const acc = await svc.create({ type: 'jst', name: '聚水潭一号' })
    expect(acc.loginStatus).toBe('pending_login')
    expect(acc.profileDir).toBe('jst-acct-abcdef')
    expect(existsSync(join(root, acc.profileDir))).toBe(true)
    expect(acc).toMatchObject({
      id: 'abcdef123456',
      type: 'jst',
      name: '聚水潭一号',
      fields: {},
      profileId: null,
      lastUsedAt: null,
      archivedAt: null
    })
    expect(ego.calls).toBe(1)
    expect(svc.list()).toEqual([acc])
    expect(svc.get(acc.id)).toEqual(acc)
  })

  it('trims name and fields and stores validated fields as JSON', async () => {
    const svc = makeService(fakeEgo([]))
    const acc = await svc.create({
      type: 'jst',
      name: '  聚水潭一号  ',
      fields: { remark: '  主账号  ' }
    })
    expect(acc.name).toBe('聚水潭一号')
    expect(acc.fields).toEqual({ remark: '主账号' })
    const row = db.prepare('SELECT fields_json FROM accounts WHERE id = ?').get(acc.id) as {
      fields_json: string
    }
    expect(JSON.parse(row.fields_json)).toEqual({ remark: '主账号' })
  })

  it('becomes ready when ego lists a profile with the same dir name', async () => {
    const dir = profileDirName('store', 'HongJiangChi', 'abcdef123456')
    expect(dir).toBe('store-hongjiangchi-abcdef')
    const ego = fakeEgo([{ id: 'store-hongjiangchi-abcdef', name: 'HongJiangChi', isDefault: false }])
    const svc = makeService(ego)
    const acc = await svc.create({ type: 'store', name: 'HongJiangChi' })
    expect(acc.loginStatus).toBe('ready')
    expect(acc.profileId).toBe('store-hongjiangchi-abcdef')
    expect(svc.get(acc.id).loginStatus).toBe('ready')
  })

  it('stays pending_login when ego lists other profiles only', async () => {
    const ego = fakeEgo([{ id: 'store-other-123456', name: 'other', isDefault: false }])
    const svc = makeService(ego)
    const acc = await svc.create({ type: 'store', name: 'HongJiangChi' })
    expect(acc.loginStatus).toBe('pending_login')
    expect(acc.profileId).toBeNull()
  })

  it('still creates the account when ego cli fails', async () => {
    const ego = fakeEgo(new EgoCliError('ego-browser not found'))
    const svc = makeService(ego)
    const acc = await svc.create({ type: 'procurement', name: '采购一号' })
    expect(acc.loginStatus).toBe('pending_login')
    expect(acc.profileId).toBeNull()
    expect(existsSync(join(root, acc.profileDir))).toBe(true)
    expect(svc.list()).toHaveLength(1)
  })

  it('rethrows unexpected ego errors after cleaning up the profile dir and row', async () => {
    const ego = fakeEgo(new Error('boom'))
    const svc = makeService(ego)
    await expect(svc.create({ type: 'jst', name: '聚水潭一号' })).rejects.toThrow('boom')
    expect(existsSync(join(root, 'jst-acct-abcdef'))).toBe(false)
    expect(svc.list({ includeArchived: true })).toEqual([])
  })

  it('writes no row when the profile dir cannot be created', async () => {
    mkdirSync(join(root, 'jst-acct-abcdef'))
    const ego = fakeEgo([])
    const svc = makeService(ego)
    await expect(svc.create({ type: 'jst', name: '聚水潭一号' })).rejects.toThrow(/exists/i)
    expect(svc.list()).toEqual([])
    expect(ego.calls).toBe(0)
  })

  it('rejects empty name and unknown types / invalid fields', async () => {
    const svc = makeService(fakeEgo([]))
    await expect(svc.create({ type: 'jst', name: '   ' })).rejects.toThrow('name is required')
    await expect(svc.create({ type: 'nope', name: 'x' })).rejects.toThrow(/Unknown account type/)
    const custom = createAccountTypeRegistry()
    custom.register({
      type: 'custom',
      label: 'Custom',
      profilePrefix: 'custom',
      fields: [{ key: 'token', label: 'Token', required: true }]
    })
    const svc2 = createAccountService(db, {
      registry: custom,
      profileRoot: () => root,
      ego: fakeEgo([]),
      newId: () => 'abcdef123456'
    })
    await expect(svc2.create({ type: 'custom', name: 'c' })).rejects.toThrow(/Missing required/)
    expect(svc.list()).toEqual([])
    expect(existsSync(join(root, 'jst-acct-abcdef'))).toBe(false)
  })

  it('get throws for unknown id', () => {
    const svc = makeService(fakeEgo([]))
    expect(() => svc.get('missing')).toThrow(/not found/i)
  })

  it('list orders by created_at then id and can include archived', async () => {
    let tick = 0
    const times = ['2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z']
    const ego = fakeEgo([])
    const ids = ['bbbbbb111111', 'cccccc222222', 'aaaaaa333333']
    const svc = createAccountService(db, {
      registry,
      profileRoot: () => root,
      ego,
      now: () => new Date(times[Math.min(tick++, times.length - 1)]),
      newId: () => ids.shift()!
    })
    const b = await svc.create({ type: 'jst', name: 'B' })
    const c = await svc.create({ type: 'jst', name: 'C' })
    const a = await svc.create({ type: 'jst', name: 'A' })
    expect(svc.list().map((x) => x.id)).toEqual(['bbbbbb111111', 'aaaaaa333333', 'cccccc222222'])
    expect(a.createdAt).toBe('2026-01-02T00:00:00.000Z')
    svc.archive(c.id)
    expect(svc.list().map((x) => x.id)).toEqual([b.id, a.id])
    expect(svc.list({ includeArchived: true }).map((x) => x.id)).toEqual([b.id, a.id, c.id])
    const archived = svc.get(c.id)
    expect(archived.archivedAt).not.toBeNull()
  })

  it('rename trims name, keeps the profile dir, and rejects empty name / unknown id', async () => {
    const svc = makeService(fakeEgo([]))
    const acc = await svc.create({ type: 'jst', name: '聚水潭一号' })
    svc.rename(acc.id, '  聚水潭二号  ')
    const renamed = svc.get(acc.id)
    expect(renamed.name).toBe('聚水潭二号')
    expect(renamed.profileDir).toBe(acc.profileDir)
    expect(existsSync(join(root, acc.profileDir))).toBe(true)

    expect(() => svc.rename(acc.id, '   ')).toThrow('name is required')
    expect(() => svc.rename('missing', 'x')).toThrow(/not found/i)
    expect(svc.get(acc.id).name).toBe('聚水潭二号')
  })

  it('archive hides from default list; remove deletes dir only when asked', async () => {
    const ego = fakeEgo([])
    let tick = 0
    const svc = createAccountService(db, {
      registry,
      profileRoot: () => root,
      ego,
      now: () => new Date(2026, 0, 1, 0, 0, tick++),
      newId: () => 'abcdef123456'
    })
    const acc = await svc.create({ type: 'jst', name: '聚水潭一号' })

    svc.archive(acc.id)
    expect(svc.list()).toEqual([])
    expect(svc.list({ includeArchived: true })).toHaveLength(1)
    expect(svc.get(acc.id).archivedAt).not.toBeNull()

    // remove default keeps dir
    svc.remove(acc.id)
    expect(svc.list({ includeArchived: true })).toEqual([])
    expect(() => svc.get(acc.id)).toThrow(/not found/i)
    expect(existsSync(join(root, acc.profileDir))).toBe(true)
  })

  it('remove with deleteDir removes the profile dir before deleting the row', async () => {
    const svc = makeService(fakeEgo([]))
    const acc = await svc.create({ type: 'jst', name: '聚水潭一号' })
    const dir = join(root, acc.profileDir)
    expect(existsSync(dir)).toBe(true)
    svc.remove(acc.id, { deleteDir: true })
    expect(existsSync(dir)).toBe(false)
    expect(svc.list({ includeArchived: true })).toEqual([])
  })
})
