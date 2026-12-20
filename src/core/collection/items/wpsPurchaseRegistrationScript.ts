import type { ScriptContext } from '../types'
import {
  WPS_PURCHASE_FIELDS,
  buildWpsPurchaseRows,
  cellText,
  parseWpsDate,
  resolveHeaderColumns,
} from './wpsPurchasePure'

const LOGIN_MESSAGE = 'WPS 登录已失效，请在 WPS 环境中重新登录'

export function classifyWpsScriptError(message: string): {
  status: 'login_required' | 'failed'
  message: string
  downloads: []
} {
  if (/Profile not found|profile\s+not\s+found/i.test(message)) {
    return {
      status: 'login_required',
      message: 'WPS 环境尚未初始化，请先打开 WPS 环境登录',
      downloads: [],
    }
  }
  return {
    status: 'failed',
    message: 'WPS 采购登记采集失败：' + message,
    downloads: [],
  }
}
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
export async function kdocsPageStep(arg: Record<string, any>): Promise<any> {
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

  function columnLetter(column: number): string {
    let n = Math.floor(Number(column) || 0)
    if (n < 1) n = 1
    let out = ''
    while (n > 0) {
      const rem = (n - 1) % 26
      out = String.fromCharCode(65 + rem) + out
      n = Math.floor((n - 1) / 26)
    }
    return out
  }

  function getCache(): any {
    const root: any = typeof window !== 'undefined' ? (window as any) : {}
    if (!root.__wbKdocsCache) root.__wbKdocsCache = {}
    return root.__wbKdocsCache
  }

  async function getSheets(): Promise<any> {
    const cache = getCache()
    if (cache.sheets) return cache.sheets
    const root: any = typeof window !== 'undefined' ? (window as any) : {}
    const api = root.WPSOpenApi
    if (!api || !api.Application) return null
    let workbook = null
    try {
      workbook = await api.Application.ActiveWorkbook
    } catch (err) {
      return null
    }
    if (!workbook) return null
    let sheets = null
    try {
      sheets = await workbook.Sheets
    } catch (err) {
      return null
    }
    if (!sheets) return null
    let count = 0
    try {
      count = Number((await sheets.Count) || 0)
    } catch (err) {
      count = 0
    }
    if (!Number.isFinite(count) || count <= 0) return null
    cache.sheets = { obj: sheets, count: count }
    return cache.sheets
  }

  async function readNames(): Promise<{ names?: string[]; pending?: boolean }> {
    const sheets = await getSheets()
    if (!sheets) return { pending: true }
    const names: string[] = []
    for (let i = 1; i <= sheets.count; i++) {
      try {
        const sheet = await sheets.obj.Item(i)
        const name = await sheet.Name
        names.push(String(name == null ? '' : name))
      } catch (err) {}
    }
    if (names.length === 0) return { pending: true }
    return { names: names }
  }

  async function activateSheet(sheet: any, sheetName: string): Promise<void> {
    const cache = getCache()
    if (cache.activatedSheet === sheetName) return
    try {
      if (sheet && typeof sheet.Activate === 'function') await sheet.Activate()
    } catch (err) {}
    cache.activatedSheet = sheetName
  }

  async function findSheet(sheetName: string): Promise<any> {
    const sheets = await getSheets()
    if (!sheets) return { pending: true }
    const cache = getCache()
    if (!cache.sheetByName) cache.sheetByName = {}
    const wanted = String(sheetName || '')
    if (cache.sheetByName[wanted]) {
      const sheet = cache.sheetByName[wanted]
      await activateSheet(sheet, wanted)
      return { sheet: sheet }
    }
    for (let i = 1; i <= sheets.count; i++) {
      let sheet = null
      let name = ''
      try {
        sheet = await sheets.obj.Item(i)
        name = String((await sheet.Name) || '')
      } catch (err) {
        continue
      }
      if (name === wanted || name.trim() === wanted.trim()) {
        cache.sheetByName[wanted] = sheet
        await activateSheet(sheet, wanted)
        return { sheet: sheet }
      }
    }
    return { error: '找不到子表：' + wanted }
  }

  async function readSheetInfo(sheet: any): Promise<any> {
    let used = null
    try {
      used = await sheet.UsedRange
    } catch (err) {
      used = null
    }
    if (!used) return { ok: true, info: { firstRow: 1, firstCol: 1, rowCount: 0, colCount: 0 } }
    let firstRow = 1
    let firstCol = 1
    let rowCount = 0
    let colCount = 0
    try { firstRow = Number((await used.Row) || 1) } catch (err) {}
    try { firstCol = Number((await used.Column) || 1) } catch (err) {}
    try { rowCount = Number((await used.Rows.Count) || 0) } catch (err) {}
    try { colCount = Number((await used.Columns.Count) || 0) } catch (err) {}
    return { ok: true, info: { firstRow: firstRow, firstCol: firstCol, rowCount: rowCount, colCount: colCount } }
  }

  async function readChunk(
    sheetName: string,
    startRow: number,
    endRow: number,
    firstCol: number,
    lastCol: number,
    expectedRows: number,
    expectedCols: number,
  ): Promise<any> {
    const found = await findSheet(sheetName)
    if (found.pending) return { pending: true }
    if (found.error) return { ok: false, error: found.error }
    const address =
      columnLetter(firstCol) + String(startRow) + ':' + columnLetter(lastCol) + String(endRow)
    let range = null
    try {
      range = await found.sheet.Range(address)
    } catch (err) {
      return { ok: false, error: '读取单元格失败：' + String((err && (err as any).message) || err) }
    }
    let value = null
    try {
      value = await range.Value2
    } catch (err) {
      return { ok: false, error: '读取单元格失败：' + String((err && (err as any).message) || err) }
    }
    let rows: any[][]
    if (!Array.isArray(value)) {
      rows = [[value]]
    } else if (value.length > 0 && Array.isArray(value[0])) {
      rows = value
    } else if (expectedRows === 1) {
      rows = [value]
    } else if (expectedCols === 1) {
      rows = value.map((entry: any) => [entry])
    } else {
      rows = [value]
    }
    rows = rows.map((row) => (Array.isArray(row) ? row : [row]).map(cellToText))
    return { ok: true, rows: rows }
  }

  try {
    if (loginDetected()) return { loginRequired: true }
    if (step === 'probe') return { ready: true }
    if (step === 'read') {
      const sheetName = String((arg && arg.sheetName) || '')
      if (!sheetName) {
        const listed = await readNames()
        if (listed.pending) return { pending: true }
        return { ok: true, sheets: listed.names }
      }
      return { ok: false, error: '未知步骤：read' }
    }
    if (step === 'sheetInfo') {
      const found = await findSheet(String((arg && arg.sheetName) || ''))
      if (found.pending) return { pending: true }
      if (found.error) return { ok: false, error: found.error }
      return await readSheetInfo(found.sheet)
    }
    if (step === 'readChunk') {
      return await readChunk(
        String((arg && arg.sheetName) || ''),
        Number(arg && arg.startRow),
        Number(arg && arg.endRow),
        Number(arg && arg.firstCol),
        Number(arg && arg.lastCol),
        Number(arg && arg.expectedRows),
        Number(arg && arg.expectedCols),
      )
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
const classifyWpsScriptError = ${classifyWpsScriptError.toString()};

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
  result = classifyWpsScriptError(String((err && err.message) || err));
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
    rowChunkSize: 2000,
  }
  const runtime = scriptRuntime(kdocsPageStep.toString(), config)
  const runFlowSource = `
async function runFlow(page) {
  const opened = await openPage(page);
  if (opened.loginRequired) return loginRequired();
  if (opened.error) return failed(opened.error);
  const infoRes = await pollStep(
    page,
    { step: 'sheetInfo', sheetName: CFG.sheetName },
    (r) => r.loginRequired || r.ok || r.error,
    CFG.pageWaitLimitMs,
  );
  if (infoRes && infoRes.loginRequired) return loginRequired();
  if (!infoRes || !infoRes.ok) {
    if (infoRes && infoRes.pending) return failed('未找到金山文档表格接口，请确认已在 WPS 环境中登录并可打开该表格');
    return failed((infoRes && infoRes.error) || '读取金山文档子表失败');
  }
  const info = infoRes.info || {};
  const firstRow = Number(info.firstRow || 1);
  const firstCol = Number(info.firstCol || 1);
  const rowCount = Number(info.rowCount || 0);
  const colCount = Number(info.colCount || 0);
  if (rowCount <= 0 || colCount <= 0) return failed('子表为空：' + CFG.sheetName);
  const lastRow = firstRow + rowCount - 1;
  const lastCol = firstCol + colCount - 1;
  if (CFG.headerRow < firstRow || CFG.headerRow > lastRow) {
    return failed('第 ' + CFG.headerRow + ' 行表头不存在');
  }
  const readRange = async (startRow, endRow) => {
    const res = await runStep(page, {
      step: 'readChunk',
      sheetName: CFG.sheetName,
      startRow: startRow,
      endRow: endRow,
      firstCol: firstCol,
      lastCol: lastCol,
      expectedRows: endRow - startRow + 1,
      expectedCols: colCount,
    });
    if (res && res.loginRequired) return { loginRequired: true };
    if (!res || !res.ok) {
      if (res && res.pending) return { error: '未找到金山文档表格接口，请确认已在 WPS 环境中登录并可打开该表格' };
      return { error: (res && res.error) || '读取金山文档单元格失败' };
    }
    return { rows: Array.isArray(res.rows) ? res.rows : [] };
  };
  const headerRead = await readRange(CFG.headerRow, CFG.headerRow);
  if (headerRead.loginRequired) return loginRequired();
  if (headerRead.error) return failed(headerRead.error);
  const headerRow = headerRead.rows[0] || [];
  const headerCheck = resolveHeaderColumns(headerRow, CFG.columns);
  if (!headerCheck.ok) return failed('表头缺失：' + headerCheck.missing.join('、'));
  const allRows = [];
  let skippedInvalidDate = 0;
  let skippedOtherMonth = 0;
  const dataStart = Math.max(CFG.headerRow + 1, firstRow);
  const chunkSize = Math.max(1, Number(CFG.rowChunkSize || 2000));
  for (let startRow = dataStart; startRow <= lastRow; startRow += chunkSize) {
    const endRow = Math.min(lastRow, startRow + chunkSize - 1);
    const chunkRead = await readRange(startRow, endRow);
    if (chunkRead.loginRequired) return loginRequired();
    if (chunkRead.error) return failed(chunkRead.error);
    const mapped = buildWpsPurchaseRows({
      headerRow: headerRow,
      dataRows: chunkRead.rows,
      mapping: CFG.columns,
      period: CFG.period,
      storeName: CFG.storeName,
    });
    if (!mapped.ok) return failed('表头缺失：' + mapped.missing.join('、'));
    for (const row of mapped.rows) allRows.push(row);
    skippedInvalidDate += mapped.skippedInvalidDate;
    skippedOtherMonth += mapped.skippedOtherMonth;
  }
  console.log('[wps-purchase] rows=' + allRows.length + ' skippedOtherMonth=' + skippedOtherMonth + ' skippedInvalidDate=' + skippedInvalidDate);
  try {
    const fsp = await loadFs();
    const safeStore = String(CFG.storeName || 'store').replace(/[\\\\/:*?"<>|]+/g, '_').trim() || 'store';
    const name = safeStore + '-' + CFG.period + '.json';
    const outPath = CFG.outDir + '/' + name;
    await fsp.writeFile(outPath, JSON.stringify(allRows, null, 2), 'utf8');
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
  previewRows?: number
}): string {
  const config = {
    taskSpaceName: input.taskSpaceName,
    profileDirName: input.profileDirName,
    url: input.url,
    sheetName: String(input.sheetName ?? ''),
    headerRow: positiveNumber(input.headerRow, 1),
    previewRows: Math.max(0, Math.floor(Number(input.previewRows) || 0)),
    loginMessage: LOGIN_MESSAGE,
    pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
    pageWaitLimitMs: DEFAULT_PAGE_WAIT_LIMIT_MS,
    rowChunkSize: 2000,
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
    if (!read || !read.ok) {
      if (read && read.pending) return failed('未找到金山文档表格接口，请确认已在 WPS 环境中登录并可打开该表格');
      return failed((read && read.error) || '读取金山文档子表列表失败');
    }
    return { status: 'ok', downloads: [], data: { sheets: Array.isArray(read.sheets) ? read.sheets : [] } };
  }
  const infoRes = await pollStep(
    page,
    { step: 'sheetInfo', sheetName: CFG.sheetName },
    (r) => r.loginRequired || r.ok || r.error,
    CFG.pageWaitLimitMs,
  );
  if (infoRes && infoRes.loginRequired) return loginRequired();
  if (!infoRes || !infoRes.ok) {
    if (infoRes && infoRes.pending) return failed('未找到金山文档表格接口，请确认已在 WPS 环境中登录并可打开该表格');
    return failed((infoRes && infoRes.error) || '读取金山文档表头失败');
  }
  const info = infoRes.info || {};
  const firstRow = Number(info.firstRow || 1);
  const firstCol = Number(info.firstCol || 1);
  const rowCount = Number(info.rowCount || 0);
  const colCount = Number(info.colCount || 0);
  const lastRow = firstRow + rowCount - 1;
  if (CFG.previewRows > 0) {
    if (rowCount <= 0 || colCount <= 0) {
      return { status: 'ok', downloads: [], data: { firstRow: firstRow, rows: [] } };
    }
    const previewEnd = Math.min(lastRow, firstRow + CFG.previewRows - 1);
    const preview = await runStep(page, {
      step: 'readChunk',
      sheetName: CFG.sheetName,
      startRow: firstRow,
      endRow: previewEnd,
      firstCol: firstCol,
      lastCol: firstCol + colCount - 1,
      expectedRows: previewEnd - firstRow + 1,
      expectedCols: colCount,
    });
    if (preview && preview.loginRequired) return loginRequired();
    if (!preview || !preview.ok) {
      if (preview && preview.pending) return failed('未找到金山文档表格接口，请确认已在 WPS 环境中登录并可打开该表格');
      return failed((preview && preview.error) || '读取金山文档前几行失败');
    }
    const previewData = Array.isArray(preview.rows) ? preview.rows : [];
    return { status: 'ok', downloads: [], data: { firstRow: firstRow, rows: previewData } };
  }
  if (rowCount <= 0 || colCount <= 0 || CFG.headerRow < firstRow || CFG.headerRow > lastRow) {
    return failed('第 ' + CFG.headerRow + ' 行表头不存在');
  }
  const read = await runStep(page, {
    step: 'readChunk',
    sheetName: CFG.sheetName,
    startRow: CFG.headerRow,
    endRow: CFG.headerRow,
    firstCol: firstCol,
    lastCol: firstCol + colCount - 1,
    expectedRows: 1,
    expectedCols: colCount,
  });
  if (read && read.loginRequired) return loginRequired();
  if (!read || !read.ok) {
    if (read && read.pending) return failed('未找到金山文档表格接口，请确认已在 WPS 环境中登录并可打开该表格');
    return failed((read && read.error) || '读取金山文档表头失败');
  }
  const rows = Array.isArray(read.rows) ? read.rows : [];
  const headerRow = rows[0] || [];
  const columns = [];
  for (const cell of headerRow) {
    const text = cellText(cell);
    if (text !== '') columns.push(text);
  }
  if (columns.length === 0) return failed('第 ' + CFG.headerRow + ' 行表头为空');
  return { status: 'ok', downloads: [], data: { columns: columns } };
}
`
  return runtime.replace('async function openPage(page)', runFlowSource + '\nasync function openPage(page)')
}
