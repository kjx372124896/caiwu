import {
  LOGIN_MESSAGES,
  isLoginPageState,
  isVerificationState,
  type LoginPlatformConfig,
} from './loginFlow'

export interface LoginTiming {
  navigationTimeoutMs: number
  probeSettleMs: number
  formWaitMs: number
  pollIntervalMs: number
  autofillSettleMs: number
  submitWaitMs: number
  verifySettleMs: number
}

export const DEFAULT_LOGIN_TIMING: Readonly<LoginTiming> = Object.freeze({
  navigationTimeoutMs: 30000,
  probeSettleMs: 1500,
  formWaitMs: 15000,
  pollIntervalMs: 500,
  autofillSettleMs: 600,
  submitWaitMs: 30000,
  verifySettleMs: 1500,
})

export type LoginScriptMode = 'check' | 'auto-login'

function resolveTiming(timing?: Partial<LoginTiming>): LoginTiming {
  const merged: LoginTiming = { ...DEFAULT_LOGIN_TIMING }
  if (timing) {
    for (const key of Object.keys(DEFAULT_LOGIN_TIMING) as (keyof LoginTiming)[]) {
      const value = timing[key]
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) merged[key] = value
    }
  }
  return merged
}

/**
 * Login probe / password-manager autofill script driven from Node (Task 4).
 * Emits `{ status: 'ok', downloads: [], data: LoginScriptData }` or
 * `{ status: 'failed', message: '登录检测失败：…', downloads: [] }` via `__WB_RESULT__`.
 * Never reads, logs or returns any credential or field value.
 */
export function buildLoginScript(input: {
  taskSpaceName: string
  profileDirName: string
  platform: LoginPlatformConfig
  mode: LoginScriptMode
  timing?: Partial<LoginTiming>
}): string {
  const platform = input.platform
  const config = {
    taskSpaceName: input.taskSpaceName,
    profileDirName: input.profileDirName,
    mode: input.mode,
    platform: {
      loginUrl: platform.loginUrl,
      probeUrl: platform.probeUrl,
      loginHostPattern: platform.loginHostPattern,
      usernameSelectors: [...platform.usernameSelectors],
      passwordSelectors: [...platform.passwordSelectors],
      submitSelectors: [...platform.submitSelectors],
    },
    timing: resolveTiming(input.timing),
    messages: {
      formNotFound: LOGIN_MESSAGES.formNotFound,
      noSavedPassword: LOGIN_MESSAGES.noSavedPassword,
      verificationRequired: LOGIN_MESSAGES.verificationRequired,
      autoLoginFailed: LOGIN_MESSAGES.autoLoginFailed,
      autoLoginNotVerified: LOGIN_MESSAGES.autoLoginNotVerified,
    },
  }
  // 判定函数需嵌入 stepFn 内部：page.evaluate 会序列化 stepFn 到页面中执行，
  // 无法访问 Node 侧外层作用域；runFlow 本身不直接调用这些函数。
  const helperSource = [isLoginPageState, isVerificationState]
    .map((fn) => fn.toString())
    .join('\n')

  return `
const CFG = ${JSON.stringify(config)};

const emit = (result) => {
  console.log('__WB_RESULT__' + JSON.stringify(result));
};
const okData = (outcome, message) => ({
  status: 'ok',
  downloads: [],
  data: { outcome: outcome, message: message },
});
const manual = (message) => okData('manual_login_required', message);
const failed = (message) => ({ status: 'failed', message: message, downloads: [] });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const stepFn = async (arg) => {
  const step = arg && arg.step;
  ${helperSource}
  const visible = (el) => {
    try {
      if (!el || typeof el.getBoundingClientRect !== 'function') return false;
      const rect = el.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) return false;
      // 页面会用移到屏幕外的输入框作诱饵（如聚水潭的 -99832px 密码框），必须排除
      const right = typeof rect.right === 'number' ? rect.right : rect.left + rect.width;
      const bottom = typeof rect.bottom === 'number' ? rect.bottom : rect.top + rect.height;
      if (right <= 0 || bottom <= 0) return false;
      const doc = el.ownerDocument || document;
      const win = doc.defaultView || window;
      let style = null;
      try {
        style = win && win.getComputedStyle ? win.getComputedStyle(el) : null;
      } catch (err) {
        style = null;
      }
      if (style) {
        if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
          return false;
        }
        if (style.opacity !== '' && style.opacity !== undefined && style.opacity !== null && Number(style.opacity) === 0) {
          return false;
        }
      }
      return true;
    } catch (err) {
      return false;
    }
  };
  const centerOf = (el) => {
    const rect = el.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  };
  const textOf = (el) => {
    try {
      if (!el) return '';
      const tag = String(el.tagName || '').toLowerCase();
      let raw = '';
      if (tag === 'input' && (String(el.type || '').toLowerCase() === 'button' || String(el.type || '').toLowerCase() === 'submit')) {
        // 仅提交/按钮类 input 读取 value 作为文案，避免凭证输入框的 value 被当作标签文本
        raw = String(el.value || '');
      } else {
        raw = el.innerText !== undefined && el.innerText !== null ? el.innerText : el.textContent;
      }
      return String(raw || '').replace(/\\s+/g, ' ').trim();
    } catch (err) {
      return '';
    }
  };
  const queryAll = (selectors) => {
    const out = [];
    for (const sel of Array.isArray(selectors) ? selectors : []) {
      let nodes = [];
      try {
        nodes = Array.from(document.querySelectorAll(String(sel)));
      } catch (err) {
        nodes = [];
      }
      for (const el of nodes) if (out.indexOf(el) < 0) out.push(el);
    }
    return out;
  };
  const findVisiblePassword = () => {
    for (const el of queryAll(arg.passwordSelectors)) {
      if (visible(el)) return el;
    }
    return null;
  };
  const findLoginIframe = () => {
    // 千牛/1688 等登录页把登录表单放在跨域 iframe 中；跨域 iframe 内的密码工具箱无法自动填充，
    // 因此返回 iframe 地址，让 Node 侧把它作为顶层页面打开后再识别表单与填充。
    const pattern = String(arg.loginHostPattern || '');
    let re = null;
    try {
      if (pattern) re = new RegExp(pattern, 'i');
    } catch (err) {
      re = null;
    }
    let nodes = [];
    try {
      nodes = Array.from(document.querySelectorAll('iframe'));
    } catch (err) {
      nodes = [];
    }
    for (const el of nodes) {
      if (!visible(el)) continue;
      let src = '';
      try {
        src = String(el.getAttribute('src') || el.src || '').trim();
      } catch (err) {
        src = '';
      }
      if (!/^https?:\\/\\//i.test(src)) continue;
      if (re && re.test(src)) return src;
      if (/login|passport|signin|sign-in|sso/i.test(src)) return src;
    }
    return '';
  };
  const findUsername = (pw) => {
    const selectors = Array.isArray(arg.usernameSelectors) ? arg.usernameSelectors : [];
    for (const sel of selectors) {
      let nodes = [];
      try {
        nodes = Array.from(document.querySelectorAll(String(sel)));
      } catch (err) {
        nodes = [];
      }
      let best = null;
      for (const el of nodes) {
        if (!el || el === pw) continue;
        if (!visible(el)) continue;
        const type = String(el.type || '').toLowerCase();
        if (type === 'password' || type === 'hidden' || type === 'submit' || type === 'button' || type === 'checkbox' || type === 'radio') {
          continue;
        }
        if (pw) {
          let follows = false;
          try {
            follows = !!(el.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING);
          } catch (err) {
            follows = false;
          }
          if (!follows) continue;
        }
        // 文档顺序中密码框之前最近的输入框
        best = el;
      }
      if (best) return best;
    }
    return null;
  };

  if (step === 'inspectProbe') {
    const passwordVisible = !!findVisiblePassword();
    const loginIframe = findLoginIframe();
    const loginRequired =
      passwordVisible ||
      !!loginIframe ||
      isLoginPageState({
        url: String(location.href || ''),
        title: String(document.title || ''),
        passwordVisible: passwordVisible,
        loginHostPattern: String(arg.loginHostPattern || ''),
      });
    return { loginRequired: !!loginRequired };
  }

  if (step === 'findLoginControls') {
    const pw = findVisiblePassword();
    if (!pw) {
      // 登录表单在跨域 iframe 中时，先返回 iframe 地址让调用方顶层打开。
      const iframeUrl = findLoginIframe();
      if (iframeUrl) return { passwordVisible: false, switched: false, iframeUrl: iframeUrl };
      const labels = ['密码登录', '账号登录', '密码登陆', '账号登陆'];
      let nodes = [];
      try {
        nodes = Array.from(
          document.querySelectorAll('a, button, span, div, li, p, label, [role="tab"], [role="button"], input[type="button"]'),
        );
      } catch (err) {
        nodes = [];
      }
      let best = null;
      let bestLen = Infinity;
      for (const el of nodes) {
        if (!visible(el)) continue;
        const text = textOf(el);
        if (!text) continue;
        let hit = false;
        for (const label of labels) {
          if (text.indexOf(label) >= 0) {
            hit = true;
            break;
          }
        }
        if (!hit) continue;
        if (text.length < bestLen) {
          best = el;
          bestLen = text.length;
        }
      }
      if (best) {
        try {
          if (typeof best.scrollIntoView === 'function') best.scrollIntoView({ block: 'center' });
          if (typeof best.click === 'function') best.click();
          else best.dispatchEvent(new MouseEvent('click', { bubbles: true }));
          return { passwordVisible: false, switched: true };
        } catch (err) {}
      }
      return { passwordVisible: false, switched: false };
    }
    const user = findUsername(pw);
    try {
      const target = user || pw;
      if (target && typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ block: 'center', behavior: 'instant' });
      }
    } catch (err) {}
    return {
      passwordVisible: true,
      username: user ? centerOf(user) : null,
      password: centerOf(pw),
    };
  }

  if (step === 'checkFieldsFilled') {
    const pw = findVisiblePassword();
    if (!pw) return { filled: false };
    const user = findUsername(pw);
    const pwFilled = !!(pw && String(pw.value || '').length > 0);
    const userFilled = user ? String(user.value || '').length > 0 : true;
    return { filled: !!(pwFilled && userFilled) };
  }

  if (step === 'acceptAgreement') {
    // 登录前勾选“阅读并同意”类复选框（如聚水潭），否则提交后会弹出协议确认框。
    const pw = findVisiblePassword();
    const root = (pw && pw.form) || document;
    let boxes = [];
    try {
      boxes = Array.from(root.querySelectorAll('input[type="checkbox"]'));
    } catch (err) {
      boxes = [];
    }
    const agreementText = /同意|协议|隐私|条款|agree|terms|privacy/i;
    for (const box of boxes) {
      if (!box || box.checked || box.disabled) continue;
      // antd 等组件会把原生 checkbox 设为 opacity:0，用可见的父级样式容器作为点击目标。
      const target = visible(box)
        ? box
        : box.parentElement && visible(box.parentElement)
          ? box.parentElement
          : null;
      if (!target) continue;
      let text = '';
      try {
        text += ' ' + String(box.getAttribute('aria-label') || '');
        const id = box.getAttribute('id');
        if (id) {
          const labels = Array.from(document.querySelectorAll('label')).filter((label) => label.htmlFor === id);
          for (const label of labels) text += ' ' + textOf(label);
        }
        let node = box.parentElement;
        let depth = 0;
        while (node && depth < 3 && node !== document.body) {
          const tag = String(node.tagName || '').toLowerCase();
          if (tag === 'form') break;
          let boxCount = 0;
          try {
            boxCount = node.querySelectorAll('input[type="checkbox"]').length;
          } catch (err) {
            boxCount = 0;
          }
          if (boxCount > 1) break;
          const chunk = textOf(node);
          if (chunk && chunk.length <= 160) text += ' ' + chunk;
          node = node.parentElement;
          depth += 1;
        }
      } catch (err) {}
      if (agreementText.test(text)) return { checkbox: centerOf(target) };
    }
    return { checkbox: null };
  }

  if (step === 'findSubmitButton') {
    const pw = findVisiblePassword();
    const labels = ['登录', '登 录', '立即登录', '登陆', 'sign in', 'log in'];
    const compactLabels = ['登录', '立即登录', '登陆', 'signin', 'login'];
    const tokenLabels = ['登录', '立即登录', '登陆', 'sign', 'in', 'log', 'login'];
    const isSubmitLabel = (raw) => {
      const text = String(raw || '').replace(/\\s+/g, ' ').trim().toLowerCase();
      if (!text) return false;
      for (const label of labels) {
        if (text === label) return true;
      }
      const compact = text.replace(/\\s+/g, '');
      for (const label of compactLabels) {
        if (compact === label) return true;
      }
      // 允许“登录 / Login”这类拆分文案；仍拒绝“密码登录”“登录帮助”等非提交文案
      const tokens = text.split(/[\\s\\/|｜·,，]+/).filter(Boolean);
      if (tokens.length === 0) return false;
      for (const token of tokens) {
        if (tokenLabels.indexOf(token) < 0) return false;
      }
      return true;
    };
    const matchesButtonText = (el) => {
      if (!el || !visible(el) || el.disabled) return false;
      const tag = String(el.tagName || '').toLowerCase();
      if (tag === 'input') {
        const type = String(el.type || '').toLowerCase();
        if (type !== 'submit' && type !== 'button') return false;
      }
      return isSubmitLabel(textOf(el));
    };
    const isAfterPassword = (el) => {
      if (!pw) return false;
      try {
        return !!(pw.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
      } catch (err) {
        return false;
      }
    };
    const hasClickAffordance = (el, stopAt) => {
      let node = el;
      let depth = 0;
      while (node && node.nodeType === 1 && depth < 6) {
        try {
          if (typeof node.onclick === 'function') return true;
          if (node.getAttribute) {
            const role = String(node.getAttribute('role') || '').toLowerCase();
            if (role === 'button' || role === 'link') return true;
            if (node.hasAttribute('onclick')) return true;
          }
        } catch (err) {}
        try {
          const doc = node.ownerDocument || document;
          const win = doc.defaultView || window;
          const style = win && win.getComputedStyle ? win.getComputedStyle(node) : null;
          if (style && String(style.cursor || '') === 'pointer') return true;
        } catch (err) {}
        if (node === stopAt || node === document.body || node === document.documentElement) break;
        node = node.parentElement;
        depth += 1;
      }
      return false;
    };
    const pickIn = (root) => {
      if (!root) return null;
      // 优先级：显式 submit 选择器 > 可交互元素上的登录文案 > 可点击容器上的登录文案。
      // 同一优先级内优先密码框之后的元素，避免点到页头/标题里的“登录”文本。
      for (const sel of Array.isArray(arg.submitSelectors) ? arg.submitSelectors : []) {
        let nodes = [];
        try {
          nodes = Array.from(root.querySelectorAll(String(sel)));
        } catch (err) {
          nodes = [];
        }
        for (const el of nodes) {
          if (visible(el) && !el.disabled && isAfterPassword(el)) return el;
        }
      }
      let interactive = [];
      try {
        interactive = Array.from(
          root.querySelectorAll('button, a, input[type="submit"], input[type="button"], [role="button"]'),
        );
      } catch (err) {
        interactive = [];
      }
      for (const el of interactive) {
        if (matchesButtonText(el) && isAfterPassword(el)) return el;
      }
      let containers = [];
      try {
        containers = Array.from(root.querySelectorAll('span, div, li, label, p'));
      } catch (err) {
        containers = [];
      }
      for (const el of containers) {
        if (matchesButtonText(el) && hasClickAffordance(el, root) && isAfterPassword(el)) return el;
      }
      // 兜底：没有位于密码框之后的候选时，再按同样优先级接受密码框之前的元素。
      for (const sel of Array.isArray(arg.submitSelectors) ? arg.submitSelectors : []) {
        let nodes = [];
        try {
          nodes = Array.from(root.querySelectorAll(String(sel)));
        } catch (err) {
          nodes = [];
        }
        for (const el of nodes) {
          if (visible(el) && !el.disabled) return el;
        }
      }
      for (const el of interactive) {
        if (matchesButtonText(el)) return el;
      }
      for (const el of containers) {
        if (matchesButtonText(el) && hasClickAffordance(el, root)) return el;
      }
      return null;
    };
    let button = null;
    if (pw && pw.form) button = pickIn(pw.form);
    if (!button) button = pickIn(document);
    if (button) {
      try {
        if (typeof button.scrollIntoView === 'function') {
          button.scrollIntoView({ block: 'center', behavior: 'instant' });
        }
      } catch (err) {}
    }
    return button ? centerOf(button) : null;
  }

  if (step === 'inspectAfterSubmit') {
    const passwordVisible = !!findVisiblePassword();
    const loginRequired = isLoginPageState({
      url: String(location.href || ''),
      title: String(document.title || ''),
      passwordVisible: passwordVisible,
      loginHostPattern: String(arg.loginHostPattern || ''),
    });
    let hasCaptchaElement = false;
    try {
      const nodes = Array.from(
        document.querySelectorAll(
          '[class*="captcha" i], [id*="captcha" i], iframe[src*="captcha" i], [class*="baxia" i], [id*="nocaptcha" i]',
        ),
      );
      for (const el of nodes) {
        if (visible(el)) {
          hasCaptchaElement = true;
          break;
        }
      }
    } catch (err) {
      hasCaptchaElement = false;
    }
    let text = '';
    try {
      text = String((document.body && document.body.innerText) || '').slice(0, 8000);
    } catch (err) {
      text = '';
    }
    const verificationRequired = isVerificationState({
      text: text,
      hasCaptchaElement: hasCaptchaElement,
    });
    let agreePoint = null;
    try {
      const dialogs = Array.from(
        document.querySelectorAll(
          '[role="dialog"], [aria-modal="true"], [class*="modal" i], [class*="dialog" i]',
        ),
      );
      for (const dialog of dialogs) {
        if (!visible(dialog)) continue;
        const dialogText = textOf(dialog);
        if (!/(协议|隐私|条款|terms|privacy|agreement)/i.test(dialogText)) continue;
        if (!/(同意|agree|允许|allow)/i.test(dialogText)) continue;
        const buttons = Array.from(dialog.querySelectorAll('button, a, [role="button"], span, div'));
        let best = null;
        let bestLen = Infinity;
        for (const candidate of buttons) {
          if (!visible(candidate) || candidate.disabled) continue;
          const label = textOf(candidate).replace(/\\s+/g, '');
          if (!/^(同意|同意并登录|同意并继续|同意并授权|我同意|同意并进入|确定|允许)$/.test(label)) continue;
          if (label.length < bestLen) {
            best = candidate;
            bestLen = label.length;
          }
        }
        if (best) {
          try {
            if (typeof best.scrollIntoView === 'function') {
              best.scrollIntoView({ block: 'center', behavior: 'instant' });
            }
          } catch (err) {}
          agreePoint = centerOf(best);
          break;
        }
      }
    } catch (err) {
      agreePoint = null;
    }
    return {
      loginRequired: !!loginRequired,
      verificationRequired: !!verificationRequired,
      agreePoint: agreePoint,
    };
  }

  return { error: '未知步骤：' + String(step) };
};

const runFlow = async (page) => {
  const T = CFG.timing;
  const P = CFG.platform;
  const M = CFG.messages;
  const baseArg = {
    usernameSelectors: P.usernameSelectors,
    passwordSelectors: P.passwordSelectors,
    submitSelectors: P.submitSelectors,
    loginHostPattern: P.loginHostPattern,
  };
  const runStep = (step) => page.evaluate(stepFn, Object.assign({ step: step }, baseArg));
  const openPage = async (url) => {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: T.navigationTimeoutMs });
  };
  const settleCurrentPage = async (extraMs) => {
    // 等待当前页资源与首屏脚本完成，避免登录跳转后的会话初始化被下一次导航打断。
    try {
      if (typeof page.waitForFunction === 'function') {
        await page.waitForFunction(() => document.readyState === 'complete', undefined, {
          timeout: Math.min(T.navigationTimeoutMs, 6000),
        });
      }
    } catch (err) {}
    await sleep(extraMs);
  };
  const inspectProbe = async () => {
    const res = await runStep('inspectProbe');
    if (!res || typeof res.loginRequired !== 'boolean') {
      throw new Error('登录检测探测结果无效');
    }
    return res.loginRequired;
  };
  const findForm = async () => {
    const deadline = Date.now() + T.formWaitMs;
    let navigatedIframeUrl = '';
    for (;;) {
      const res = await runStep('findLoginControls');
      if (res && res.passwordVisible) return res;
      if (
        res &&
        typeof res.iframeUrl === 'string' &&
        /^https?:\\/\\//i.test(res.iframeUrl) &&
        res.iframeUrl !== navigatedIframeUrl
      ) {
        // 跨域 iframe 内的表单无法用密码工具箱填充：把登录 iframe 作为顶层页面打开。
        navigatedIframeUrl = res.iframeUrl;
        try {
          await openPage(res.iframeUrl);
          await sleep(T.pollIntervalMs);
          continue;
        } catch (err) {}
      }
      if (Date.now() >= deadline) return null;
      await sleep(T.pollIntervalMs);
    }
  };
  const acceptAgreement = async () => {
    const res = await runStep('acceptAgreement');
    if (res && res.checkbox && typeof res.checkbox.x === 'number' && typeof res.checkbox.y === 'number') {
      await clickPoint(res.checkbox);
      await sleep(T.autofillSettleMs);
    }
  };
  const fieldsFilled = async () => {
    const res = await runStep('checkFieldsFilled');
    return !!(res && res.filled);
  };
  const clickPoint = async (point) => {
    if (!point) return;
    const x = Number(point.x);
    const y = Number(point.y);
    if (!isFinite(x) || !isFinite(y)) return;
    await page.mouse.click(x, y);
  };
  const press = async (key) => {
    await page.keyboard.press(key);
  };
  const tryAutofill = async (controls) => {
    let filled = false;
    if (controls && controls.username) {
      await clickPoint(controls.username);
      await sleep(T.autofillSettleMs);
      filled = await fieldsFilled();
      if (!filled) {
        await press('ArrowDown');
        await press('Enter');
        await sleep(T.autofillSettleMs);
        filled = await fieldsFilled();
      }
    }
    if (filled) return true;
    if (controls && controls.password) {
      await clickPoint(controls.password);
      await sleep(T.autofillSettleMs);
      filled = await fieldsFilled();
      if (!filled) {
        await press('ArrowDown');
        await press('Enter');
        await sleep(T.autofillSettleMs);
        filled = await fieldsFilled();
      }
    }
    return filled;
  };
  const submitForm = async () => {
    const res = await runStep('findSubmitButton');
    if (res && typeof res.x === 'number' && typeof res.y === 'number') {
      await clickPoint(res);
    } else {
      await press('Enter');
    }
  };
  const waitAfterSubmit = async () => {
    const deadline = Date.now() + T.submitWaitMs;
    let agreed = false;
    for (;;) {
      const res = await runStep('inspectAfterSubmit');
      if (
        res &&
        !agreed &&
        res.agreePoint &&
        typeof res.agreePoint.x === 'number' &&
        typeof res.agreePoint.y === 'number'
      ) {
        // 提交后弹出用户协议/隐私政策确认框时点击“同意”继续登录。
        agreed = true;
        await clickPoint(res.agreePoint);
        await sleep(T.autofillSettleMs);
        continue;
      }
      if (res && res.verificationRequired) return 'verification';
      if (res && !res.loginRequired) {
        // 登录跳转后页面可能还在初始化登录态或二次校验；等待稳定后再次确认，
        // 避免中途跳走导致会话未完整建立、紧接着的采集重试又回到登录页。
        await settleCurrentPage(T.verifySettleMs);
        const confirm = await runStep('inspectAfterSubmit');
        if (confirm && confirm.verificationRequired) return 'verification';
        if (confirm && !confirm.loginRequired) return 'done';
      }
      if (Date.now() >= deadline) return 'timeout';
      await sleep(T.pollIntervalMs);
    }
  };

  if (CFG.mode === 'check') {
    await openPage(P.probeUrl);
    await sleep(T.probeSettleMs);
    if (!(await inspectProbe())) {
      return okData('already_logged_in', '');
    }
  }

  await openPage(P.loginUrl);
  try {
    await page.cdp('Page.bringToFront');
  } catch (err) {}

  const controls = await findForm();
  if (!controls) return manual(M.formNotFound);
  const filled = await tryAutofill(controls);
  if (!filled) return manual(M.noSavedPassword);
  await acceptAgreement();
  await submitForm();
  const after = await waitAfterSubmit();
  if (after === 'verification') return manual(M.verificationRequired);
  if (after === 'timeout') return manual(M.autoLoginFailed);

  await openPage(P.probeUrl);
  await settleCurrentPage(T.verifySettleMs);
  if (await inspectProbe()) return manual(M.autoLoginNotVerified);
  // 二次加载探测页确认登录态已经稳定生效，而不是刚登录时的瞬时状态。
  try {
    await openPage(P.probeUrl);
  } catch (err) {}
  await settleCurrentPage(T.verifySettleMs);
  if (await inspectProbe()) return manual(M.autoLoginNotVerified);
  return okData('auto_login_success', '');
};

let task = null;
let result;
try {
  task = await createTaskSpace(CFG.taskSpaceName, { profileId: CFG.profileDirName });
  const page = task.page('p1');
  result = await runFlow(page);
} catch (err) {
  result = failed('登录检测失败：' + String((err && err.message) || err));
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
