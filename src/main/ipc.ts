import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { IpcMain } from 'electron'
import type { WorkbenchApp } from '../core/app'
import type { DatasetExportInput, ExcelExportTableInput } from '../core/data/excelExport'
import { ACCOUNTS_LOGIN_PROGRESS_CHANNEL, CHANNELS } from '../shared/channels'
import type { UpdateService } from './updater'

export interface IpcExtras {
  showItemInFolder(p: string): void
  /** 打开系统保存对话框；取消时返回 null。 */
  pickSavePath(defaultName: string): Promise<string | null>
  updates: UpdateService
}

function ensureXlsxExtension(filePath: string): string {
  return /\.xlsx$/i.test(filePath) ? filePath : `${filePath}.xlsx`
}

export function registerIpc(
  ipcMain: Pick<IpcMain, 'handle'>,
  app: WorkbenchApp,
  extras: IpcExtras
): void {
  const handle = <A extends unknown[], R>(channel: string, fn: (...args: A) => R): void => {
    ipcMain.handle(channel, (_event, ...args: unknown[]) => fn(...(args as A)))
  }

  handle(CHANNELS.settings.getProfileRoot, () => app.settings.getProfileRoot())
  handle(CHANNELS.settings.setProfileRoot, (p: string) => app.settings.setProfileRoot(p))

  handle(CHANNELS.categories.list, () => app.categories.list())
  handle(CHANNELS.categories.create, (input: Parameters<WorkbenchApp['categories']['create']>[0]) =>
    app.categories.create(input)
  )
  handle(CHANNELS.categories.rename, (id: string, name: string) =>
    app.categories.rename(id, name)
  )
  handle(CHANNELS.categories.updateProfilePrefix, (id: string, prefix: string) =>
    app.categories.updateProfilePrefix(id, prefix)
  )
  handle(CHANNELS.categories.remove, (id: string) => app.categories.remove(id))

  handle(CHANNELS.categoryFields.listByCategory, (categoryId: string) =>
    app.categoryFields.listByCategory(categoryId)
  )
  handle(
    CHANNELS.categoryFields.create,
    (categoryId: string, input: Parameters<WorkbenchApp['categoryFields']['create']>[1]) =>
      app.categoryFields.create(categoryId, input)
  )
  handle(CHANNELS.categoryFields.update, (id: string, input: { label: string }) =>
    app.categoryFields.update(id, input)
  )
  handle(CHANNELS.categoryFields.remove, (id: string) => app.categoryFields.remove(id))

  handle(CHANNELS.relations.list, () => app.relations.list())
  handle(CHANNELS.relations.create, (input: Parameters<WorkbenchApp['relations']['create']>[0]) =>
    app.relations.create(input)
  )
  handle(
    CHANNELS.relations.update,
    (id: string, input: Parameters<WorkbenchApp['relations']['update']>[1]) =>
      app.relations.update(id, input)
  )
  handle(CHANNELS.relations.remove, (id: string) => app.relations.remove(id))

  handle(CHANNELS.accounts.list, (filter?: { categoryId?: string }) => app.accounts.list(filter))
  handle(CHANNELS.accounts.create, (input: Parameters<WorkbenchApp['accounts']['create']>[0]) =>
    app.accounts.create(input)
  )
  handle(CHANNELS.accounts.rename, (id: string, name: string) => app.accounts.rename(id, name))
  handle(CHANNELS.accounts.setDefaultLoginUrl, (id: string, url: string) =>
    app.accounts.setDefaultLoginUrl(id, url)
  )
  handle(CHANNELS.accounts.updateFields, (id: string, fields: Record<string, string>) =>
    app.accounts.updateFields(id, fields)
  )
  handle(
    CHANNELS.accounts.setLinks,
    (accountId: string, relationId: string, toAccountIds: string[]) =>
      app.accounts.setLinks(accountId, relationId, toAccountIds)
  )
  handle(CHANNELS.accounts.checkLoginStatus, (id: string) =>
    app.accounts.checkLoginStatus(id)
  )
  ipcMain.handle(CHANNELS.accounts.checkAllLoginStatus, (event) =>
    app.accounts.checkAllLoginStatus((progress) => {
      event.sender?.send?.(ACCOUNTS_LOGIN_PROGRESS_CHANNEL, progress)
    })
  )
  handle(CHANNELS.accounts.remove, (id: string) => app.accounts.remove(id))
  handle(CHANNELS.accounts.openEnv, (id: string) => app.accounts.openEnv(id))

  handle(CHANNELS.collection.items, () => app.collection.items())
  handle(CHANNELS.collection.bindings, () => app.collection.bindings())
  handle(
    CHANNELS.collection.saveBinding,
    (itemId: string, input: Parameters<WorkbenchApp['collection']['saveBinding']>[1]) =>
      app.collection.saveBinding(itemId, input)
  )
  handle(CHANNELS.collection.run, (input: { period: string }) => app.collection.run(input))
  handle(
    CHANNELS.collection.runItem,
    (itemId: string, input: { period: string }) => app.collection.runItem(itemId, input)
  )
  handle(CHANNELS.collection.latestRuns, () => app.collection.latestRuns())
  handle(CHANNELS.collection.getBatch, (batchId: string) => app.collection.getBatch(batchId))
  handle(CHANNELS.collection.listBatches, (limit?: number) => app.collection.listBatches(limit))
  handle(CHANNELS.collection.retryRun, (runId: string) => app.collection.retryRun(runId))
  handle(CHANNELS.collection.cancelBatch, (batchId: string) => app.collection.cancelBatch(batchId))
  handle(
    CHANNELS.collection.inspectWpsSpreadsheet,
    (input: Parameters<WorkbenchApp['collection']['inspectWpsSpreadsheet']>[0]) =>
      app.collection.inspectWpsSpreadsheet(input)
  )
  handle(CHANNELS.wpsSpreadsheets.list, (filter?: { accountId?: string }) =>
    app.wpsSpreadsheets.list(filter)
  )
  handle(
    CHANNELS.wpsSpreadsheets.replaceForAccount,
    (accountId: string, entries: Parameters<WorkbenchApp['wpsSpreadsheets']['replaceForAccount']>[1]) =>
      app.wpsSpreadsheets.replaceForAccount(accountId, entries)
  )

  handle(
    CHANNELS.data.queryDataset,
    (input: Parameters<WorkbenchApp['data']['queryDataset']>[0]) => app.data.queryDataset(input)
  )
  handle(CHANNELS.data.datasets, () => app.data.datasets())
  handle(CHANNELS.data.listRawFiles, (filter?: { period?: string; source?: string }) =>
    app.data.listRawFiles(filter)
  )
  handle(CHANNELS.data.revealRawFile, async (id: string) => {
    const p = await app.data.revealRawFile(id)
    extras.showItemInFolder(p)
  })

  handle(
    CHANNELS.data.importManualBill,
    async (input: { datasetId: string; fileName: string; bytes: Uint8Array }) => {
      if (
        !input ||
        typeof input.datasetId !== 'string' ||
        typeof input.fileName !== 'string' ||
        !(input.bytes instanceof Uint8Array)
      ) {
        throw new Error('无效的导入参数')
      }
      const dir = join(app.dataDir(), 'tmp', 'manual-import', randomUUID())
      mkdirSync(dir, { recursive: true })
      const filePath = join(dir, 'upload.csv')
      try {
        writeFileSync(filePath, Buffer.from(input.bytes))
        return await app.data.importManualBill({
          datasetId: input.datasetId,
          filePath,
          fileName: input.fileName,
        })
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  )
  handle(CHANNELS.data.listBillAccountMappings, (datasetId: string) =>
    app.data.listBillAccountMappings(datasetId)
  )
  handle(
    CHANNELS.data.saveBillAccountMapping,
    (input: Parameters<WorkbenchApp['data']['saveBillAccountMapping']>[0]) =>
      app.data.saveBillAccountMapping(input)
  )
  handle(
    CHANNELS.data.removeBillAccountMapping,
    (input: Parameters<WorkbenchApp['data']['removeBillAccountMapping']>[0]) =>
      app.data.removeBillAccountMapping(input)
  )
  handle(
    CHANNELS.data.exportDataset,
    async (input: { fileName: string } & DatasetExportInput) => {
      if (!input || typeof input.datasetId !== 'string' || typeof input.fileName !== 'string') {
        throw new Error('无效的导出参数')
      }
      const chosen = await extras.pickSavePath(input.fileName)
      if (!chosen) return { canceled: true }
      const { fileName: _fileName, ...rest } = input
      const filePath = ensureXlsxExtension(chosen)
      const result = await app.data.exportDataset({ ...rest, filePath })
      return { canceled: false, ...result }
    }
  )
  handle(
    CHANNELS.data.exportTable,
    async (input: { fileName: string } & ExcelExportTableInput) => {
      if (
        !input ||
        typeof input.fileName !== 'string' ||
        typeof input.sheetName !== 'string' ||
        !Array.isArray(input.columns) ||
        !Array.isArray(input.rows)
      ) {
        throw new Error('无效的导出参数')
      }
      const chosen = await extras.pickSavePath(input.fileName)
      if (!chosen) return { canceled: true }
      const { fileName: _fileName, ...rest } = input
      const filePath = ensureXlsxExtension(chosen)
      const result = await app.data.exportTable({ ...rest, filePath })
      return { canceled: false, ...result }
    }
  )

  handle(CHANNELS.updates.getState, () => extras.updates.getState())
  handle(CHANNELS.updates.check, () => extras.updates.check())
  handle(CHANNELS.updates.download, () => extras.updates.download())
  handle(CHANNELS.updates.install, () => extras.updates.install())
}
