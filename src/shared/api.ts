import type { AccountTypeDef } from '../core/accounts/registry'
import type { Account } from '../core/accounts/service'
import type { WorkbenchApp } from '../core/app'
import type { AlipayAccount, ProcurementLink, RecordsService, Store } from '../core/records/service'
import type { Disposition, LatestRun } from '../core/reconciliations/runner'

// API exposed to the renderer as window.workbench. Every method returns a Promise
// and every payload/result is a plain structured-clone friendly object.
// Type-only imports keep Node-only core modules out of the renderer bundle.
export interface WorkbenchApi {
  settings: {
    getProfileRoot(): Promise<string>
    setProfileRoot(p: string): Promise<void>
  }
  accountTypes: {
    list(): Promise<AccountTypeDef[]>
  }
  accounts: {
    list(includeArchived?: boolean): Promise<Account[]>
    create(input: { type: string; name: string; fields?: Record<string, string> }): Promise<Account>
    rename(id: string, name: string): Promise<void>
    archive(id: string): Promise<void>
    remove(id: string, opts?: { deleteDir?: boolean }): Promise<void>
    openEnv(id: string): Promise<void>
  }
  records: {
    listStores(): Promise<Store[]>
    createStore(input: Parameters<RecordsService['createStore']>[0]): Promise<Store>
    createStoreAlipay(input: { storeId: string; name: string }): Promise<AlipayAccount>
    listProcurementAlipays(): Promise<ProcurementLink[]>
    createProcurement(input: Parameters<RecordsService['createProcurement']>[0]): Promise<ProcurementLink>
    listOperators(): Promise<{ id: string; name: string }[]>
    createOperator(name: string): Promise<{ id: string; name: string }>
  }
  imports: {
    pickFile(): Promise<string | null>
    importJstFile(
      input: Parameters<WorkbenchApp['imports']['importJstFile']>[0]
    ): Promise<Awaited<ReturnType<WorkbenchApp['imports']['importJstFile']>>>
  }
  reconciliations: {
    list(): Promise<{ id: string; name: string }[]>
    run(input: { itemId: string; period: string; params: unknown }): Promise<{ runId: string }>
    latest(itemId: string, period: string): Promise<LatestRun | null>
  }
  exceptions: {
    setDisposition(
      id: number,
      input: { disposition: Disposition; note?: string; handledBy?: string }
    ): Promise<void>
  }
}
