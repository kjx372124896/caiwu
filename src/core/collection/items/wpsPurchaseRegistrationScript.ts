import type { ScriptContext } from '../types'
import {
  WPS_PURCHASE_FIELDS,
  buildWpsPurchaseRows,
  cellText,
  parseWpsDate,
  resolveHeaderColumns,
} from './wpsPurchasePure'

const LOGIN_MESSAGE = 'WPS 登录已失效，请在 WPS 环境中重新登录'
const DEFAULT_PAGE_WAIT_LIMIT_MS = 30000
const DEFAULT_POLL_INTERVAL_MS = 1000

function positiveNumber(value: unknown, fallback: number): number {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
}

/**
 * In-page step dispatcher. Its source is passed to `page.evaluate`, so it must be
 * fully self-contained (no outer references, no template literals) and receives all
 * inputs through `arg`.
 *
 * 金山文档适配层：读取子表名与单元格数据集中在这里。真实登录下的网页内部接口
 * 需用真实 kdocs.cn 链接抓包确认后调整本函数，其余流程与纯函数保持不变。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function kdocsPageStep(arg: Record<string, any>): Promise<any> {
  const step = String((arg && arg.step) || '')

  function loginDetected(): boolean {
    let href = ''
    let title = ''
    try {
      href = String(location.href || '')
    } catch (err) {}
    try {
      title = String(document.title || '')
    } catch (err) {}
    if (/account\.wps\.cn|passport\.|login\.kdocs|\/login(?:[?#/]|$)/i.test(href)) return true
    if (/登录/.test(title) && !/kdocs|金山文档|WPS/i.test(title)) return true
    try {
      if (document.querySelector('input[type="password"]')) return true
    } catch (err) {}
    return false
  }

  function cellToText(value: any): any {
    if (value === null || value === undefined) return ''
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      return value
    }
    if (typeof value === 'object') {
      if (value.text !== undefined) return value.text
      if (value.v !== undefined) return value.v
      if (value.m !== undefined) return value.m
    }
    return ''
  }

  function rowsFromDomTable(table: any): any[][] {
    const out: any[][] = []
    try {
      const trs = Array.from(table.querySelectorAll('tr')) as any[]
      for (const tr of trs) {
        const cells = Array.from(tr.querySelectorAll('th,td')).map((cell: any) =>
          String((cell.innerText !== undefined ? cell.innerText : cell.textContent) || '').trim(),
        )
        if (cells.length > 0) out.push(cells)
      }
    } catch (err) {}
    return out
  }

  function sheetsFromJsApi(workbook: any): any[] {
    const sheets: any[] = []
    try {
      const list = workbook.Sheets
      if (!list) return sheets
      const count = Number(list.Count || 0)
      for (let i = 1; i <= count; i++) {
        const sheet = typeof list.Item === 'function' ? list.Item(i) : list[i - 1]
        if (sheet) sheets.push(sheet)
      }
      if (sheets.length === 0 && Array.isArray(list)) {
        for (const sheet of list) sheets.push(sheet)
      }
    } catch (err) {}
    return sheets
  }

  function readViaJsApi(sheetName: string): any {
    const root: any = typeof window !== 'undefined' ? (window as any) : {}
    const app = root.Application || (root.wps && root.wps.Application)
    if (!app || !app.ActiveWorkbook) return null
    const workbook = app.ActiveWorkbook
    const sheets = sheetsFromJsApi(workbook)
    if (!sheetName) {
      const names: string[] = []
      for (const sheet of sheets) {
        if (sheet && sheet.Name) names.push(String(sheet.Name))
      }
      if (names.length > 0) return { sheets: names }
      return null
    }
    let sheet = null
    for (const candidate of sheets) {
      if (candidate && String(candidate.Name || '') === sheetName) {
        sheet = candidate
        break
      }
    }
    if (!sheet && workbook.ActiveSheet) sheet = workbook.ActiveSheet
    if (!sheet) return { error: '找不到子表：' + sheetName }
    const range = sheet.UsedRange
    const value2 = range && range.Value2 !== undefined ? range.Value2 : null
    const rows = Array.isArray(value2) ? value2.map((row: any) => (Array.isArray(row) ? row : [row])) : []
    return { values: rows.map((row: any[]) => row.map(cellToText)) }
  }

  function readViaDom(): any {
    const tables = Array.from(document.querySelectorAll('table'))
    for (const table of tables) {
      const rows = rowsFromDomTable(table)
      if (rows.length > 0) return rows
    }
    return []
  }

  try {
    if (loginDetected()) return { loginRequired: true }
    if (step === 'probe') return { ready: true }
    if (step === 'read') {
      const sheetName = String((arg && arg.sheetName) || '')
      const viaApi = readViaJsApi(sheetName)
      if (viaApi && viaApi.error) return { ok: false, error: viaApi.error }
      if (viaApi && viaApi.sheets) return { ok: true, sheets: viaApi.sheets }
      if (viaApi && viaApi.values) return { ok: true, values: viaApi.values }
      if (!sheetName) {
        const names: string[] = []
        try {
          const tabs = Array.from(document.querySelectorAll('[class*="sheet-tab"], [data-sheet-name]'))
          for (const tab of tabs) {
            const name = String((tab as any).innerText || (tab as any).getAttribute('data-sheet-name') || '').trim()
            if (name && names.indexOf(name) < 0) names.push(name)
          }
        } catch (err) {}
        if (names.length > 0) return { ok: true, sheets: names }
        return { ok: false, error: '未找到金山文档表格接口，请确认已在 WPS 环境中登录并可打开该表格' }
      }
      const domRows = readViaDom()
      if (domRows.length > 0) return { ok: true, values: domRows }
      return { ok: false, error: '未找到金山文档表格接口，请确认已在 WPS 环境中登录并可打开该表格' }
    }
    return { ok: false, error: '未知步骤：' + step }
  } catch (err) {
    return { ok: false, error: String((err && (err as Error).message) || err) }
  }
}

const HELPERS_SOURCE = [
  WPS_PURCHASE_FIELDS,
  cellText,
  parseWpsDate,
  resolveHeaderColumns,
  buildWpsPurchaseRows,
]
  .map((entry) => (typeof entry === 'function' ? entry.toString() : 'const WPS_PURCHASE_FIELDS = ' + JSON.stringify(entry) + ';'))
  .join('\n')

function scriptRuntime(pageStepSource: string, config: Record<string, unknown>): string {
  return `${HELPERS_SOURCE}

const CFG = ${JSON.stringify(config)};

const emit = (result) => {
  console.log('__WB_RESULT__' + JSON.stringify(result));
};
const failed = (message) => ({ status: 'failed', message: message, downloads: [] });
const loginRequired = () => ({
  status: 'login_required',
  message: CFG.loginMessage,
  downloads: [],
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const loadFs = async () => {
  if (typeof importModule === 'function') return importModule('node:fs/promises');
  return import('node:fs/promises');
};
const stepFn = ${pageStepSource};
const runStep = (page, arg) => page.evaluate(stepFn, arg);

const gotoPage = async (page, url) => {
  try {
    await page.goto(url);
  } catch (err) {
    const msg = String((err && err.message) || err);
    if (!/timed out|timeout/i.test(msg)) throw err;
    let current = '';
    try {
      current = String((await page.url()) || '');
    } catch (e) {}
    const normalizePath = (value) => {
      try {
        const pathname = new URL(String(value)).pathname;
        return pathname.length > 1 ? pathname.replace(/\\/+$/, '').toLowerCase() : pathname.toLowerCase();
      } catch (e) {
        return '';
      }
    };
    const targetPath = normalizePath(url);
    const currentPath = normalizePath(current);
    if (!targetPath || !currentPath || targetPath !== currentPath) throw err;
    console.log('[goto-continue] ' + url + ' ' + msg.slice(0, 160));
  }
};

const pollStep = async (page, arg, done, timeoutMs) => {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  for (;;) {
    const res = await runStep(page, arg);
    last = res;
    if (res && done(res)) return res;
    if (Date.now() >= deadline) return last;
    await sleep(CFG.pollIntervalMs);
  }
};

async function openPage(page) {
  await gotoPage(page, CFG.url);
  const probe = await pollStep(
    page,
    { step: 'probe' },
    (r) => r.loginRequired || r.ready,
    CFG.pageWaitLimitMs,
  );
  if (probe && probe.loginRequired) return { loginRequired: true };
  if (!probe || !probe.ready) return { error: '金山文档页面加载超时' };
  return {};
}

let task = null;
let result;
try {
  task = await createTaskSpace(CFG.taskSpaceName, { profileId: CFG.profileDirName });
  const page = task.page('p1');
  result = await runFlow(page);
} catch (err) {
  result = failed('WPS 采购登记采集失败：' + String((err && err.message) || err));
} finally {
  if (task) {
    try {
      await task.finish({ keep: [] });
    } catch (err) {}
  }
}
emit(result);
`
}

export function buildWpsPurchaseRegistrationScript(ctx: ScriptContext): string {
  const config = {
    taskSpaceName: ctx.taskSpaceName,
    profileDirName: ctx.profileDirName,
    period: String(ctx.params.period ?? ''),
    url: String(ctx.params.url ?? ''),
    sheetName: String(ctx.params.sheetName ?? ''),
    headerRow: positiveNumber(ctx.params.headerRow, 1),
    columns: (ctx.params.columns ?? {}) as Record<string, string>,
    storeName: String(ctx.params.storeName ?? ctx.accountName ?? ''),
    outDir: ctx.outDir,
    loginMessage: LOGIN_MESSAGE,
    pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
    pageWaitLimitMs: DEFAULT_PAGE_WAIT_LIMIT_MS,
  }
  const runtime = scriptRuntime(kdocsPageStep.toString(), config)
  const runFlowSource = `
async function runFlow(page) {
  const opened = await openPage(page);
  if (opened.loginRequired) return loginRequired();
  if (opened.error) return failed(opened.error);
  const read = await pollStep(
    page,
    { step: 'read', sheetName: CFG.sheetName },
    (r) => r.loginRequired || r.ok || r.error,
    CFG.pageWaitLimitMs,
  );
  if (read && read.loginRequired) return loginRequired();
  if (!read || !read.ok) return failed((read && read.error) || '读取金山文档表格失败');
  const values = Array.isArray(read.values) ? read.values : [];
  const headerRow = values[CFG.headerRow - 1];
  if (!headerRow) return failed('第 ' + CFG.headerRow + ' 行表头不存在');
  const mapped = buildWpsPurchaseRows({
    headerRow: headerRow,
    dataRows: values.slice(CFG.headerRow),
    mapping: CFG.columns,
    period: CFG.period,
    storeName: CFG.storeName,
  });
  if (!mapped.ok) return failed('表头缺失：' + mapped.missing.join('、'));
  console.log('[wps-purchase] rows=' + mapped.rows.length + ' skippedOtherMonth=' + mapped.skippedOtherMonth + ' skippedInvalidDate=' + mapped.skippedInvalidDate);
  try {
    const fsp = await loadFs();
    const safeStore = String(CFG.storeName || 'store').replace(/[\\\\/:*?"<>|]+/g, '_').trim() || 'store';
    const name = safeStore + '-' + CFG.period + '.json';
    const outPath = CFG.outDir + '/' + name;
    await fsp.writeFile(outPath, JSON.stringify(mapped.rows, null, 2), 'utf8');
    return { status: 'ok', downloads: [{ path: outPath, name: name }] };
  } catch (err) {
    return failed('写入采集结果失败：' + String((err && err.message) || err));
  }
}
`
  return runtime.replace('async function openPage(page)', runFlowSource + '\nasync function openPage(page)')
}

export function buildWpsInspectSpreadsheetScript(input: {
  taskSpaceName: string
  profileDirName: string
  url: string
  sheetName?: string
  headerRow?: number
}): string {
  const config = {
    taskSpaceName: input.taskSpaceName,
    profileDirName: input.profileDirName,
    url: input.url,
    sheetName: String(input.sheetName ?? ''),
    headerRow: positiveNumber(input.headerRow, 1),
    loginMessage: LOGIN_MESSAGE,
    pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
    pageWaitLimitMs: DEFAULT_PAGE_WAIT_LIMIT_MS,
  }
  const runtime = scriptRuntime(kdocsPageStep.toString(), config)
  const runFlowSource = `
async function runFlow(page) {
  const opened = await openPage(page);
  if (opened.loginRequired) return loginRequired();
  if (opened.error) return failed(opened.error);
  if (!CFG.sheetName) {
    const read = await pollStep(
      page,
      { step: 'read', sheetName: '' },
      (r) => r.loginRequired || r.ok || r.error,
      CFG.pageWaitLimitMs,
    );
    if (read && read.loginRequired) return loginRequired();
    if (!read || !read.ok) return failed((read && read.error) || '读取金山文档子表列表失败');
    return { status: 'ok', downloads: [], data: { sheets: Array.isArray(read.sheets) ? read.sheets : [] } };
  }
  const read = await pollStep(
    page,
    { step: 'read', sheetName: CFG.sheetName },
    (r) => r.loginRequired || r.ok || r.error,
    CFG.pageWaitLimitMs,
  );
  if (read && read.loginRequired) return loginRequired();
  if (!read || !read.ok) return failed((read && read.error) || '读取金山文档表头失败');
  const values = Array.isArray(read.values) ? read.values : [];
  const headerRow = values[CFG.headerRow - 1] || [];
  const columns = [];
  for (const cell of headerRow) {
    const text = cellText(cell);
    if (text !== '') columns.push(text);
  }
  return { status: 'ok', downloads: [], data: { columns: columns } };
}
`
  return runtime.replace('async function openPage(page)', runFlowSource + '\nasync function openPage(page)')
}
