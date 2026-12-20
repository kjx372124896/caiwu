import type {
  DatasetDef,
  DatasetQueryInput,
  DatasetQueryResult,
  RawFileInfo,
} from '../core/data/datasets'
import type { BillAccountMapping } from '../core/imports/accountMappings'
import type { StatResult } from '../core/statistics/types'
import type { ProcurementReconciliationResult } from '../core/statistics/procurementReconciliation'

export interface AuthUser {
  id: string
  username: string
  displayName: string
}

export interface LoginResult {
  token: string
  expiresAt: string
  user: AuthUser
}

export interface IngestRawFileInput {
  itemId: string
  period: string
  accountId: string
  accountName: string
  params: Record<string, unknown>
  filePath: string
  fileName: string
}

export interface IngestRawFileResult {
  rawFile: RawFileInfo
  parseStatus: 'pending' | 'done' | 'failed'
  rowCount: number
  parseErrors: { rowNumber?: number; message: string }[]
  failure: string | null
  tableName: string
  columnCount: number
}

export type RawFileIngestor = (input: IngestRawFileInput) => Promise<IngestRawFileResult>

export interface ServerApiClient {
  health(): Promise<{ ok: boolean; version: string }>
  login(input: { username: string; password: string }): Promise<LoginResult>
  logout(): Promise<void>
  me(): Promise<AuthUser>
  ingestRawFile(input: IngestRawFileInput): Promise<IngestRawFileResult>
  importManualBill(input: {
    datasetId: string
    filePath: string
    fileName: string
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
  downloadRawFile(id: string, destDir: string): Promise<string>
  datasets(): Promise<DatasetDef[]>
  queryDataset(input: { datasetId: string } & DatasetQueryInput): Promise<DatasetQueryResult>
  listRawFiles(filter?: { period?: string; source?: string }): Promise<RawFileInfo[]>
  hasAccountData(accountId: string): Promise<boolean>
  computeStatistic(input: {
    itemId: string
    period: string
    params: Record<string, unknown>
    stores: { id: string; name: string }[]
  }): Promise<StatResult>
  procurementReconciliation(period: string): Promise<ProcurementReconciliationResult>
}
