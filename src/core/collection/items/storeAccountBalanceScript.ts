import type { ScriptContext } from '../types'
import { monthPeriodRange } from './periodRange'
import {
  lookbackStartDate,
  normalizeMoney,
  parseTableDateTime,
  selectLatestBalance,
  selectSettlementBalance,
} from './storeAccountBalancePure'

const SETTLEMENT_URL =
  'https://myseller.taobao.com/home.htm/whale-accountant/pay/capital/home?active=fund_month'
const DEPOSIT_URL = 'https://jibu.taobao.com/?onlybill=true&nolayout=true#/home'
const LOGIN_MESSAGE = '店铺账号登录已失效，请在环境中重新登录'
const DEFAULT_POLL_INTERVAL_MS = 500
const DEFAULT_PAGE_WAIT_LIMIT_MS = 30000

function positiveNumber(value: unknown, fallback: number): number {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
}

function wanxiangtaiUrl(startDate: string, endDate: string, variant: number): string {
  return (
    'https://one.alimama.com/index.html?wbRun=' +
    variant +
    '#!/account/detail?currentPage=1&cashStart=' +
    startDate +
    '&cashEnd=' +
    endDate
  )
}

/**
 * In-page step dispatcher. Its source is passed to `page.evaluate`, so it must be
 * fully self-contained (no outer references, no template literals) and receives all
 * inputs through `arg`.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function stepFn(arg: Record<string, any>): Promise<any> {
  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, ms))
  const step = String((arg && arg.step) || '')

  function textOf(el: any): string {
    if (!el) return ''
    const raw = el.innerText !== undefined && el.innerText !== null ? el.innerText : el.textContent
    return String(raw || '')
      .replace(/\s+/g, ' ')
      .trim()
  }
  function isVisible(el: any): boolean {
    if (!el || typeof el.getBoundingClientRect !== 'function') return false
    const rect = el.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  }
  function clickEl(el: any): boolean {
    if (!el) return false
    try {
      if (typeof el.click === 'function') {
        el.click()
        return true
      }
      el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      return true
    } catch (err) {
      return false
    }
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
  function loginDetected(): boolean {
    let href = ''
    let title = ''
    try {
      href = String(location.href || '')
    } catch (err) {}
    try {
      title = String(document.title || '')
    } catch (err) {}
    // 千牛店铺登录页地址为 loginmyseller.taobao.com，且表单在跨域 iframe 内；
    // 不能只匹配 login.taobao.com 或顶层密码框。
    if (/login|passport|sso|signin/i.test(hostPath(href))) return true
    if (/登录|sign\s*in|log\s*in/i.test(title)) return true
    if (hasVisibleLoginIframe()) return true
    try {
      const inputs = Array.from(
        document.querySelectorAll(
          '#fm-login-id, input[name="fm-login-id"], input[name="loginId"], input[name="login-password"], input[name="fm-login-password"], input[name="loginPassword"]',
        ),
      )
      for (const input of inputs) {
        const rect = input.getBoundingClientRect()
        const right = typeof rect.right === 'number' ? rect.right : rect.left + rect.width
        const bottom = typeof rect.bottom === 'number' ? rect.bottom : rect.top + rect.height
        if (rect.width > 0 && rect.height > 0 && right > 0 && bottom > 0) return true
      }
    } catch (err) {}
    return false
  }
  function inputValue(placeholder: string): string {
    try {
      const el = document.querySelector(
        'input[placeholder="' + placeholder + '"]',
      ) as HTMLInputElement | null
      return el ? String(el.value || '') : ''
    } catch (err) {
      return ''
    }
  }
  function rowCellTexts(tr: any): string[] {
    try {
      return Array.from(tr.querySelectorAll('th,td')).map((cell: any) => textOf(cell))
    } catch (err) {
      return []
    }
  }
  function allRows(): string[][] {
    const out: string[][] = []
    try {
      const trs = Array.from(document.querySelectorAll('tr'))
      for (const tr of trs) {
        const cells = rowCellTexts(tr)
        if (cells.length > 0) out.push(cells)
      }
    } catch (err) {}
    return out
  }
  function bodyText(): string {
    try {
      return String((document.body && document.body.innerText) || '')
    } catch (err) {
      return ''
    }
  }
  function findButton(label: string): any {
    let found: any = null
    try {
      const list = Array.from(document.querySelectorAll('button'))
      for (const b of list) {
        if (textOf(b) === label && isVisible(b)) {
          found = b
          break
        }
      }
      if (!found) {
        for (const b of list) {
          if (textOf(b) === label) {
            found = b
            break
          }
        }
      }
    } catch (err) {}
    return found
  }
  function findHeaderRow(requiredTexts: string[]): string[] {
    const rows = allRows()
    for (const cells of rows) {
      let all = true
      for (const required of requiredTexts) {
        let hit = false
        for (const cell of cells) {
          if (cell.indexOf(required) >= 0) {
            hit = true
            break
          }
        }
        if (!hit) {
          all = false
          break
        }
      }
      if (all) return cells
    }
    return []
  }
  function visibleOverlay(): any {
    try {
      const list = Array.from(document.querySelectorAll('.next-date-picker2-overlay'))
      for (const o of list) {
        if (isVisible(o)) return o
      }
    } catch (err) {}
    return null
  }
  function countResources(fragment: string): number {
    try {
      const entries = performance.getEntriesByType('resource')
      let count = 0
      for (const e of entries) {
        if (String(e.name || '').indexOf(fragment) >= 0) count += 1
      }
      return count
    } catch (err) {
      return 0
    }
  }
  async function waitForNewResource(
    fragment: string,
    before: number,
    timeoutMs: number,
  ): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      if (countResources(fragment) > before) return true
      if (Date.now() >= deadline) return false
      await sleep(150)
    }
  }

  if (step === 'probeSettlement') {
    if (loginDetected()) return { loginRequired: true, ready: false }
    const startInput = document.querySelector('input[placeholder="起始日期"]')
    const endInput = document.querySelector('input[placeholder="结束日期"]')
    const searchBtn = findButton('搜索')
    const hasMonthTab = bodyText().indexOf('月汇总') >= 0
    return {
      loginRequired: false,
      ready: !!startInput && !!endInput && !!searchBtn && hasMonthTab,
    }
  }

  if (step === 'pickSettlementMonth') {
    if (loginDetected()) return { loginRequired: true, ok: false, error: '' }
    const period = String((arg && arg.period) || '')
    const targetYear = Number(period.slice(0, 4))
    const startInput = document.querySelector(
      'input[placeholder="起始日期"]',
    ) as HTMLInputElement | null
    if (!startInput) return { ok: false, error: '未找到入账日期输入框' }
    const findCell = (title: string): any => {
      const o = visibleOverlay()
      if (!o) return null
      const cells: any[] = Array.from(o.querySelectorAll('td.next-calendar2-cell'))
      for (const c of cells) {
        if (c.getAttribute('title') === title && isVisible(c)) return c
      }
      return null
    }
    if (!visibleOverlay()) {
      try {
        startInput.focus()
      } catch (err) {}
      clickEl(startInput)
      const openDeadline = Date.now() + 3000
      while (!visibleOverlay() && Date.now() < openDeadline) await sleep(150)
    }
    if (!visibleOverlay()) return { ok: false, error: '未弹出月份选择面板' }
    for (let attempt = 0; attempt < 16; attempt++) {
      if (findCell(period)) break
      const o = visibleOverlay()
      if (!o) return { ok: false, error: '月份选择面板已关闭' }
      const headers: any[] = Array.from(o.querySelectorAll('.next-calendar2-header'))
      const years: number[] = []
      for (const h of headers) {
        const m = /(\d{4})年/.exec(textOf(h))
        if (m) years.push(Number(m[1]))
      }
      if (years.length === 0) break
      let minYear = years[0]
      let maxYear = years[0]
      for (const y of years) {
        if (y < minYear) minYear = y
        if (y > maxYear) maxYear = y
      }
      let btn: any = null
      if (targetYear < minYear && headers[0]) {
        btn = headers[0].querySelector('.next-calendar2-header-left-btn')
      } else if (targetYear > maxYear && headers[headers.length - 1]) {
        btn = headers[headers.length - 1].querySelector('.next-calendar2-header-right-btn')
      } else {
        break
      }
      if (!btn) break
      clickEl(btn)
      await sleep(250)
    }
    let cell = findCell(period)
    if (!cell) return { ok: false, error: '未找到账期月份：' + period }
    clickEl(cell)
    await sleep(350)
    cell = findCell(period)
    if (!cell) return { ok: false, error: '月份选择面板未保持在结束日期选择状态' }
    clickEl(cell)
    await sleep(350)
    const startVal = inputValue('起始日期')
    const endVal = inputValue('结束日期')
    if (startVal !== period || endVal !== period) {
      return { ok: false, error: '月份选择未生效：' + startVal + ' ~ ' + endVal }
    }
    if (visibleOverlay()) {
      try {
        document.body.click()
      } catch (err) {}
    }
    return { ok: true, start: startVal, end: endVal }
  }

  if (step === 'searchSettlement') {
    if (loginDetected()) return { loginRequired: true, ok: false, error: '' }
    const btn = findButton('搜索')
    if (!btn) return { ok: false, error: '未找到搜索按钮' }
    const before = countResources('fund.bill.query')
    clickEl(btn)
    await waitForNewResource('fund.bill.query', before, 4000)
    await sleep(400)
    return { ok: true, error: '' }
  }

  if (step === 'readSettlement') {
    if (loginDetected()) return { loginRequired: true, ready: false, headers: [], rows: [] }
    const headers = findHeaderRow(['日期', '期末余额'])
    const periodKey = String((arg && arg.period) || '').replace('-', '')
    const rows: string[][] = []
    let hasPeriodRow = false
    for (const cells of allRows()) {
      if (cells.length < 2) continue
      if (!/^\d{6}$/.test(cells[0])) continue
      rows.push(cells)
      if (cells[0] === periodKey) hasPeriodRow = true
    }
    const text = bodyText()
    const empty = text.indexOf('没有数据') >= 0 || text.indexOf('暂无数据') >= 0
    const ready = headers.length > 0 && (hasPeriodRow || empty)
    return { loginRequired: false, ready, headers, rows }
  }

  if (step === 'readWanxiangtai') {
    if (loginDetected()) {
      return { loginRequired: true, ready: false, headers: [], rows: [], empty: false, rangeError: false }
    }
    const text = bodyText()
    const headers = findHeaderRow(['记账时间', '操作后余额'])
    const rows: string[][] = []
    for (const cells of allRows()) {
      if (cells.length < 6) continue
      if (!/^\d{4}-\d{2}-\d{2}/.test(cells[0])) continue
      rows.push(cells)
    }
    const empty =
      text.indexOf('暂无相关数据') >= 0 ||
      text.indexOf('暂无数据') >= 0 ||
      text.indexOf('没有数据') >= 0
    // The page shows preset labels such as 「上月」 instead of explicit dates for recent
    // months, so readiness only relies on the table (or the empty placeholder) being rendered.
    // Each query navigates with a fresh document URL (wbRun variant), so no stale DOM remains.
    const rangeError = text.indexOf('起止时间不可超过1年') >= 0
    const ready = (headers.length > 0 && rows.length > 0) || (rows.length === 0 && empty)
    return { loginRequired: false, ready, headers, rows, empty, rangeError }
  }

  if (step === 'probeDeposit') {
    if (loginDetected()) return { loginRequired: true, ready: false }
    const hasStart = !!document.querySelector('input[placeholder="开始"]')
    const hasEnd = !!document.querySelector('input[placeholder="结束"]')
    const headers = findHeaderRow(['完成时间', '现金总余额'])
    return { loginRequired: false, ready: hasStart && hasEnd && headers.length > 0 }
  }

  if (step === 'pickDepositRange') {
    if (loginDetected()) return { loginRequired: true, ok: false, error: '' }
    const startDate = String((arg && arg.startDate) || '')
    const endDate = String((arg && arg.endDate) || '')
    const startInput = document.querySelector(
      'input[placeholder="开始"]',
    ) as HTMLInputElement | null
    if (!startInput) return { ok: false, error: '未找到开始日期输入框' }
    const headerMonths = (): string[] => {
      const o = visibleOverlay()
      if (!o) return []
      const out: string[] = []
      const headers: any[] = Array.from(o.querySelectorAll('.next-calendar2-header'))
      for (const h of headers) {
        const m = /(\d{4})年(\d{1,2})月/.exec(textOf(h))
        if (m) {
          const mm = Number(m[2])
          out.push(m[1] + '-' + (mm < 10 ? '0' + mm : String(mm)))
        }
      }
      out.sort()
      return out
    }
    const findDayCell = (title: string): any => {
      const o = visibleOverlay()
      if (!o) return null
      const cells: any[] = Array.from(o.querySelectorAll('td.next-calendar2-cell'))
      for (const c of cells) {
        if (c.getAttribute('title') === title && isVisible(c)) return c
      }
      return null
    }
    const pickDay = async (target: string): Promise<{ ok: boolean; error: string }> => {
      const targetMonth = target.slice(0, 7)
      for (let attempt = 0; attempt < 72; attempt++) {
        const cell = findDayCell(target)
        if (cell) {
          clickEl(cell)
          return { ok: true, error: '' }
        }
        const o = visibleOverlay()
        if (!o) return { ok: false, error: '日期选择面板已关闭' }
        const months = headerMonths()
        if (months.length === 0) return { ok: false, error: '未识别日期面板月份' }
        let btn: any = null
        if (targetMonth < months[0]) {
          const icon = o.querySelector('.next-calendar2-header-left-btn .next-icon-arrow-left')
          btn = icon ? icon.closest('button') : null
        } else if (targetMonth > months[months.length - 1]) {
          const headers: any[] = Array.from(o.querySelectorAll('.next-calendar2-header'))
          const last = headers[headers.length - 1]
          if (last) {
            const icon = last.querySelector(
              '.next-calendar2-header-right-btn .next-icon-arrow-right',
            )
            btn = icon ? icon.closest('button') : null
          }
        } else {
          return { ok: false, error: '日期不在当前面板：' + target }
        }
        if (!btn) return { ok: false, error: '未找到日期翻页按钮' }
        clickEl(btn)
        await sleep(80)
      }
      return { ok: false, error: '翻页次数过多，未找到日期：' + target }
    }
    if (!visibleOverlay()) {
      try {
        startInput.focus()
      } catch (err) {}
      clickEl(startInput)
      const openDeadline = Date.now() + 3000
      while (!visibleOverlay() && Date.now() < openDeadline) await sleep(150)
    }
    if (!visibleOverlay()) return { ok: false, error: '未弹出日期选择面板' }
    const first = await pickDay(startDate)
    if (!first.ok) return { loginRequired: false, ok: false, error: first.error }
    await sleep(300)
    if (!visibleOverlay()) {
      try {
        startInput.focus()
      } catch (err) {}
      clickEl(startInput)
      await sleep(300)
    }
    const second = await pickDay(endDate)
    if (!second.ok) return { loginRequired: false, ok: false, error: second.error }
    await sleep(300)
    const startVal = inputValue('开始')
    const endVal = inputValue('结束')
    if (startVal !== startDate || endVal !== endDate) {
      return { ok: false, error: '日期选择未生效：' + startVal + ' ~ ' + endVal }
    }
    if (visibleOverlay()) {
      try {
        document.body.click()
      } catch (err) {}
    }
    return { ok: true, start: startVal, end: endVal, error: '' }
  }

  if (step === 'searchDeposit') {
    if (loginDetected()) return { loginRequired: true, ok: false, error: '' }
    const btn = findButton('搜索')
    if (!btn) return { ok: false, error: '未找到搜索按钮' }
    const before = countResources('jibu.accounting.jour.get')
    clickEl(btn)
    await waitForNewResource('jibu.accounting.jour.get', before, 5000)
    await sleep(500)
    return { ok: true, error: '' }
  }

  if (step === 'readDeposit') {
    if (loginDetected()) return { loginRequired: true, ready: false, headers: [], rows: [] }
    const startDate = String((arg && arg.startDate) || '')
    const endDate = String((arg && arg.endDate) || '')
    const headers = findHeaderRow(['完成时间', '现金总余额'])
    const text = bodyText()
    const rows: string[][] = []
    let outOfRange = 0
    for (const cells of allRows()) {
      if (cells.length < 5) continue
      if (!/^\d{4}-\d{2}-\d{2}/.test(cells[0])) continue
      rows.push(cells)
      const d = cells[0].slice(0, 10)
      if (d < startDate || d > endDate) outOfRange += 1
    }
    const empty =
      text.indexOf('没有数据') >= 0 ||
      text.indexOf('暂无数据') >= 0 ||
      /共\s*0\s*条记录/.test(text)
    const inputsMatch = inputValue('开始') === startDate && inputValue('结束') === endDate
    const ready = headers.length > 0 && inputsMatch && (rows.length > 0 ? outOfRange === 0 : empty)
    return { loginRequired: false, ready, headers, rows }
  }

  return { ok: false, error: 'unknown step: ' + step }
}

/** 店铺账号账户余额：在 EGO profile 中依次抓取聚合结算账户、万相台与保证金期末余额并写出 JSON 行文件。 */
export function buildStoreAccountBalanceScript(ctx: ScriptContext): string {
  const period = String(ctx.params.period ?? '')
  const range = monthPeriodRange(period)
  const fallbackStartDate = lookbackStartDate(range.endDate)
  const config = {
    taskSpaceName: ctx.taskSpaceName,
    profileDirName: ctx.profileDirName,
    accountName: ctx.accountName,
    period,
    outDir: ctx.outDir,
    fileNameBase: 'store-account-balance-' + period,
    settlementUrl: SETTLEMENT_URL,
    depositUrl: DEPOSIT_URL,
    wanxiangtaiPrimaryUrl: wanxiangtaiUrl(range.startDate, range.endDate, 1),
    wanxiangtaiFallbackUrl: wanxiangtaiUrl(fallbackStartDate, range.endDate, 2),
    startDate: range.startDate,
    endDate: range.endDate,
    fallbackStartDate,
    loginMessage: LOGIN_MESSAGE,
    pollIntervalMs: positiveNumber(ctx.params.pollIntervalMs, DEFAULT_POLL_INTERVAL_MS),
    pageWaitLimitMs: positiveNumber(ctx.params.pageWaitLimitMs, DEFAULT_PAGE_WAIT_LIMIT_MS),
  }
  const helperSource = [
    normalizeMoney,
    parseTableDateTime,
    selectSettlementBalance,
    selectLatestBalance,
  ]
    .map((fn) => fn.toString())
    .join('\n')

  return `${helperSource}

const CFG = ${JSON.stringify(config)};
const WANXIANGTAI_SPEC = {
  dateHeader: '交易日期',
  timeHeader: '记账时间',
  balanceHeader: '操作后余额',
  dateIndex: 1,
  timeIndex: 0,
  balanceIndex: 5,
};
const DEPOSIT_SPEC = {
  dateHeader: '完成时间',
  timeHeader: '完成时间',
  balanceHeader: '现金总余额',
  dateIndex: 0,
  timeIndex: 0,
  balanceIndex: 4,
};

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

async function runFlow(page) {
  // 1. 聚合结算账户月汇总
  await gotoPage(page, CFG.settlementUrl);
  const settlementProbe = await pollStep(
    page,
    { step: 'probeSettlement' },
    (r) => r.loginRequired || r.ready,
    CFG.pageWaitLimitMs,
  );
  if (settlementProbe && settlementProbe.loginRequired) return loginRequired();
  if (!settlementProbe || !settlementProbe.ready) {
    return failed('聚合结算账户：月汇总页面加载超时');
  }
  const picked = await runStep(page, { step: 'pickSettlementMonth', period: CFG.period });
  if (picked && picked.loginRequired) return loginRequired();
  if (!picked || !picked.ok) {
    return failed('聚合结算账户：' + String((picked && picked.error) || '选择账期失败'));
  }
  const searched = await runStep(page, { step: 'searchSettlement' });
  if (searched && searched.loginRequired) return loginRequired();
  if (!searched || !searched.ok) {
    return failed('聚合结算账户：' + String((searched && searched.error) || '搜索失败'));
  }
  const settlementRead = await pollStep(
    page,
    { step: 'readSettlement', period: CFG.period },
    (r) => r.loginRequired || r.ready,
    CFG.pageWaitLimitMs,
  );
  if (settlementRead && settlementRead.loginRequired) return loginRequired();
  if (!settlementRead || !settlementRead.ready) {
    return failed('聚合结算账户：读取月汇总表格超时');
  }
  const settlement = selectSettlementBalance(
    settlementRead.headers,
    settlementRead.rows,
    CFG.period,
  );
  if (!settlement.ok) {
    const err = String(settlement.error || '未找到月汇总记录');
    return failed(
      '聚合结算账户：' + err + (err.indexOf('未找到账期') >= 0 ? '（月账单于次月10日产出）' : ''),
    );
  }
  const settlementBalance = settlement.balance;

  // 2. 万相台账户明细
  const readWanxiangtaiOnce = async (url, startDate) => {
    await gotoPage(page, url);
    return await pollStep(
      page,
      { step: 'readWanxiangtai', startDate: startDate, endDate: CFG.endDate },
      (r) => r.loginRequired || r.ready || r.rangeError,
      CFG.pageWaitLimitMs,
    );
  };
  const wanPrimary = await readWanxiangtaiOnce(CFG.wanxiangtaiPrimaryUrl, CFG.startDate);
  if (wanPrimary && wanPrimary.loginRequired) return loginRequired();
  if (!wanPrimary || wanPrimary.rangeError) {
    return failed(
      '万相台：' +
        ((wanPrimary && wanPrimary.rangeError) ? '查询起止时间不可超过1年' : '账户明细页面加载超时'),
    );
  }
  if (!wanPrimary.ready) return failed('万相台：账户明细页面加载超时');
  let wanSelection = selectLatestBalance(
    wanPrimary.headers,
    wanPrimary.rows,
    WANXIANGTAI_SPEC,
    CFG.startDate,
    CFG.endDate,
  );
  if (!wanSelection.ok && !wanSelection.error && wanSelection.total === 0) {
    const wanFallback = await readWanxiangtaiOnce(CFG.wanxiangtaiFallbackUrl, CFG.fallbackStartDate);
    if (wanFallback && wanFallback.loginRequired) return loginRequired();
    if (wanFallback && wanFallback.rangeError) {
      return failed('万相台：查询起止时间不可超过1年');
    }
    if (!wanFallback || !wanFallback.ready) {
      return failed('万相台：账户明细页面加载超时');
    }
    wanSelection = selectLatestBalance(
      wanFallback.headers,
      wanFallback.rows,
      WANXIANGTAI_SPEC,
      CFG.fallbackStartDate,
      CFG.endDate,
    );
    if (!wanSelection.ok && !wanSelection.error) {
      return failed('万相台：未找到账期 ' + CFG.period + ' 及之前一年内的交易记录');
    }
  }
  if (!wanSelection.ok) {
    return failed('万相台：' + String(wanSelection.error || '读取余额失败'));
  }
  const wanxiangtaiBalance = wanSelection.balance;

  // 3. 保证金现金账单
  await gotoPage(page, CFG.depositUrl);
  const depositProbe = await pollStep(
    page,
    { step: 'probeDeposit' },
    (r) => r.loginRequired || r.ready,
    CFG.pageWaitLimitMs,
  );
  if (depositProbe && depositProbe.loginRequired) return loginRequired();
  if (!depositProbe || !depositProbe.ready) {
    return failed('保证金：现金账单页面加载超时');
  }
  const runDepositQuery = async (startDate) => {
    const pick = await runStep(page, {
      step: 'pickDepositRange',
      startDate: startDate,
      endDate: CFG.endDate,
    });
    if (pick && pick.loginRequired) return { loginRequired: true };
    if (!pick || !pick.ok) {
      return { error: String((pick && pick.error) || '选择日期失败') };
    }
    const search = await runStep(page, { step: 'searchDeposit' });
    if (search && search.loginRequired) return { loginRequired: true };
    if (!search || !search.ok) {
      return { error: String((search && search.error) || '搜索失败') };
    }
    const read = await pollStep(
      page,
      { step: 'readDeposit', startDate: startDate, endDate: CFG.endDate },
      (r) => r.loginRequired || r.ready,
      CFG.pageWaitLimitMs,
    );
    if (read && read.loginRequired) return { loginRequired: true };
    if (!read || !read.ready) return { error: '读取保证金流水超时' };
    return { read: read };
  };
  const depositPrimary = await runDepositQuery(CFG.startDate);
  if (depositPrimary.loginRequired) return loginRequired();
  if (depositPrimary.error) return failed('保证金：' + depositPrimary.error);
  let depositSelection = selectLatestBalance(
    depositPrimary.read.headers,
    depositPrimary.read.rows,
    DEPOSIT_SPEC,
    CFG.startDate,
    CFG.endDate,
  );
  if (!depositSelection.ok && !depositSelection.error && depositSelection.total === 0) {
    const depositFallback = await runDepositQuery(CFG.fallbackStartDate);
    if (depositFallback.loginRequired) return loginRequired();
    if (depositFallback.error) return failed('保证金：' + depositFallback.error);
    depositSelection = selectLatestBalance(
      depositFallback.read.headers,
      depositFallback.read.rows,
      DEPOSIT_SPEC,
      CFG.fallbackStartDate,
      CFG.endDate,
    );
    if (!depositSelection.ok && !depositSelection.error) {
      return failed('保证金：未找到账期 ' + CFG.period + ' 及之前一年内的余额记录');
    }
  }
  if (!depositSelection.ok) {
    return failed('保证金：' + String(depositSelection.error || '读取余额失败'));
  }
  const depositBalance = depositSelection.balance;

  const row = {};
  row['店铺账号'] = CFG.accountName;
  row['月份'] = CFG.period;
  row['聚合结算账户期末余额'] = settlementBalance;
  row['万相台期末余额'] = wanxiangtaiBalance;
  row['保证金期末余额'] = depositBalance;
  try {
    const fsp = await loadFs();
    const name = CFG.fileNameBase + '.json';
    const outPath = CFG.outDir + '/' + name;
    await fsp.writeFile(outPath, JSON.stringify([row], null, 2), 'utf8');
    return { status: 'ok', downloads: [{ path: outPath, name: name }] };
  } catch (err) {
    return failed('写入采集结果失败：' + String((err && err.message) || err));
  }
}

let task = null;
let result;
try {
  task = await createTaskSpace(CFG.taskSpaceName, { profileId: CFG.profileDirName });
  const page = task.page('p1');
  result = await runFlow(page);
} catch (err) {
  result = failed('店铺账号账户余额采集失败：' + String((err && err.message) || err));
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
