import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { IpcMain } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWorkbenchApp, type WorkbenchApp } from '../core/app'
import { CHANNELS } from '../shared/channels'
import { registerIpc, type IpcExtras } from './ipc'

const EXPECTED_TREE: Record<string, string[]> = {
  settings: ['getProfileRoot', 'setProfileRoot'],
  categories: ['list', 'create', 'rename', 'updateProfilePrefix', 'remove'],
  categoryFields: ['listByCategory', 'create', 'update', 'remove'],
  relations: ['list', 'create', 'remove'],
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
  data: ['datasets', 'queryDataset', 'listRawFiles'],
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
    expect(channels).toHaveLength(39)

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
    const fakeIpc = {
      handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => {
        handlers.set(channel, listener)
      },
    }
    registerIpc(fakeIpc as unknown as Pick<IpcMain, 'handle'>, app, { openPath })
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
})
