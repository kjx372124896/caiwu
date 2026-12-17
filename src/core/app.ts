import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createAccountTypeRegistry, type AccountTypeDef } from './accounts/registry'
import { createAccountService, type AccountService } from './accounts/service'
import { migrate, openDatabase } from './db/database'
import { importJstRecords } from './imports/importJst'
import type { JstColumnMapping } from './imports/jstParser'
import { importRawFile, type RawFile } from './imports/rawFiles'
import { readSheetRows } from './imports/sheet'
import { createEgoCli, type EgoCli } from './profiles/egoCli'
import { createRecordsService, type RecordsService } from './records/service'
import { storeSalesExpenseItem } from './reconciliations/items/storeSalesExpense'
import { createReconciliationRegistry } from './reconciliations/registry'
import {
  getLatestRun,
  runReconciliation,
  setExceptionDisposition,
  type Disposition,
  type LatestRun
} from './reconciliations/runner'

export interface WorkbenchApp {
  settings: {
    getProfileRoot(): string
    setProfileRoot(path: string): void
  }
  accountTypes: {
    list(): AccountTypeDef[]
  }
  accounts: AccountService
  records: RecordsService
  imports: {
    importJstFile(input: {
      filePath: string
      kind: 'order' | 'refund'
      period: string
      jstAccountId: string
      mapping: JstColumnMapping
    }): Promise<{ rawFile: RawFile; inserted: number; errors: { rowNumber: number; message: string }[] }>
  }
  reconciliations: {
    list(): { id: string; name: string }[]
    run(input: { itemId: string; period: string; params: unknown }): Promise<{ runId: string }>
    latest(itemId: string, period: string): LatestRun | null
  }
  exceptions: {
    setDisposition(id: number, input: { disposition: Disposition; note?: string; handledBy?: string }): void
  }
  dataDir(): string
  close(): void
}

export function createWorkbenchApp(options: {
  dataDir: string
  defaultProfileRoot: string
  ego?: EgoCli
  now?: () => Date
  newId?: () => string
}): WorkbenchApp {
  const { dataDir, defaultProfileRoot, now, newId } = options

  mkdirSync(dataDir, { recursive: true })
  const db = openDatabase(join(dataDir, 'data.db'))
  migrate(db)
  const rawRoot = join(dataDir, 'raw')
  const ego = options.ego ?? createEgoCli()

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

  const accountTypes = createAccountTypeRegistry()
  const accounts = createAccountService(db, {
    registry: accountTypes,
    profileRoot: getProfileRoot,
    ego,
    now,
    newId
  })
  const records = createRecordsService(db, { now, newId })

  const reconciliations = createReconciliationRegistry()
  reconciliations.register(storeSalesExpenseItem)

  return {
    settings: { getProfileRoot, setProfileRoot },
    accountTypes: { list: () => accountTypes.list() },
    accounts,
    records,

    imports: {
      async importJstFile(input) {
        const acc = accounts.get(input.jstAccountId)
        if (acc.type !== 'jst') throw new Error(`账号 ${input.jstAccountId} 不是聚水潭类型账号`)

        const source = input.kind === 'order' ? 'jst_order' : 'jst_refund'
        const rawFile = importRawFile(
          db,
          {
            sourceFile: input.filePath,
            rawRoot,
            source,
            period: input.period,
            ownerType: 'account',
            ownerId: input.jstAccountId
          },
          { now, newId }
        )

        try {
          const rows = await readSheetRows(input.filePath)
          const res = importJstRecords(db, {
            rawFileId: rawFile.id,
            kind: input.kind,
            rows,
            mapping: input.mapping
          })
          const row = db.prepare('SELECT parse_status FROM raw_files WHERE id = ?').get(rawFile.id) as
            | { parse_status: RawFile['parseStatus'] }
            | undefined
          return {
            rawFile: { ...rawFile, parseStatus: row?.parse_status ?? 'done' },
            inserted: res.inserted,
            errors: res.errors
          }
        } catch (err) {
          db.prepare("UPDATE raw_files SET parse_status = 'failed' WHERE id = ?").run(rawFile.id)
          throw err
        }
      }
    },

    reconciliations: {
      list: () => reconciliations.list(),
      async run(input) {
        const item = reconciliations.get(input.itemId)
        const { runId } = await runReconciliation(
          db,
          item,
          { period: input.period, params: input.params },
          { now, newId }
        )
        return { runId }
      },
      latest: (itemId, period) => getLatestRun(db, itemId, period)
    },

    exceptions: {
      setDisposition: (id, input) => setExceptionDisposition(db, id, input, now)
    },

    dataDir: () => dataDir,
    close: () => db.close()
  }
}
