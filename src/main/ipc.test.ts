import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { IpcMain } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWorkbenchApp, type WorkbenchApp } from '../core/app'
import { openDatabase } from '../core/db/database'
import { CHANNELS } from '../shared/channels'
import { registerIpc, type IpcExtras } from './ipc'

const EXPECTED_TREE: Record<string, string[]> = {
  settings: ['getProfileRoot', 'setProfileRoot'],
  categories: ['list', 'create', 'rename', 'updateProfilePrefix', 'remove'],
  categoryFields: ['listByCategory', 'create', 'update', 'remove'],
  relations: ['list', 'create', 'update', 'remove'],
  accounts: [
    'list',
    'create',
    'rename',
    'updateFields',
    'setLinks',
    'refreshLoginStatus',
    'remove',
    'openEnv',
  ],
  collection: [
    'items',
    'bindings',
    'saveBinding',
    'run',
    'getBatch',
    'listBatches',
    'retryRun',
    'cancelBatch',
  ],
  data: ['datasets', 'queryDataset', 'listRawFiles', 'revealRawFile'],
  statistics: ['items', 'bindings', 'saveBinding', 'run', 'latest'],
  exceptions: ['setDisposition'],
}

function leafChannels(): string[] {
  const tree = CHANNELS as unknown as Record<string, Record<string, string>>
  return Object.values(tree).flatMap((domain) => Object.values(domain))
}

describe('ipc channels', () => {
  it('matches the WorkbenchApi domain/method tree with unique channel names', () => {
    const actualTree = Object.fromEntries(
      Object.entries(CHANNELS as unknown as Record<string, Record<string, string>>).map(
        ([domain, methods]) => [domain, Object.keys(methods)],
      ),
    )
    expect(actualTree).toEqual(EXPECTED_TREE)

    const channels = leafChannels()
    expect(new Set(channels).size).toBe(channels.length)
    expect(channels).toHaveLength(41)

    const tree = CHANNELS as unknown as Record<string, Record<string, string>>
    for (const [domain, methods] of Object.entries(tree)) {
      for (const [method, channel] of Object.entries(methods)) {
        expect(channel).toBe(`wb:${domain}:${method}`)
      }
    }
    expect('whenIdle' in CHANNELS.collection).toBe(false)
  })
})

describe('registerIpc', () => {
  let base: string
  let dataDir: string
  let defaultRoot: string
  let app: WorkbenchApp
  let handlers: Map<string, (event: unknown, ...args: unknown[]) => unknown>
  let openPath: ReturnType<typeof vi.fn<IpcExtras['openPath']>>
  let showItemInFolder: ReturnType<typeof vi.fn<IpcExtras['showItemInFolder']>>

  const call = async (channel: string, ...args: unknown[]): Promise<unknown> => {
    const listener = handlers.get(channel)
    if (!listener) throw new Error(`no handler registered for ${channel}`)
    return await listener({}, ...args)
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'wb-ipc-'))
    dataDir = join(base, 'data')
    defaultRoot = join(base, 'ego-default')
    app = createWorkbenchApp({
      dataDir,
      defaultProfileRoot: defaultRoot,
      ego: { listProfiles: async () => [] },
    })
    handlers = new Map()
    openPath = vi.fn<IpcExtras['openPath']>(async () => {})
    showItemInFolder = vi.fn<IpcExtras['showItemInFolder']>(() => {})
    const fakeIpc = {
      handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => {
        handlers.set(channel, listener)
      },
    }
    registerIpc(fakeIpc as unknown as Pick<IpcMain, 'handle'>, app, { openPath, showItemInFolder })
  })

  afterEach(() => {
    app.close()
    rmSync(base, { recursive: true, force: true })
  })

  it('registers exactly one handler for every channel leaf', () => {
    const channels = leafChannels()
    expect([...handlers.keys()].sort()).toEqual([...channels].sort())
    expect(handlers.size).toBe(channels.length)
  })

  it('forwards calls to app services and extras.openPath', async () => {
    expect(await call(CHANNELS.settings.getProfileRoot)).toBe(defaultRoot)
    const otherRoot = join(base, 'custom-ego')
    await call(CHANNELS.settings.setProfileRoot, otherRoot)
    expect(app.settings.getProfileRoot()).toBe(resolve(otherRoot))

    const category = (await call(CHANNELS.categories.create, {
      name: '聚水潭',
      profilePrefix: 'jst',
    })) as { id: string; name: string }
    expect(category.name).toBe('聚水潭')
    expect(((await call(CHANNELS.categories.list)) as { id: string }[]).map((c) => c.id)).toEqual([
      category.id,
    ])

    const secondCategory = (await call(CHANNELS.categories.create, {
      name: '店铺支付宝',
      profilePrefix: 'alipay',
    })) as { id: string }
    const relation = (await call(CHANNELS.relations.create, {
      name: '绑定支付宝',
      fromCategoryId: category.id,
      toCategoryId: secondCategory.id,
      fromCardinality: 'one',
      toCardinality: 'one',
    })) as { id: string; name: string }
    await call(CHANNELS.relations.update, relation.id, {
      name: '主账号绑定支付宝',
      fromCardinality: 'many',
      toCardinality: 'one',
    })
    expect(app.relations.list()[0]).toMatchObject({
      id: relation.id,
      name: '主账号绑定支付宝',
      fromCardinality: 'many',
      toCardinality: 'one',
    })

    const account = (await call(CHANNELS.accounts.create, {
      categoryId: category.id,
      name: '联调店',
    })) as { id: string; profileDirName: string }
    expect(account.profileDirName).toBeTruthy()

    await call(CHANNELS.accounts.openEnv, account.id)
    expect(openPath).toHaveBeenCalledTimes(1)
    expect(openPath).toHaveBeenCalledWith(
      join(app.settings.getProfileRoot(), account.profileDirName),
    )

    expect(((await call(CHANNELS.collection.items)) as { id: string }[]).map((i) => i.id)).toEqual([
      'jst-orders',
      'jst-refunds',
    ])
    expect(((await call(CHANNELS.statistics.items)) as { id: string }[]).map((i) => i.id)).toEqual([
      'store-sales-expense',
    ])
    expect(((await call(CHANNELS.data.datasets)) as { id: string }[]).map((d) => d.id)).toEqual([
      'jst-orders',
      'jst-refunds',
    ])
    expect(await call(CHANNELS.collection.listBatches)).toEqual([])
    expect(await call(CHANNELS.data.listRawFiles)).toEqual([])
    expect(await call(CHANNELS.statistics.latest, 'store-sales-expense', '2026-11')).toBeNull()

    await expect(
      call(CHANNELS.statistics.saveBinding, 'store-sales-expense', {
        storeCategoryId: 'missing',
        enabled: true,
        params: {},
      }),
    ).rejects.toThrow('分类不存在：missing')
  })

  it('reveals a raw file in its folder with the validated resolved path', async () => {
    const rawPath = join(dataDir, 'raw', '2026-11', 'jst-orders', 'account-acc-1', '1-a.xlsx')
    const rawDb = openDatabase(join(dataDir, 'data.db'))
    rawDb
      .prepare(
        `INSERT INTO raw_files
           (id, path, sha256, source, period, owner_type, owner_id, batch_id, is_current, parse_status, imported_at)
         VALUES ('rf-1', ?, 'sha', 'jst-orders', '2026-11', 'account', 'acc-1', 'b1', 1, 'done', '2026-11-01T00:00:00.000Z')`,
      )
      .run(rawPath)
    rawDb.close()

    await call(CHANNELS.data.revealRawFile, 'rf-1')
    expect(showItemInFolder).toHaveBeenCalledTimes(1)
    expect(showItemInFolder).toHaveBeenCalledWith(resolve(rawPath))
    await expect(call(CHANNELS.data.revealRawFile, 'missing')).rejects.toThrow(
      '原始文件不存在：missing',
    )
    expect(showItemInFolder).toHaveBeenCalledTimes(1)
  })
})
