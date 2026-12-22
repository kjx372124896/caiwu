import type { ScriptContext } from '../types'
import { parseExportFields, paymentPeriodRange } from './jstExportConfig'
import {
  checkFldMaps,
  classifyExportStatus,
  compareFieldSelection,
  fieldOrderMismatch,
  formatLocalDateTime,
  isOrderExportRecord,
  namesFromFldMaps,
  parseExportLogGridRows,
  parseLocalDateTime,
  recordFromExportLogJsonRow,
  selectExportRecord,
} from './jstOrdersPure'

const EXPORT_URL = 'https://gyl.scm121.com/channel/my/exportOrder'
const FIELDS_URL = 'https://gyl.scm121.com/app/order/export/exportfldmap.aspx'
const LOG_URL = 'https://gyl.scm121.com/app/common/export/export_log.aspx'
const LOGIN_MESSAGE = '聚水潭登录已失效，请在环境中重新登录'
const POLL_INTERVAL_MS = 3000
const EXPORT_LOG_WAIT_LIMIT_MS = 300000
const DOWNLOAD_WAIT_LIMIT_MS = 120000

/** 聚水潭订单：在 EGO profile 中操作“导出订单”页面（付款时间筛选 + 异步导出 + 下载 Excel）。 */
export function buildJstOrdersScript(ctx: ScriptContext): string {
  const period = String(ctx.params.period ?? '')
  const { start, end } = paymentPeriodRange(period)
  const fields = parseExportFields(String(ctx.params.exportFields ?? ''))
  const config = {
    taskSpaceName: ctx.taskSpaceName,
    profileDirName: ctx.profileDirName,
    period,
    outDir: ctx.outDir,
    fileNameBase: `jst-orders-${period}`,
    exportUrl: EXPORT_URL,
    fieldsUrl: FIELDS_URL,
    logUrl: LOG_URL,
    fields,
    start,
    end,
    loginMessage: LOGIN_MESSAGE,
    pollIntervalMs: POLL_INTERVAL_MS,
    exportLogWaitLimitMs: EXPORT_LOG_WAIT_LIMIT_MS,
    downloadWaitLimitMs: DOWNLOAD_WAIT_LIMIT_MS,
  }
  // 纯决策函数嵌入生成脚本：runFlow 在脚本顶层调用；stepFn 会被 page.evaluate 序列化，
  // 因此它用到的函数必须再嵌入 stepFn 函数体内部。单元测试直接 import 同一实现。
  const flowHelperSource = [
    classifyExportStatus,
    isOrderExportRecord,
    parseLocalDateTime,
    formatLocalDateTime,
    selectExportRecord,
  ]
    .map((fn) => fn.toString())
    .join('\n')
  const stepHelperSource = [
    recordFromExportLogJsonRow,
    parseExportLogGridRows,
    namesFromFldMaps,
    compareFieldSelection,
    fieldOrderMismatch,
    checkFldMaps,
  ]
    .map((fn) => fn.toString())
    .join('\n')

  return `${flowHelperSource}

const CFG = ${JSON.stringify(config)};

const emit = (result) => {
  console.log('__WB_RESULT__' + JSON.stringify(result));
};
const failed = (message) => ({ status: 'failed', message, downloads: [] });
const loginRequired = () => ({
  status: 'login_required',
  message: CFG.loginMessage,
  downloads: [],
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const LOGIN_RE = /login|passport|sso|登录/i;

const stepFn = async (arg) => {
  const step = arg && arg.step;
  // 这些辅助量必须声明在 stepFn 内部：page.evaluate 会把该函数序列化到页面中执行，
  // 无法访问 Node 侧外层作用域的 sleep / LOGIN_RE。
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const LOGIN_RE = /login|passport|sso|登录/i;
  ${stepHelperSource}
  const textOf = (el) => {
    if (!el) return '';
    const raw = el.innerText !== undefined && el.innerText !== null ? el.innerText : el.textContent;
    return String(raw || '').replace(/\\s+/g, ' ').trim();
  };
  const allDocs = () => {
    const docs = [];
    const visit = (doc, depth) => {
      if (!doc || depth > 6) return;
      for (const seen of docs) if (seen === doc) return;
      docs.push(doc);
      let frames = [];
      try {
        frames = Array.from(doc.querySelectorAll('iframe, frame'));
      } catch (err) {
        frames = [];
      }
      for (const frame of frames) {
        let child = null;
        try {
          child = frame.contentDocument;
        } catch (err) {
          child = null;
        }
        if (child) visit(child, depth + 1);
      }
    };
    visit(document, 0);
    return docs;
  };
  const docHref = (doc) => {
    try {
      return String(doc.location.href || '');
    } catch (err) {
      return '';
    }
  };
  const docTitle = (doc) => {
    try {
      return String(doc.title || '');
    } catch (err) {
      return '';
    }
  };
  const insideLooksLikeLogin = () => {
    const docs = allDocs();
    let signal = docHref(document) + ' ' + docTitle(document);
    for (const d of docs) signal += ' ' + docHref(d) + ' ' + docTitle(d);
    return /passport\\.scm121\\.com|\\/login/i.test(signal) || LOGIN_RE.test(signal);
  };

  if (step === 'probeExportOrder') {
    const deadline = Date.now() + (Number(arg.timeoutMs) || 12000);
    for (;;) {
      const url = String(location.href || '');
      const title = String(document.title || '');
      const docs = allDocs();
      let hasExportDoc = false;
      let hasFilterDoc = false;
      let titles = title;
      for (const d of docs) {
        const href = docHref(d);
        if (/order\\/export\\/exportorder\\.aspx/i.test(href)) hasExportDoc = true;
        if (/order\\/filter\\/filter\\.aspx/i.test(href)) hasFilterDoc = true;
        titles += ' ' + docTitle(d);
      }
      const loginLike = LOGIN_RE.test(url + ' ' + titles) || /passport\\.scm121\\.com/i.test(url);
      const titleOk = /订单导出|导出订单/.test(titles);
      // 真实的 exportOrder 页面需要 exportorder.aspx 与其内的筛选 iframe 都就绪；
      // 两者都在时才算 ready，超时后放宽为任一出现（后续步骤会给出具体错误）。
      if (!loginLike && hasExportDoc && hasFilterDoc) return { ready: true, loginRequired: false, url: url };
      if (loginLike) return { ready: false, loginRequired: true, url: url };
      if (Date.now() >= deadline) {
        return { ready: !loginLike && (hasExportDoc || hasFilterDoc || titleOk), loginRequired: false, url: url };
      }
      await sleep(300);
    }
  }

  if (step === 'readExportLogs') {
    const deadline = Date.now() + (Number(arg.timeoutMs) || 10000);
    // 真实 export_log.aspx 是 jTable 网格：数据在 #_jt_data 的 JSON（datas）中，
    // 同时渲染为 #_jt_body_list ._jt_row > ._jt_cell。优先读 JSON，退化为读网格行。
    const fromJson = () => {
      const docs = allDocs();
      for (const d of docs) {
        let el = null;
        try {
          el = d.getElementById('_jt_data');
        } catch (err) {}
        if (!el) continue;
        let data = null;
        try {
          data = JSON.parse(String(el.textContent || ''));
        } catch (err) {
          data = null;
        }
        if (!data || !Array.isArray(data.datas)) continue;
        const records = [];
        for (const row of data.datas) {
          const record = recordFromExportLogJsonRow(row);
          if (record) records.push(record);
        }
        return { ok: true, records: records };
      }
      return null;
    };
    const fromGrid = () => {
      const docs = allDocs();
      for (const d of docs) {
        let headEl = null;
        let bodyEl = null;
        try {
          headEl = d.getElementById('_jt_row_head_list');
          bodyEl = d.getElementById('_jt_body_list');
        } catch (err) {}
        if (!headEl || !bodyEl) continue;
        const headerTexts = Array.from(headEl.querySelectorAll('._jt_cell_head')).map(textOf);
        const rowTexts = [];
        for (const row of Array.from(bodyEl.querySelectorAll('._jt_row'))) {
          const cells = Array.from(row.querySelectorAll('._jt_cell, td, th'));
          rowTexts.push(cells.map(textOf));
        }
        const parsed = parseExportLogGridRows(headerTexts, rowTexts);
        if (!parsed) continue;
        return parsed;
      }
      return null;
    };
    for (;;) {
      if (insideLooksLikeLogin()) return { ok: false, records: [], error: '登录已失效' };
      const json = fromJson();
      if (json) return json;
      const grid = fromGrid();
      if (grid) return grid;
      if (Date.now() >= deadline) {
        return { ok: false, records: [], error: '未找到导出记录表格' };
      }
      await sleep(300);
    }
  }

  if (step === 'applyExportFields') {
    const fields = Array.isArray(arg.fields) ? arg.fields.map(String) : [];
    // 整个步骤必须落在 ego page.evaluate 的 15 秒硬超时内，预留保存/校验余量。
    const fnDeadline = Date.now() + 12500;
    if (insideLooksLikeLogin()) {
      return { ok: false, missing: [], forbidden: [], error: '登录已失效' };
    }
    let docs = allDocs();
    let boxes = [];
    // goto 可能在 load 未完成时提前返回（DOM 仍在流式渲染）：等待复选框清单出现。
    const boxesDeadline = Math.min(Date.now() + 4000, fnDeadline - 6000);
    const findBoxes = (root) => {
      let nodes = [];
      try {
        nodes = Array.from(root.querySelectorAll('input[type="checkbox"]'));
      } catch (err) {
        nodes = [];
      }
      const out = [];
      const seen = new Set();
      // 特殊字段（如「订单退款金额」= #refund）没有类名，只能按已知控件 id 识别。
      const specialIds = [
        'refund',
        'gj_lid',
        'cost_price',
        'short_name',
        'multi_short_name',
        'sku_code',
        'aftersaleitemsplitcombine',
        'cb_sign_time',
      ];
      for (const cb of nodes) {
        const cls = String(cb.className || '');
        const val = String(cb.value || '').trim();
        if (!val) continue;
        const id = String(cb.id || '');
        const special = specialIds.indexOf(id) >= 0;
        const tokens = cls.split(/\\s+/);
        let fieldClass = false;
        for (const tok of tokens) {
          if (/^(order|orderitem|aftersale|fld|field)/i.test(tok)) {
            fieldClass = true;
            break;
          }
        }
        if (!fieldClass && !special) continue;
        if (seen.has(cb)) continue;
        seen.add(cb);
        out.push(cb);
      }
      if (out.length === 0) {
        for (const cb of nodes) {
          const val = String(cb.value || '').trim();
          if (!val || val === 'on' || val === 'true' || val === 'false' || val === '0' || val === '1') {
            continue;
          }
          if (seen.has(cb)) continue;
          seen.add(cb);
          out.push(cb);
        }
      }
      return out;
    };
    const isForbidden = (cb) => {
      if (!cb) return false;
      if (cb.hasAttribute && cb.hasAttribute('no-role')) {
        const v = String(cb.getAttribute('no-role') || '');
        if (v !== '0' && v !== 'false') return true;
      }
      return /(^|\\s)no-role(\\s|$)/.test(String(cb.className || ''));
    };
    for (;;) {
      docs = allDocs();
      boxes = [];
      for (const d of docs) {
        for (const cb of findBoxes(d)) boxes.push(cb);
      }
      if (boxes.length > 0 || Date.now() >= boxesDeadline) break;
      await sleep(200);
    }
    const byName = new Map();
    for (const cb of boxes) {
      const v = String(cb.value || '').trim();
      if (!byName.has(v)) byName.set(v, cb);
    }
    const missing = [];
    const forbidden = [];
    for (const f of fields) {
      const cb = byName.get(f);
      if (!cb) missing.push(f);
      else if (isForbidden(cb)) forbidden.push(f);
    }
    if (missing.length > 0 || forbidden.length > 0) {
      return { ok: false, missing: missing, forbidden: forbidden, error: '' };
    }
    // 真实页面是“多模板”模式：复选框勾选状态由页面异步 GetTemplates/GetTemplate 回填，
    // 服务端 HTML 只带强制字段的 checked。先等模板回填完成（模板选项出现且右侧排序行与勾选集合一致），再改勾选。
    const doc0 = boxes.length > 0 ? boxes[0].ownerDocument : document;
    const templateInput = doc0.getElementById ? doc0.getElementById('templateSelectInput') : null;
    const templateOptionsLoaded = () => {
      if (!templateInput) return true;
      try {
        const opts = Array.from(
          doc0.querySelectorAll('#templateSelectOptions .templateSelectOption'),
        ).filter((el) => !/(^|\\s)template-prototype(\\s|$)/.test(String(el.className || '')));
        for (const o of opts) {
          const idEl = o.querySelector ? o.querySelector('.templateId') : null;
          if (String((idEl && idEl.textContent) || '').trim()) return true;
        }
      } catch (err) {}
      return false;
    };
    const rowsMatchChecked = () => {
      let rows = [];
      try {
        rows = Array.from(doc0.querySelectorAll('#fld_sort tr.lb'));
      } catch (err) {}
      const rowNames = [];
      for (const r of rows) {
        const id = String(r.id || '');
        rowNames.push(id.indexOf('_of_') === 0 ? id.slice(4) : textOf(r));
      }
      const checkedNames = [];
      for (const cb of boxes) {
        if (!cb.checked || isForbidden(cb)) continue;
        checkedNames.push(String(cb.value || '').trim());
      }
      const setA = new Set(rowNames);
      const setB = new Set(checkedNames);
      if (setA.size !== setB.size) return false;
      for (const n of setA) if (!setB.has(n)) return false;
      return true;
    };
    const readyDeadline = Math.min(Date.now() + 8000, fnDeadline - 5000);
    while (Date.now() < readyDeadline) {
      if (templateOptionsLoaded() && rowsMatchChecked()) break;
      await sleep(200);
    }
    const wanted = new Set(fields);
    for (const cb of boxes) {
      if (cb.disabled) continue;
      if (isForbidden(cb)) continue;
      const v = String(cb.value || '').trim();
      const want = wanted.has(v);
      if (cb.checked !== want) {
        try {
          cb.click();
        } catch (err) {}
        if (cb.checked !== want) {
          cb.checked = want;
          try {
            cb.dispatchEvent(new Event('change', { bubbles: true }));
          } catch (err) {}
        }
      }
    }
    let sortDoc = doc0;
    let sortContainer = null;
    for (const d of docs) {
      try {
        const el = d.querySelector('#fld_sort');
        if (el) {
          sortContainer = el;
          sortDoc = d;
          break;
        }
      } catch (err) {}
    }
    const sortWin = sortDoc.defaultView || null;
    const hasInitSort = !!(sortWin && typeof sortWin.InitShowSortSetting === 'function');
    // InitShowSortSetting 只追加行不清空旧行；重复调用会产生两套同样的 tr.lb，
    // 保存顺序时后一套重复行会覆盖前一套，导致保存后的字段顺序与期望不一致。
    if (hasInitSort && sortContainer) {
      try {
        for (const oldRow of Array.from(sortContainer.querySelectorAll('tr.lb'))) {
          if (oldRow.parentNode) oldRow.parentNode.removeChild(oldRow);
        }
      } catch (err) {}
    }
    if (hasInitSort) {
      // 用页面自身逻辑按当前勾选集合重建右侧表头排序列表（自定义字段清单时也会新增/移除行）
      try {
        sortWin.InitShowSortSetting();
      } catch (err) {}
    }
    if (sortContainer) {
      const sortEl = sortDoc.querySelector('#fld_sort') || sortContainer;
      const rows = Array.from(sortEl.querySelectorAll('tr.lb'));
      const rowName = (row) => {
        const id = String(row.id || '');
        if (id.indexOf('_of_') === 0) {
          let n = id.slice(4);
          try {
            n = decodeURIComponent(n);
          } catch (err) {}
          return n;
        }
        return '';
      };
      const rowFor = (name) => {
        for (const r of rows) if (rowName(r) === name) return r;
        for (const r of rows) {
          const t = textOf(r);
          if (t === name || t.indexOf(name) === 0) return r;
        }
        return null;
      };
      const used = new Set();
      const ordered = [];
      for (const f of fields) {
        const r = rowFor(f);
        if (r && !used.has(r)) {
          ordered.push(r);
          used.add(r);
        }
      }
      for (const r of rows) if (!used.has(r)) ordered.push(r);
      const parent = rows.length > 0 ? rows[0].parentNode : null;
      if (parent) {
        for (const r of ordered) parent.appendChild(r);
      }
    }
    // 独立页面（exportfldmap.aspx）里的 $.msg 会退化成原生 alert（“保存排序成功”/“保存字段成功”），
    // 弹窗会阻塞 page.evaluate；保存与校验期间临时接管 alert 并记录文本。
    const w0 = sortDoc.defaultView || window;
    const alerts = [];
    let origAlert = null;
    try {
      origAlert = w0.alert;
      w0.alert = (msg) => {
        alerts.push(String(msg));
      };
    } catch (err) {}
    try {
    const clickInDocs = (selector) => {
      for (const d of docs) {
        try {
          const el = d.querySelector(selector);
          if (el && typeof el.click === 'function') {
            el.click();
            return true;
          }
        } catch (err) {}
      }
      return false;
    };
    const sortClicked = clickInDocs('#savesort');
    if (sortClicked) await sleep(200);
    const templateClicked = clickInDocs('#saveTemplate');
    if (!sortClicked && !templateClicked) {
      return {
        ok: false,
        missing: [],
        forbidden: [],
        error: '未找到导出字段保存按钮（#savesort / #saveTemplate）',
      };
    }
    if (templateClicked) {
      // 账号没有任何导出模板时 saveTemplate() 会弹出 _Prompt 输入模板名，这里兜底填一个固定名称。
      await sleep(300);
      for (const d of docs) {
        try {
          const promptTop = d.getElementById('prompt_top');
          if (!promptTop) continue;
          const w = d.defaultView;
          if (w && w.getComputedStyle(promptTop).display !== 'none') {
            const pv = d.getElementById('prompt_value');
            if (pv) pv.value = '采集导出字段';
            const ok = d.getElementById('prompt_confirm');
            if (ok && typeof ok.click === 'function') ok.click();
          }
        } catch (err) {}
      }
    }
    // 保存后的真实状态只能通过页面自身的 GetTemplate 接口读取（服务端 HTML 不含模板勾选状态）。
    const getTemplateRpc = () =>
      new Promise((resolve) => {
        let settled = false;
        const finish = (value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(value);
        };
        const w = sortDoc.defaultView || null;
        if (!w || typeof w._AsyncCallPage !== 'function') {
          resolve(null);
          return;
        }
        const timer = setTimeout(() => finish(null), 2500);
        try {
          const tplName = templateInput ? String(templateInput.value || '') : '';
          w._AsyncCallPage(
            'GetTemplate',
            (rv) => finish(rv || null),
            true,
            tplName,
          );
        } catch (err) {
          finish(null);
        }
      });
    const verifyByRpc = async () => {
      const rv = await getTemplateRpc();
      if (!rv || !rv.FldMaps) return null;
      const checked = checkFldMaps(rv, fields, (name) => {
        const cb = byName.get(name);
        return !!(cb && (cb.disabled || isForbidden(cb)));
      });
      if (!checked.ok) {
        return { ok: false, missing: [], forbidden: [], error: checked.error };
      }
      return { ok: true, missing: [], forbidden: [] };
    };
    const verifyOnce = async () => {
      const viaRpc = await verifyByRpc();
      if (viaRpc) return viaRpc;
      let html = '';
      try {
        const res = await fetch(String(location.href || '').split('#')[0], {
          credentials: 'include',
          cache: 'no-store',
        });
        if (!res || !res.ok) {
          return {
            ok: false,
            missing: [],
            forbidden: [],
            error: '保存后读取页面失败：HTTP ' + (res ? res.status : '?'),
          };
        }
        const finalUrl = String(res.url || '');
        if (/passport\\.scm121\\.com|\\/login/i.test(finalUrl)) {
          return { ok: false, missing: [], forbidden: [], error: '登录已失效' };
        }
        html = await res.text();
      } catch (err) {
        return {
          ok: false,
          missing: [],
          forbidden: [],
          error: '保存后读取页面失败：' + String((err && err.message) || err),
        };
      }
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const vboxes = findBoxes(doc);
      const vByName = new Map();
      for (const cb of vboxes) {
        const v = String(cb.value || '').trim();
        if (!vByName.has(v)) vByName.set(v, cb);
      }
      const stillMissing = [];
      const notChecked = [];
      const extra = [];
      for (const f of fields) {
        const cb = vByName.get(f);
        if (!cb) stillMissing.push(f);
        else if (!cb.checked) notChecked.push(f);
      }
      for (const cb of vboxes) {
        if (!cb.checked) continue;
        const v = String(cb.value || '').trim();
        if (fields.indexOf(v) >= 0) continue;
        if (cb.disabled) continue;
        if (isForbidden(cb)) continue;
        if (extra.indexOf(v) < 0) extra.push(v);
      }
      const parts = [];
      if (stillMissing.length > 0) parts.push('缺少字段：' + stillMissing.join('、'));
      if (notChecked.length > 0) parts.push('未勾选字段：' + notChecked.join('、'));
      if (extra.length > 0) parts.push('多余勾选字段：' + extra.join('、'));
      if (parts.length > 0) {
        return { ok: false, missing: stillMissing, forbidden: [], error: parts.join('；') };
      }
      return { ok: true, missing: [], forbidden: [] };
    };
    let verified = await verifyOnce();
    const verifyDeadline = Math.min(Date.now() + 12000, fnDeadline - 2800);
    while (!verified.ok && Date.now() < verifyDeadline && !/登录/.test(String(verified.error || ''))) {
      await sleep(600);
      verified = await verifyOnce();
    }
    return verified;
    } finally {
      try {
        if (origAlert !== null) w0.alert = origAlert;
      } catch (err) {}
    }
  }

  if (step === 'applyPayDateFilter') {
    // 整个步骤必须落在 ego page.evaluate 的 15 秒硬超时内。
    const fnDeadline = Date.now() + 12500;
    let filterDoc = null;
    let exportDoc = null;
    const locateDeadline = Math.min(Date.now() + 8000, fnDeadline - 4000);
    for (;;) {
      if (insideLooksLikeLogin()) return { ok: false, error: '登录已失效' };
      const docs = allDocs();
      filterDoc = null;
      exportDoc = null;
      // iframe 的 location/href 会先于 DOM 就绪：必须等筛选控件真正渲染出来（#date_desc + 时间输入框）
      // 以及 exportorder.aspx 的表格就绪，否则会出现“找到 iframe 但查不到 #date_desc”。
      for (const d of docs) {
        try {
          if (!filterDoc && d.querySelector('#date_desc')) filterDoc = d;
        } catch (err) {}
        try {
          if (!exportDoc && /order\\/export\\/exportorder\\.aspx/i.test(docHref(d))) exportDoc = d;
        } catch (err) {}
      }
      let ready = false;
      if (filterDoc && exportDoc) {
        try {
          const inputs = Array.from(filterDoc.querySelectorAll('input'));
          const hasStart = inputs.some((el) => {
            const ph = String(el.getAttribute('placeholder') || el.placeholder || '');
            return ph.indexOf('开始时间') >= 0 || el.id === 'order_date_begin';
          });
          let exportReady = false;
          try {
            const w = exportDoc.defaultView;
            exportReady = !!(exportDoc.getElementById('_jt_row_foot') || (w && w.jTable));
          } catch (err) {}
          ready = hasStart && exportReady;
        } catch (err) {}
      }
      if (ready) break;
      if (Date.now() >= locateDeadline) break;
      await sleep(250);
    }
    if (!filterDoc) {
      for (const d of allDocs()) {
        try {
          if (/order\\/filter\\/filter\\.aspx/i.test(docHref(d))) {
            filterDoc = d;
            break;
          }
        } catch (err) {}
      }
    }
    if (!filterDoc) return { ok: false, error: '未找到筛选 iframe（order/filter/filter.aspx）' };
    const dateDesc = filterDoc.querySelector('#date_desc');
    if (!dateDesc) return { ok: false, error: '未找到时间类型下拉框 #date_desc' };
    const findInput = (placeholder, id) => {
      const inputs = Array.from(filterDoc.querySelectorAll('input'));
      let hit = inputs.find(
        (el) =>
          String(el.getAttribute('placeholder') || el.placeholder || '').indexOf(placeholder) >= 0,
      );
      if (!hit && id) {
        try {
          hit = filterDoc.getElementById(id);
        } catch (err) {}
      }
      return hit || null;
    };
    const startInput = findInput('开始时间', 'order_date_begin');
    const endInput = findInput('结束时间', 'order_date_end');
    if (!startInput || !endInput) return { ok: false, error: '未找到开始/结束时间输入框' };
    const isPayDateSelected = () => {
      // SetSearchDateType('pay_date', '付款时间') 会同时更新 #date_desc 文本和两个输入框的 name。
      if (startInput.name === 'pay_date' && endInput.name === 'pay_date') return true;
      if (textOf(dateDesc).indexOf('付款时间') >= 0) return true;
      let attrs = '';
      try {
        attrs = String(
          (dateDesc.getAttribute &&
            (dateDesc.getAttribute('data-value') || dateDesc.getAttribute('value'))) ||
            '',
        );
      } catch (err) {}
      return /pay_date/.test(attrs);
    };
    const clickEl = (el) => {
      if (!el) return false;
      try {
        if (typeof el.click === 'function') {
          el.click();
          return true;
        }
        el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        return true;
      } catch (err) {
        return false;
      }
    };
    if (!isPayDateSelected()) {
      clickEl(dateDesc);
      await sleep(250);
      const opt =
        filterDoc.querySelector('#opt_pay_date span') || filterDoc.querySelector('#opt_pay_date');
      if (opt) clickEl(opt);
      await sleep(250);
      if (!isPayDateSelected()) {
        try {
          const win = filterDoc.defaultView;
          if (win && typeof win.SetSearchDateType === 'function') {
            win.SetSearchDateType('pay_date', '付款时间');
          }
        } catch (err) {}
        await sleep(200);
      }
      if (!isPayDateSelected()) {
        return { ok: false, error: '未能切换到付款时间筛选（pay_date）' };
      }
    }
    const setInput = (el, value) => {
      try {
        const proto = Object.getPrototypeOf(el);
        const desc = Object.getOwnPropertyDescriptor(proto, 'value');
        if (desc && desc.set) desc.set.call(el, value);
        else el.value = value;
      } catch (err) {
        el.value = value;
      }
      try {
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new Event('blur', { bubbles: true }));
      } catch (err) {}
    };
    setInput(startInput, String(arg.start || ''));
    setInput(endInput, String(arg.end || ''));
    const isVisible = (el) => {
      try {
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      } catch (err) {
        return false;
      }
    };
    // 真实筛选 iframe 的查询按钮是左上角「组合查询」(.btn_search, onclick FullSearch())；没有文字为“查询”的按钮。
    let queryBtn = null;
    try {
      const bs = filterDoc.querySelector('.btn_search');
      if (bs && isVisible(bs)) queryBtn = bs;
    } catch (err) {}
    if (!queryBtn) {
      const candidates = Array.from(
        filterDoc.querySelectorAll('a, button, input[type="button"], input[type="submit"], span'),
      );
      for (const el of candidates) {
        const t = textOf(el) || String(el.value || '').trim();
        if (t === '组合查询' || t === '查询' || t === '搜索' || t === '筛选') {
          queryBtn = el;
          break;
        }
      }
    }
    if (!queryBtn) {
      for (const d of allDocs()) {
        if (d === filterDoc) continue;
        const list = Array.from(
          d.querySelectorAll('a, button, input[type="button"], input[type="submit"], span'),
        );
        for (const el of list) {
          const t = textOf(el) || String(el.value || '').trim();
          if (
            (t === '查询' || t === '搜索') &&
            /btn|search|query/i.test(String(el.className || ''))
          ) {
            queryBtn = el;
            break;
          }
        }
        if (queryBtn) break;
      }
    }
    if (!queryBtn) return { ok: false, error: '未找到查询按钮' };
    const exportWin = exportDoc && exportDoc.defaultView ? exportDoc.defaultView : null;
    const readFoot = () => {
      if (!exportDoc) return '';
      let foot = '';
      try {
        foot = textOf(exportDoc.getElementById('_jt_row_foot'));
      } catch (err) {}
      if (!foot) {
        try {
          foot = textOf(exportDoc.body || exportDoc.documentElement);
        } catch (err) {}
      }
      return foot;
    };
    const readFilterJson = () => {
      try {
        if (exportWin && exportWin.jTable && exportWin.jTable.Filter) {
          return JSON.stringify(exportWin.jTable.Filter);
        }
      } catch (err) {}
      return '';
    };
    const beforeKey = readFoot() + '|' + readFilterJson();
    const clickedAt = Date.now();
    clickEl(queryBtn);
    let sawLoading = false;
    let count;
    const deadline = Math.min(clickedAt + 9000, fnDeadline);
    for (;;) {
      const nowDocs = allDocs();
      let loading = false;
      for (const d of nowDocs) {
        try {
          const els = Array.from(
            d.querySelectorAll('.wait, .ding_loading, .loading, .datagrid-mask, .blockUI'),
          );
          for (const el of els) {
            if (isVisible(el)) {
              loading = true;
              break;
            }
          }
        } catch (err) {}
        if (loading) break;
      }
      if (loading) sawLoading = true;
      const nowKey = readFoot() + '|' + readFilterJson();
      const elapsed = Date.now() - clickedAt;
      const settled =
        !loading &&
        (sawLoading ? elapsed >= 400 : (nowKey !== beforeKey && elapsed >= 400) || elapsed >= 2500);
      if (settled) break;
      if (Date.now() >= deadline) return { ok: false, error: '查询超时' };
      await sleep(200);
    }
    await sleep(250);
    let filterList = null;
    try {
      if (exportWin && exportWin.jTable && Array.isArray(exportWin.jTable.Filter)) {
        filterList = exportWin.jTable.Filter;
      }
    } catch (err) {}
    if (filterList) {
      let hasPay = false;
      for (const item of filterList) {
        if (item && item.k === 'pay_date') {
          hasPay = true;
          break;
        }
      }
      if (!hasPay) return { ok: false, error: '查询后未应用付款时间筛选（pay_date）' };
    } else if (startInput.name !== 'pay_date') {
      return { ok: false, error: '查询后未应用付款时间筛选（pay_date）' };
    }
    const m = /(?:共|合计|总计)\\s*(\\d+)\\s*(?:条|单|笔)/.exec(readFoot());
    if (m) count = Number(m[1]);
    return { ok: true, count: count };
  }

  if (step === 'triggerExport') {
    if (insideLooksLikeLogin()) return { ok: false, error: '登录已失效' };
    const docs = allDocs();
    const clickEl = (el) => {
      if (!el) return false;
      try {
        if (typeof el.click === 'function') {
          el.click();
          return true;
        }
        el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        return true;
      } catch (err) {
        return false;
      }
    };
    const vis = (el) => {
      try {
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      } catch (err) {
        return false;
      }
    };
    const findExportItem = () => {
      // 真实工具栏：<span id="ExportBtn"><span class="ding_db"><span class="ding_db_txt">导出所有符合条件的订单</span>...
      // 下拉菜单里另有隐藏的 .ding_db_item 同文本项；优先点可见的 #ExportBtn .ding_db_txt。
      const current = allDocs();
      let fallbackVisible = null;
      let fallbackAny = null;
      for (const d of current) {
        let nodes = [];
        try {
          nodes = Array.from(d.querySelectorAll('a, li, span, div, button, p'));
        } catch (err) {
          nodes = [];
        }
        for (const el of nodes) {
          if (textOf(el) !== '导出所有符合条件的订单') continue;
          let hasMatchingChild = false;
          try {
            const children = Array.from(el.children || []);
            for (const c of children) {
              if (textOf(c) === '导出所有符合条件的订单') {
                hasMatchingChild = true;
                break;
              }
            }
          } catch (err) {}
          if (hasMatchingChild) continue;
          let inDropdown = false;
          try {
            inDropdown = !!(el.closest && el.closest('.ding_db_items'));
          } catch (err) {}
          if (inDropdown) {
            if (!fallbackAny) fallbackAny = el;
            continue;
          }
          if (/ding_db_txt/.test(String(el.className || '')) && vis(el)) return el;
          if (vis(el) && !fallbackVisible) fallbackVisible = el;
          if (!fallbackAny) fallbackAny = el;
        }
      }
      return fallbackVisible || fallbackAny;
    };
    let item = findExportItem();
    if (!item) {
      for (const d of docs) {
        try {
          const btn = d.querySelector('#ExportBtn');
          if (btn) {
            clickEl(btn);
            break;
          }
        } catch (err) {}
      }
      await sleep(300);
      item = findExportItem();
    }
    let triggered = false;
    if (item) triggered = clickEl(item);
    if (!triggered) {
      for (const d of docs) {
        try {
          const win = d.defaultView;
          if (win && typeof win.Export === 'function') {
            win.Export('true', false, false, false, false, false);
            triggered = true;
            break;
          }
        } catch (err) {}
      }
    }
    if (!triggered) return { ok: false, error: '未找到导出按钮 #ExportBtn 或导出方法 Export()' };
    // ego 的 page.evaluate 有 15 秒硬超时：页内所有等待必须小于 15 秒并留出余量。
    // 点击确认后 ExportBySync 的服务端响应可能较慢（生成文件），不能无限等待“导出任务创建成功”提示；
    // 确认已提交且请求已结束（或等待预算耗尽）时提前返回 ok，由后续导出记录轮询判定真实结果。
    const fnDeadline = Date.now() + 12000;
    let confirmed = false;
    let sawBusyAfterConfirm = false;
    let busyClearedAt = 0;
    const isVisible = (el) => {
      try {
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      } catch (err) {
        return false;
      }
    };
    const waitVisible = () => {
      for (const d of allDocs()) {
        try {
          const els = Array.from(
            d.querySelectorAll('.wait, .ding_loading, .loading, .datagrid-mask, .blockUI'),
          );
          for (const el of els) if (isVisible(el)) return true;
        } catch (err) {}
      }
      return false;
    };
    const genericErrors = [
      '没有符合条件的订单',
      '导出失败',
      '创建导出任务失败',
      '操作失败',
      '系统繁忙',
    ];
    for (;;) {
      const nowDocs = allDocs();
      let allText = '';
      let toastText = '';
      for (const d of nowDocs) {
        try {
          allText += ' ' + textOf(d.body || d.documentElement);
        } catch (err) {}
        try {
          // 真实页面的 $.msg 提示渲染在 main.aspx iframe 的 #msg_top / #msg_text 中。
          const msgTop = d.getElementById('msg_top');
          if (msgTop && isVisible(msgTop)) toastText += ' ' + textOf(msgTop);
          const els = Array.from(
            d.querySelectorAll(
              '[class*="msg"], [class*="toast"], [class*="alert"], [class*="tip"], [class*="message"]',
            ),
          );
          for (const el of els) {
            if (isVisible(el)) toastText += ' ' + textOf(el);
          }
        } catch (err) {}
      }
      if (allText.indexOf('导出任务创建成功') >= 0) return { ok: true };
      if (allText.indexOf('导出前请设置查询条件') >= 0) {
        return { ok: false, error: '导出前请设置查询条件！' };
      }
      for (const phrase of genericErrors) {
        if (toastText.indexOf(phrase) >= 0) return { ok: false, error: phrase };
      }
      if (!confirmed) {
        for (const d of nowDocs) {
          let done = false;
          // 真实确认弹窗：main.aspx iframe 里的 #confirm_top（表格），确认按钮是 <input id="confirm_confirm" value="确认">。
          try {
            const top = d.getElementById('confirm_top');
            if (top && isVisible(top)) {
              const okBtn =
                d.getElementById('confirm_confirm') ||
                top.querySelector('input[type="button"], input[type="submit"], button, a, span');
              if (okBtn) {
                const t = textOf(okBtn) || String(okBtn.value || '').trim();
                if (okBtn.id === 'confirm_confirm' || /^(确认|确定|是|好的|OK)$/i.test(t)) {
                  if (clickEl(okBtn)) {
                    confirmed = true;
                    done = true;
                  }
                }
              }
            }
          } catch (err) {}
          if (done) break;
          let scopes = [];
          try {
            scopes = Array.from(
              d.querySelectorAll(
                '.jmx-confirm, [class*="jmx-confirm"], [id*="confirm"], [class*="confirm"], [class*="dialog"], [class*="modal"]',
              ),
            );
          } catch (err) {
            scopes = [];
          }
          for (const scope of scopes) {
            if (!isVisible(scope)) continue;
            const btns = Array.from(
              scope.querySelectorAll('button, a, span, input[type="button"], input[type="submit"], .btn'),
            );
            for (const b of btns) {
              const t = textOf(b) || String(b.value || '').trim();
              if (/^(确认|确定|是|好的|OK)$/i.test(t)) {
                if (clickEl(b)) confirmed = true;
                break;
              }
            }
            if (confirmed) break;
          }
          if (confirmed) break;
        }
      }
      if (confirmed) {
        // 确认后 ExportBySync 走页面自身的等待遮罩（$.showWait -> div.wait，$.hideWait 隐藏）；
        // 遮罩消失后短暂再等提示文案，避免提示刚渲染就被判定为超时。
        const busy = waitVisible();
        if (busy) {
          sawBusyAfterConfirm = true;
          busyClearedAt = 0;
        } else if (sawBusyAfterConfirm && !busyClearedAt) {
          busyClearedAt = Date.now();
        }
        if (busyClearedAt && Date.now() - busyClearedAt >= 1500) return { ok: true };
      }
      if (Date.now() >= fnDeadline) {
        // 已确认提交导出：即使没捕获到成功提示，也交由导出记录轮询确认是否真的生成了新记录。
        if (confirmed) return { ok: true };
        return {
          ok: false,
          error: '未出现导出确认弹窗或等待“导出任务创建成功”提示超时',
        };
      }
      await sleep(300);
    }
  }

  if (step === 'startDownload') {
    if (insideLooksLikeLogin()) return { ok: false, error: '登录已失效' };
    const targetId = String(arg.autoId || '').trim();
    if (!targetId) return { ok: false, error: '缺少导出记录ID（autoId）' };
    const docs = allDocs();
    // 真实导出记录页是 jTable 网格：行是 div._jt_row，单元格是 ._jt_cell（也兼容普通 table tr）。
    const allRows = [];
    for (const d of docs) {
      let rows = [];
      try {
        rows = Array.from(d.querySelectorAll('tr, ._jt_row'));
      } catch (err) {
        rows = [];
      }
      for (const row of rows) allRows.push(row);
    }
    const rowTexts = (row) => {
      try {
        return Array.from(row.querySelectorAll('td, th, ._jt_cell')).map(textOf);
      } catch (err) {
        return [];
      }
    };
    let targetRow = null;
    for (const row of allRows) {
      const texts = rowTexts(row);
      if (texts.length === 0) continue;
      if (texts.indexOf(targetId) >= 0) {
        targetRow = row;
        break;
      }
    }
    if (!targetRow) {
      for (const row of allRows) {
        const texts = rowTexts(row);
        if (texts.length === 0) continue;
        let hit = false;
        for (let i = 0; i < texts.length && i < 2; i++) {
          if (texts[i] === targetId) {
            hit = true;
            break;
          }
        }
        if (!hit && texts[0].indexOf(targetId) >= 0) hit = true;
        if (hit) {
          targetRow = row;
          break;
        }
      }
    }
    if (!targetRow) return { ok: false, error: '未找到导出记录：' + targetId };
    let btn = targetRow.querySelector(
      'span.btn.downLoad, .downLoad, .download, [class*="downLoad"], [class*="download"]',
    );
    if (!btn) {
      const cands = Array.from(targetRow.querySelectorAll('a, span, button, input'));
      for (const c of cands) {
        const t = textOf(c) || String(c.value || '').trim();
        if (t === '下载' || t.indexOf('下载') >= 0) {
          btn = c;
          break;
        }
      }
    }
    if (!btn) return { ok: false, error: '未找到该导出记录的下载按钮' };
    try {
      if (typeof btn.click === 'function') btn.click();
      else btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    } catch (err) {
      return { ok: false, error: '点击下载失败：' + String((err && err.message) || err) };
    }
    return { ok: true };
  }

  return { ok: false, error: '未知步骤：' + String(step) };
};

const describeFieldsFailure = (res) => {
  const missing = res && Array.isArray(res.missing) ? res.missing : [];
  const forbidden = res && Array.isArray(res.forbidden) ? res.forbidden : [];
  const parts = [];
  if (missing.length > 0) parts.push('导出字段不存在：' + missing.join('、'));
  if (forbidden.length > 0) parts.push('导出字段无导出权限：' + forbidden.join('、'));
  if (res && res.error) parts.push(String(res.error));
  return '统一导出字段失败：' + (parts.length > 0 ? parts.join('；') : '未知错误');
};

const runFlow = async (page) => {
  const runStep = (arg) => page.evaluate(stepFn, arg);
  // goto() 默认等待 load 事件；ERP 页面偶发慢子资源会把 load 拖过 15 秒超时而 DOM 已可读。
  // 只有导航已提交到目标路径（page.url() 与目标路径一致）时才继续后续自带就绪轮询的步骤；
  // 未提交的超时（断网/服务端无响应）必须抛出，避免在旧页面上跑后续步骤被误判为登录失效或字段/筛选错误。
  const gotoPage = async (url) => {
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
  const pageLooksLikeLogin = async () => {
    let url = '';
    let title = '';
    try {
      url = String((await page.url()) || '');
    } catch (err) {}
    try {
      title = String((await page.title()) || '');
    } catch (err) {}
    return /passport\\.scm121\\.com|\\/login/i.test(url) || LOGIN_RE.test(url + ' ' + title);
  };

  await gotoPage(CFG.exportUrl);
  const probe = await runStep({ step: 'probeExportOrder', timeoutMs: 12000 });
  if (!probe || probe.loginRequired || !probe.ready) return loginRequired();

  await gotoPage(CFG.fieldsUrl);
  if (await pageLooksLikeLogin()) return loginRequired();
  const applied = await runStep({ step: 'applyExportFields', fields: CFG.fields });
  if (!applied || !applied.ok) {
    if (/登录/.test(String((applied && applied.error) || ''))) return loginRequired();
    return failed(describeFieldsFailure(applied));
  }

  await gotoPage(CFG.logUrl);
  if (await pageLooksLikeLogin()) return loginRequired();
  const baselineLogs = await runStep({ step: 'readExportLogs' });
  if (!baselineLogs || !baselineLogs.ok) {
    if (/登录/.test(String((baselineLogs && baselineLogs.error) || ''))) return loginRequired();
    return failed(
      '读取导出记录基线失败：' + String((baselineLogs && baselineLogs.error) || '未知错误'),
    );
  }
  const baseline = new Set();
  for (const rec of baselineLogs.records || []) {
    if (rec && rec.autoId !== undefined && rec.autoId !== null) {
      baseline.add(String(rec.autoId));
    }
  }

  await gotoPage(CFG.exportUrl);
  if (await pageLooksLikeLogin()) return loginRequired();
  const filtered = await runStep({
    step: 'applyPayDateFilter',
    start: CFG.start,
    end: CFG.end,
  });
  if (!filtered || !filtered.ok) {
    if (/登录/.test(String((filtered && filtered.error) || ''))) return loginRequired();
    return failed('付款时间筛选失败：' + String((filtered && filtered.error) || '未知错误'));
  }

  // 触发时间用于过滤触发前已创建但不在基线里的旧记录（允许 5 秒时钟偏差）。
  const triggerTime = formatLocalDateTime(new Date());
  const triggered = await runStep({ step: 'triggerExport' });
  if (!triggered || !triggered.ok) {
    if (/登录/.test(String((triggered && triggered.error) || ''))) return loginRequired();
    return failed('触发导出失败：' + String((triggered && triggered.error) || '未知错误'));
  }

  const waitStartedAt = Date.now();
  let record = null;
  let lastError = '';
  for (;;) {
    // export_log.aspx 可能是服务端渲染页面，每一轮都重新加载以获取最新状态。
    await gotoPage(CFG.logUrl);
    if (await pageLooksLikeLogin()) return loginRequired();
    const logs = await runStep({ step: 'readExportLogs' });
    if (logs && logs.ok) {
      // 只认基线之外、类型为订单导出、创建时间不早于触发时间的记录，
      // 多条候选时取数值 autoId 最小（最早）的一条（本次触发的记录）。
      const picked = selectExportRecord(logs.records, baseline, triggerTime);
      if (picked) {
        const status = String(picked.status || '');
        const remark = String(picked.remark || '');
        const kind = classifyExportStatus(status);
        if (kind === 'failed') {
          return failed('聚水潭导出失败：' + status + (remark ? '（' + remark + '）' : ''));
        }
        if (kind === 'ready') {
          record = picked;
          break;
        }
      }
    } else if (logs && /登录/.test(String(logs.error || ''))) {
      return loginRequired();
    } else {
      lastError = String((logs && logs.error) || '');
    }
    if (Date.now() - waitStartedAt >= CFG.exportLogWaitLimitMs) {
      return failed(
        '等待聚水潭导出任务超时（' +
          Math.round(CFG.exportLogWaitLimitMs / 1000) +
          ' 秒）' +
          (lastError ? '：' + lastError : ''),
      );
    }
    await sleep(CFG.pollIntervalMs);
  }

  const dlPromise = page.waitForEvent('download', { timeout: CFG.downloadWaitLimitMs });
  if (dlPromise && typeof dlPromise.catch === 'function') {
    dlPromise.catch(() => {});
  }
  const downloadStep = await runStep({
    step: 'startDownload',
    autoId: String(record.autoId),
  });
  if (!downloadStep || !downloadStep.ok) {
    if (/登录/.test(String((downloadStep && downloadStep.error) || ''))) return loginRequired();
    return failed('下载导出文件失败：' + String((downloadStep && downloadStep.error) || '未知错误'));
  }
  let dl = null;
  try {
    dl = await dlPromise;
  } catch (err) {
    return failed('等待导出文件下载超时：' + String((err && err.message) || err));
  }
  if (!dl) return failed('未捕获到导出文件下载');
  const suggested = dl.suggestedFilename ? String(dl.suggestedFilename() || '') : '';
  const extMatch = /\\.[A-Za-z0-9]+$/.exec(suggested);
  const ext = extMatch ? extMatch[0] : '.xlsx';
  const name = CFG.fileNameBase + ext;
  const outPath = CFG.outDir + '/' + name;
  await dl.saveAs(outPath);
  return { status: 'ok', downloads: [{ path: outPath, name: name }] };
};

let task = null;
let result;
try {
  task = await createTaskSpace(CFG.taskSpaceName, { profileId: CFG.profileDirName });
  const page = task.page('p1');
  result = await runFlow(page);
} catch (err) {
  result = failed('聚水潭订单采集失败：' + String((err && err.message) || err));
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
