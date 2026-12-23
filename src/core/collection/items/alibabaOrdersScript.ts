import type { ScriptContext } from '../types'
import {
  classifyAlibabaExportStatus,
  isLoginErrorMessage,
  parseAlibabaExportResponse,
  parseLocalDateTime,
  selectAlibabaExportRecord,
} from './alibabaOrdersPure'
import { monthPeriodRange } from './periodRange'

const ORDER_LIST_URL =
  'https://air.1688.com/app/ctf-page/trade-order-list/buyer-order-list.html'
const LOGIN_MESSAGE = '阿里巴巴登录已失效，请在环境中重新登录'

const DEFAULT_POLLING = {
  probeIntervalMs: 1000,
  probeTimeoutMs: 30000,
  searchPollIntervalMs: 500,
  searchWaitLimitMs: 60000,
  exportRequestPollIntervalMs: 300,
  exportRequestWaitLimitMs: 15000,
  exportRecordPollIntervalMs: 3000,
  exportRecordWaitLimitMs: 300000,
} as const

type PollingKey = keyof typeof DEFAULT_POLLING

function positiveNumber(value: unknown, fallback: number): number {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
}

function resolvePolling(params: Record<string, unknown>): Record<PollingKey, number> {
  const result = { ...DEFAULT_POLLING } as Record<PollingKey, number>
  for (const key of Object.keys(DEFAULT_POLLING) as PollingKey[]) {
    result[key] = positiveNumber(params[key], DEFAULT_POLLING[key])
  }
  return result
}

/**
 * In-page step dispatcher. Its source is passed to `page.evaluate`, so it must be
 * fully self-contained (no outer references, no template literals) and receives all
 * inputs through `arg`. Only visible elements (non-zero bounding rect) are clicked
 * because 1688 mounts duplicate export dialog components in its header and footer.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function stepFn(arg: Record<string, any>): Promise<any> {
  function walk(root: any, visit: (el: any) => boolean | void): boolean {
    const children = root && root.children ? root.children : []
    for (let i = 0; i < children.length; i++) {
      const el = children[i]
      if (visit(el) === true) return true
      if (el.shadowRoot && walk(el.shadowRoot, visit) === true) return true
      if (walk(el, visit) === true) return true
    }
    return false
  }
  function isVisible(el: any): boolean {
    if (!el || typeof el.getBoundingClientRect !== 'function') return false
    const rect = el.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  }
  function textOf(el: any): string {
    return String((el && el.textContent) || '').trim()
  }
  function findVisibleButton(label: string): any {
    let found: any = null
    walk(document, (el) => {
      if (el.tagName === 'Q-BUTTON' && textOf(el) === label && isVisible(el)) {
        found = el
        return true
      }
      return false
    })
    return found
  }
  function findService(): any {
    let svc: any = null
    walk(document, (el) => {
      const candidate = el.orderListService
      if (
        candidate &&
        typeof candidate.searchOrders === 'function' &&
        typeof candidate.changeParams === 'function'
      ) {
        svc = candidate
        return true
      }
      return false
    })
    return svc
  }
  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms))
  }
  function hostPath(urlText: string): string {
    try {
      const u = new URL(String(urlText || ''))
      return u.hostname + u.pathname
    } catch (err) {
      return String(urlText || '')
    }
  }
  function hasVisibleLoginIframe(): boolean {
    let frames: any[] = []
    try {
      frames = Array.from(document.querySelectorAll('iframe'))
    } catch (err) {
      return false
    }
    for (const frame of frames) {
      if (!frame || typeof frame.getBoundingClientRect !== 'function') continue
      const rect = frame.getBoundingClientRect()
      if (!rect || rect.width <= 0 || rect.height <= 0) continue
      const right = typeof rect.right === 'number' ? rect.right : rect.left + rect.width
      const bottom = typeof rect.bottom === 'number' ? rect.bottom : rect.top + rect.height
      if (right <= 0 || bottom <= 0) continue
      let style: any = null
      try {
        const doc = frame.ownerDocument || document
        const win = doc.defaultView || window
        style = win && win.getComputedStyle ? win.getComputedStyle(frame) : null
      } catch (err) {
        style = null
      }
      if (
        style &&
        (style.display === 'none' ||
          style.visibility === 'hidden' ||
          style.visibility === 'collapse' ||
          style.opacity === '0')
      ) {
        continue
      }
      let src = ''
      try {
        src = String(frame.getAttribute('src') || frame.src || '').trim()
      } catch (err) {
        src = ''
      }
      if (!src || /^(about:|javascript:|data:)/i.test(src)) continue
      if (/login|passport|sso|signin/i.test(hostPath(src))) return true
    }
    return false
  }

  const step = String((arg && arg.step) || '')

  if (step === 'probeOrdersPage') {
    const href = String(location.href || '')
    const title = String(document.title || '')
    const svc = findService()
    const exportButton = findVisibleButton('导出当前条件')
    // 登录页可能整体跳转到 login.*，也可能在当前页内嵌跨域登录 iframe（如 1688 探测页）；
    // 后者顶层 document 查不到密码框，必须检查可见 iframe，否则会被误判为加载超时。
    const loginByUrl = /login|passport|sso|signin/i.test(hostPath(href))
    const loginByTitle = /登录|sign\s*in|log\s*in/i.test(title)
    if (loginByUrl || hasVisibleLoginIframe() || (!svc && loginByTitle)) {
      return { ready: false, loginRequired: true, url: href, title }
    }
    return { ready: !!svc && !!exportButton, loginRequired: false, url: href, title }
  }

  if (step === 'installHooks') {
    const state = (window as any).__wbAlibaba || {}
    state.exportResponse = null
    state.toast = ''
    state.search = null
    ;(window as any).__wbAlibaba = state
    if (!(window as any).__wbAlibabaHooksInstalled) {
      ;(window as any).__wbAlibabaHooksInstalled = true
      const XHR = XMLHttpRequest.prototype as any
      const origOpen = XHR.open
      const origSend = XHR.send
      XHR.open = function (this: any) {
        this.__wbAlibabaUrl = String(arguments[1] || '')
        return origOpen.apply(this, arguments)
      }
      XHR.send = function (this: any, body: any) {
        const self = this
        const bodyText = typeof body === 'string' ? body : ''
        if (bodyText.indexOf('OrderExportDataLineService.buyerExportOrder') >= 0) {
          const finish = (error: string) => {
            const store = (window as any).__wbAlibaba || {}
            let status = 0
            let text = ''
            try {
              status = Number(self.status) || 0
              text = String(self.responseText || '')
            } catch (_err) {
              // ignore response access failures
            }
            store.exportResponse = {
              done: true,
              status,
              responseText: text.slice(0, 20000),
              error: String(error || ''),
            }
            ;(window as any).__wbAlibaba = store
          }
          self.addEventListener('load', () => finish(''))
          self.addEventListener('error', () => finish('网络错误'))
          self.addEventListener('timeout', () => finish('请求超时'))
        }
        return origSend.apply(this, arguments)
      }
      try {
        const quark = (window as any).Quark
        if (quark && quark.Toast && typeof quark.Toast.fail === 'function') {
          const origFail = quark.Toast.fail.bind(quark.Toast)
          quark.Toast.fail = function (message: any) {
            const store = (window as any).__wbAlibaba || {}
            store.toast = String(message || '')
            ;(window as any).__wbAlibaba = store
            return origFail(message)
          }
        }
      } catch (_err) {
        // Toast hook is best effort.
      }
    }
    return { ok: true }
  }

  if (step === 'startSearch') {
    const svc = findService()
    if (!svc) return { ok: false, error: '未找到订单搜索组件' }
    const startDate = String(arg.startDate || '')
    const endDate = String(arg.endDate || '')
    const store = (window as any).__wbAlibaba || {}
    const searchState = { done: false, error: '', total: 0, searched: false }
    store.search = searchState
    ;(window as any).__wbAlibaba = store
    try {
      svc.changeParams({ orderDate: null, startDate, endDate })
      let attempts = 0
      const runSearch = () => {
        attempts += 1
        Promise.resolve()
          .then(() => svc.searchOrders())
          .then(
            () => {
              const errObj = svc.error
              const error = errObj ? String(errObj.errorMessage || errObj.message || errObj) : ''
              const sp = svc.searchedParams || {}
              const searched =
                String(sp.startDate || '') === startDate && String(sp.endDate || '') === endDate
              // 页面初次加载的默认查询可能仍在进行，使本次 searchOrders 提前返回而未生效；
              // 稍后重试直到目标账期成为 searchedParams。
              if (!error && !searched && attempts < 10) {
                setTimeout(runSearch, 400)
                return
              }
              searchState.error = error
              searchState.total = Number(svc.total || 0)
              searchState.searched = searched && !error
              searchState.done = true
            },
            (err: any) => {
              searchState.error = String((err && err.message) || err)
              searchState.done = true
            },
          )
      }
      runSearch()
      return { ok: true }
    } catch (err: any) {
      return { ok: false, error: String((err && err.message) || err) }
    }
  }

  if (step === 'readSearchResult') {
    const store = (window as any).__wbAlibaba || {}
    const s = store.search || { done: false, error: '', total: 0, searched: false }
    return {
      done: !!s.done,
      error: String(s.error || ''),
      total: Number(s.total || 0),
      searched: !!s.searched,
    }
  }

  if (step === 'openExportDialog') {
    const exportButton = findVisibleButton('导出当前条件')
    if (!exportButton) return { ok: false, error: '未找到导出当前条件按钮' }
    exportButton.click()
    let waited = 0
    while (waited < 5000) {
      if (findVisibleButton('生成新报表')) return { ok: true }
      await sleep(200)
      waited += 200
    }
    return { ok: false, error: '未找到生成新报表按钮' }
  }

  if (step === 'clickGenerateExport') {
    const generateButton = findVisibleButton('生成新报表')
    if (!generateButton) return { ok: false, error: '未找到生成新报表按钮' }
    const store = (window as any).__wbAlibaba || {}
    store.exportResponse = null
    store.toast = ''
    ;(window as any).__wbAlibaba = store
    generateButton.click()
    return { ok: true }
  }

  if (step === 'readExportRequest') {
    const store = (window as any).__wbAlibaba || {}
    const resp = store.exportResponse
    const toast = String(store.toast || '')
    if (!resp || !resp.done) {
      return { done: false, status: 0, responseText: '', error: '', toast }
    }
    return {
      done: true,
      status: Number(resp.status || 0),
      responseText: String(resp.responseText || ''),
      error: String(resp.error || ''),
      toast,
    }
  }

  if (step === 'refreshAndReadRecords') {
    const refreshButton = findVisibleButton('刷新')
    if (!refreshButton) return { dialogVisible: false, rows: [] }
    refreshButton.click()
    await sleep(1000)
    const rows: {
      createdAt: string
      finishedAt: string
      status: string
      href: string
    }[] = []
    walk(document, (el) => {
      const cls = typeof el.className === 'string' ? el.className : ''
      if (cls.indexOf('export-record-tr') < 0 || !isVisible(el)) return false
      const cells = el.querySelectorAll('q-table-td')
      if (!cells || cells.length < 3) return false
      const link = el.querySelector('a')
      rows.push({
        createdAt: String((cells[0] && cells[0].textContent) || '').trim(),
        finishedAt: String((cells[1] && cells[1].textContent) || '').trim(),
        status: String((cells[2] && cells[2].textContent) || '').trim(),
        href: link ? String(link.href || '') : '',
      })
      return false
    })
    return { dialogVisible: true, rows }
  }

  return { ok: false, error: 'unknown step: ' + step }
}

/** 阿里巴巴（1688）订单明细：在 EGO profile 中按账期筛选并导出当前条件的全部订单。 */
export function buildAlibabaOrdersScript(ctx: ScriptContext): string {
  const period = String(ctx.params.period ?? '')
  const range = monthPeriodRange(period)
  const config = {
    taskSpaceName: ctx.taskSpaceName,
    profileDirName: ctx.profileDirName,
    period,
    outDir: ctx.outDir,
    fileNameBase: `alibaba-orders-${period}`,
    orderListUrl: ORDER_LIST_URL,
    startDate: range.startDate,
    endDate: range.endDate,
    loginMessage: LOGIN_MESSAGE,
    polling: resolvePolling(ctx.params),
  }
  const helperSource = [
    parseLocalDateTime,
    parseAlibabaExportResponse,
    classifyAlibabaExportStatus,
    selectAlibabaExportRecord,
    isLoginErrorMessage,
  ]
    .map((fn) => fn.toString())
    .join('\n')

  return `${helperSource}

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
const stepFn = ${stepFn.toString()};
const runStep = (page, arg) => page.evaluate(stepFn, arg);

async function runFlow(page) {
  await page.goto(CFG.orderListUrl);

  let ready = false;
  const probeDeadline = Date.now() + CFG.polling.probeTimeoutMs;
  while (true) {
    const probe = await runStep(page, { step: 'probeOrdersPage' });
    if (probe && probe.loginRequired) return loginRequired();
    if (probe && probe.ready) {
      ready = true;
      break;
    }
    if (Date.now() >= probeDeadline) break;
    await sleep(CFG.polling.probeIntervalMs);
  }
  if (!ready) return failed('阿里巴巴订单页面加载超时');

  await runStep(page, { step: 'installHooks' });

  const started = await runStep(page, {
    step: 'startSearch',
    startDate: CFG.startDate,
    endDate: CFG.endDate,
  });
  if (!started || !started.ok) {
    const message = String((started && started.error) || '');
    if (isLoginErrorMessage(message)) return loginRequired();
    return failed('阿里巴巴订单查询失败：' + (message || '未知错误'));
  }

  let searchFinished = false;
  const searchDeadline = Date.now() + CFG.polling.searchWaitLimitMs;
  while (true) {
    const state = await runStep(page, { step: 'readSearchResult' });
    if (state && state.done) {
      const message = String(state.error || '');
      if (message) {
        if (isLoginErrorMessage(message)) return loginRequired();
        return failed('阿里巴巴订单查询失败：' + message);
      }
      if (!state.searched) return failed('阿里巴巴订单账期条件未生效');
      searchFinished = true;
      break;
    }
    if (Date.now() >= searchDeadline) break;
    await sleep(CFG.polling.searchPollIntervalMs);
  }
  if (!searchFinished) return failed('阿里巴巴订单查询超时');

  const opened = await runStep(page, { step: 'openExportDialog' });
  if (!opened || !opened.ok) {
    return failed('打开阿里巴巴导出弹窗失败：' + String((opened && opened.error) || '未知错误'));
  }
  const generated = await runStep(page, { step: 'clickGenerateExport' });
  if (!generated || !generated.ok) {
    const message = String((generated && generated.error) || '');
    if (isLoginErrorMessage(message)) return loginRequired();
    return failed('创建阿里巴巴导出任务失败：' + (message || '未知错误'));
  }

  let createdAtMs = null;
  const exportDeadline = Date.now() + CFG.polling.exportRequestWaitLimitMs;
  while (true) {
    const response = await runStep(page, { step: 'readExportRequest' });
    if (response && response.done) {
      const netError = String(response.error || '');
      if (netError) return failed('创建阿里巴巴导出任务失败：' + netError);
      const parsed = parseAlibabaExportResponse(response.responseText);
      if (parsed.ok && parsed.createdAtMs !== null) {
        createdAtMs = parsed.createdAtMs;
        break;
      }
      const message = String(response.toast || '') || parsed.error || '导出接口响应无效';
      if (isLoginErrorMessage(message)) return loginRequired();
      return failed('创建阿里巴巴导出任务失败：' + message);
    }
    if (Date.now() >= exportDeadline) break;
    await sleep(CFG.polling.exportRequestPollIntervalMs);
  }
  if (createdAtMs === null) return failed('创建阿里巴巴导出任务超时');

  let href = '';
  let lastStatus = '';
  const recordsDeadline = Date.now() + CFG.polling.exportRecordWaitLimitMs;
  while (true) {
    const recordState = await runStep(page, { step: 'refreshAndReadRecords' });
    const rows = recordState && Array.isArray(recordState.rows) ? recordState.rows : [];
    const row = selectAlibabaExportRecord(rows, createdAtMs);
    if (row) {
      const status = String(row.status || '');
      lastStatus = status;
      const kind = classifyAlibabaExportStatus(status);
      if (kind === 'failed') return failed('阿里巴巴导出失败：' + status);
      if (kind === 'ready' && row.href) {
        href = String(row.href);
        break;
      }
    }
    if (Date.now() >= recordsDeadline) break;
    await sleep(CFG.polling.exportRecordPollIntervalMs);
  }
  if (!href) {
    return failed(
      '等待阿里巴巴导出任务超时（' +
        Math.round(CFG.polling.exportRecordWaitLimitMs / 1000) +
        ' 秒）' +
        (lastStatus ? '，当前状态：' + lastStatus : ''),
    );
  }

  try {
    const fsp = await loadFs();
    const response = await fetch(href);
    if (!response || !response.ok) {
      return failed(
        '下载阿里巴巴导出文件失败：HTTP ' + String(response && response.status ? response.status : '未知'),
      );
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length < 2 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
      return failed('下载阿里巴巴导出文件失败：文件不是有效的 Excel');
    }
    const name = CFG.fileNameBase + '.xlsx';
    const outPath = CFG.outDir + '/' + name;
    await fsp.writeFile(outPath, bytes);
    return { status: 'ok', downloads: [{ path: outPath, name: name }] };
  } catch (err) {
    return failed('下载阿里巴巴导出文件失败：' + String((err && err.message) || err));
  }
}

let task = null;
let result;
try {
  task = await createTaskSpace(CFG.taskSpaceName, { profileId: CFG.profileDirName });
  const page = task.page('p1');
  result = await runFlow(page);
} catch (err) {
  result = failed('阿里巴巴订单采集失败：' + String((err && err.message) || err));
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
