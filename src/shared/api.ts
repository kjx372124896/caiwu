// API exposed to the renderer as window.workbench. Every method returns a Promise
// and every payload/result is a plain structured-clone friendly object.
// Type-only imports keep Node-only core modules out of the renderer bundle.
import type { Account, AccountService, LoginStatus } from '../core/accounts/accounts'
import type {
  Category,
  CategoryField,
  CategoryRelation,
  CategoryService,
} from '../core/accounts/categories'
import type {
  CollectionBatch,
  CollectionBatchSummary,
  CollectionBinding,
  CollectionRun,
  CollectionRunner,
} from '../core/collection/runner'
import type { CollectionItemInfo, WpsSpreadsheetInspectResult } from '../core/collection/types'
import type { WpsSpreadsheet, WpsSpreadsheetEntry } from '../core/accounts/wpsSpreadsheets'
import type {
  DatasetDef,
  DatasetQueryInput,
  DatasetQueryResult,
  RawFileInfo,
} from '../core/data/datasets'
import type { BillAccountMapping } from '../core/imports/accountMappings'
import type { StatBinding, StatisticsBindings } from '../core/statistics/bindings'
import type { Disposition, LatestStatRun } from '../core/statistics/runner'
import type { StatItemInfo } from '../core/statistics/types'
import type { JstReconciliationResult } from '../core/statistics/jstReconciliation'
import type { AlipayReconciliationResult } from '../core/statistics/alipayReconciliation'
import type {
  ProcurementReconciliationResult,
  RemoveAlipayManualMatchInput,
  RemoveRegistrationManualMatchInput,
  SaveAlipayManualMatchInput,
  SaveRegistrationManualMatchInput,
} from '../core/statistics/procurementReconciliation'
import type { IngestRawFileResult } from '../core/data/rawFiles'

export interface WorkbenchApi {
  settings: {
    getProfileRoot(): Promise<string>
    setProfileRoot(p: string): Promise<void>
  }
  categories: {
    list(): Promise<Category[]>
    create(input: { name: string; profilePrefix?: string }): Promise<Category>
    rename(id: string, name: string): Promise<void>
    updateProfilePrefix(id: string, prefix: string): Promise<void>
    remove(id: string): Promise<void>
  }
  categoryFields: {
    listByCategory(categoryId: string): Promise<CategoryField[]>
    create(categoryId: string, input: { key: string; label: string }): Promise<CategoryField>
    update(id: string, input: { label: string }): Promise<void>
    remove(id: string): Promise<void>
  }
  relations: {
    list(): Promise<CategoryRelation[]>
    create(input: Parameters<CategoryService['relations']['create']>[0]): Promise<CategoryRelation>
    update(id: string, input: Parameters<CategoryService['relations']['update']>[1]): Promise<void>
    remove(id: string): Promise<void>
  }
  accounts: {
    list(filter?: { categoryId?: string }): Promise<Account[]>
    create(input: Parameters<AccountService['create']>[0]): Promise<Account>
    rename(id: string, name: string): Promise<void>
    setDefaultLoginUrl(id: string, url: string): Promise<void>
    updateFields(id: string, fields: Record<string, string>): Promise<void>
    setLinks(accountId: string, relationId: string, toAccountIds: string[]): Promise<void>
    refreshLoginStatus(id: string): Promise<LoginStatus>
    remove(id: string): Promise<void>
    openEnv(id: string): Promise<void>
  }
  collection: {
    items(): Promise<CollectionItemInfo[]>
    bindings(): Promise<CollectionBinding[]>
    saveBinding(
      itemId: string,
      input: Parameters<CollectionRunner['saveBinding']>[1],
    ): Promise<CollectionBinding>
    run(input: { period: string }): Promise<{ batchId: string }>
    runItem(itemId: string, input: { period: string }): Promise<{ batchId: string }>
    latestRuns(): Promise<Record<string, CollectionRun | null>>
    getBatch(batchId: string): Promise<CollectionBatch>
    listBatches(limit?: number): Promise<CollectionBatchSummary[]>
    retryRun(runId: string): Promise<{ runId: string }>
    cancelBatch(batchId: string): Promise<void>
    inspectWpsSpreadsheet(input: {
      spreadsheetId: string
      sheetName?: string
      headerRow?: number
      previewRows?: number
    }): Promise<WpsSpreadsheetInspectResult>
  }
  wpsSpreadsheets: {
    list(filter?: { accountId?: string }): Promise<WpsSpreadsheet[]>
    replaceForAccount(accountId: string, entries: WpsSpreadsheetEntry[]): Promise<WpsSpreadsheet[]>
  }
  data: {
    datasets(): Promise<DatasetDef[]>
    queryDataset(input: { datasetId: string } & DatasetQueryInput): Promise<DatasetQueryResult>
    listRawFiles(filter?: { period?: string; source?: string }): Promise<RawFileInfo[]>
    revealRawFile(id: string): Promise<void>
    importManualBill(input: {
      datasetId: string
      fileName: string
      bytes: Uint8Array
    }): Promise<IngestRawFileResult>
    listBillAccountMappings(datasetId: string): Promise<BillAccountMapping[]>
    saveBillAccountMapping(input: {
      datasetId: string
      accountId: string
      accountName: string
    }): Promise<BillAccountMapping>
    removeBillAccountMapping(input: {
      datasetId: string
      accountId: string
    }): Promise<void>
  }
  statistics: {
    items(): Promise<StatItemInfo[]>
    bindings(): Promise<StatBinding[]>
    saveBinding(
      itemId: string,
      input: Parameters<StatisticsBindings['save']>[1],
    ): Promise<StatBinding>
    run(input: { period: string }): Promise<{ runIds: Record<string, string> }>
    latest(itemId: string, period: string): Promise<LatestStatRun | null>
    procurementReconciliation(period: string): Promise<ProcurementReconciliationResult>
    alipayReconciliation(period: string): Promise<AlipayReconciliationResult>
    jstReconciliation(): Promise<JstReconciliationResult>
    saveAlipayManualMatch(input: SaveAlipayManualMatchInput): Promise<ProcurementReconciliationResult>
    removeAlipayManualMatch(input: RemoveAlipayManualMatchInput): Promise<ProcurementReconciliationResult>
    saveRegistrationManualMatch(
      input: SaveRegistrationManualMatchInput,
    ): Promise<ProcurementReconciliationResult>
    removeRegistrationManualMatch(
      input: RemoveRegistrationManualMatchInput,
    ): Promise<ProcurementReconciliationResult>
  }
  exceptions: {
    setDisposition(
      id: number,
      input: { disposition: Disposition; note?: string; handledBy?: string },
    ): Promise<void>
  }
}
