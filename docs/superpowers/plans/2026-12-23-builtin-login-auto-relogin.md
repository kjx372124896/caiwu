# 内置默认登录页与自动重登实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让内置分类账号自带默认登录页，账号页可一键检测真实登录态并在失效时用 EGO 内置密码管理自动重登，采集遇到 `login_required` 时自动重登并重试一次。

**Architecture:** 登录流程拆成纯配置/判定（`loginFlow.ts`）、浏览器脚本（`loginScript.ts`）和 Node 端服务（`loginService.ts`）；账号检测和采集运行器共用同一登录服务。默认登录页由内置分类映射统一维护；App 层互斥锁串行所有驱动 EGO profile 的自动化操作。

**Tech Stack:** Electron、TypeScript、React、Vitest、Node 内置 `node:sqlite`、ego-browser JS API（task space / page / CDP / 鼠标键盘）、EGO 浏览器内置密码管理。

**Spec:** `docs/superpowers/specs/2026-12-23-builtin-login-auto-relogin-design.md`

## Global Constraints

- Windows 10+、Node 24、EGO lite 已安装并初始化；不引入新依赖。
- 不保存、不读取、不解密、不打印、不返回任何密码值；脚本只返回“字段是否非空”的布尔值和结果说明。禁止读取/解密 Chromium `Login Data`。
- 项目可能已有用户自己的未提交改动（如 `README.md`、`package.json`、`scripts/`）；每个提交只 `git add` 本任务列出的文件，不要整仓 `git add .`。
- 默认登录页精确值（不得改写编码）：
  - 聚水潭：`https://account.scm121.com/user/login`
  - 店铺账号：`https://loginmyseller.taobao.com/`
  - 阿里巴巴：`https://login.taobao.com/?redirect_url=https%3A%2F%2Flogin.1688.com%2Fmember%2Fjump.htm%3Ftarget%3Dhttps%253A%252F%252Flogin.1688.com%252Fmember%252FmarketSigninJump.htm%253FDone%253Dhttps%25253A%25252F%25252Fmember.1688.com%25252Fmember%25252Foperations%25252Fmember_operations_jump_engine.htm%25253Ftracelog%25253Dlogin%252526operSceneId%25253Dafter_pass_from_taobao_new%252526defaultTarget%25253Dhttps%2525253A%2525252F%2525252Fwork.1688.com%2525252F%2525253Ftracelog%2525253Dlogin_target_is_blank_1688&style=tao_custom&from=1688web`
  - WPS：`https://www.kdocs.cn/`
- 用户已确认：**每个 EGO 环境只保存一个该站点账号密码**；不增加“登录用户名”字段，不做账号身份比对，自动登录使用浏览器首条保存密码建议；界面提示需体现该前提。
- 用户已确认：使用 EGO 内置密码管理，不新建工作台密码库。
- 业务代码改动前先完成 Task 0 真实 EGO 自动填充验证；验证失败则停止自动填充实现并回报，不带不稳定实现上线。
- UI 文案使用中文；账号状态仍为 `pending_login` / `ready` / `expired`，不改 SQLite 表结构。
- 测试命令：`npx vitest run <path>`；最终验证 `npm test`、`npm run typecheck`、`npm run build`。
- 只有用户明确要求提交时才执行计划中的 Commit 步骤；否则完成测试后停下并汇报改动。

## Review Focus

- **隐私与密码安全**：任何测试、日志、脚本返回值都不得包含密码值；脚本只能读取非空布尔值。验证阶段需检查生成的脚本和结果标记没有字段值。
- **密码工具箱交互不可用**：真实 EGO 中下拉框不弹出、点击无填充或系统验证拦截时，必须落到人工处理提示并标记 `expired`，不能假成功或反复提交。
- **登录页形态变化**：默认扫码登录、密码登录标签切换、隐藏密码框、跨域 iframe 表单、找不到提交按钮时，要正确人工提示，不能把受保护页误判为未登录或已登录。
- **并发操作争用 profile**：采集、检测/自动重登、WPS 读表、打开环境、删除账号之间不得同时驱动同一 profile；一键检测必须整批持锁，冲突时明确拒绝。
- **采集重登只重试一次**：首次 `login_required` 后自动登录失败/抛错/重试仍失败时，不循环、不误改基础设施错误下的登录状态；重试前清理 `runDir` 残留文件。

---

### Task 0: 真实 EGO 密码工具箱自动填充验证（前置门禁）

**Files:**
- 无仓库文件改动；临时探针脚本放在系统临时目录或直接通过 `ego-browser nodejs` 执行。

**Interfaces:**
- Consumes: `createTaskSpace(name, { profileId })`、`page.goto()`、`page.cdp('Page.bringToFront')`、`page.mouse.click()`、`page.keyboard.press()`、`page.evaluate()`。
- Produces: 通过/失败结论；不通过时停止 Task 3–8 的自动填充实现并回报用户。

- [ ] **Step 1: 准备测试环境**

向用户确认一个已有该站点保存密码的测试 EGO profile 目录名（不要索取或记录密码明文）。若没有可用测试环境/已保存密码，停下来告知用户需要先准备，不要继续实现自动填充。

- [ ] **Step 2: 运行只读填充探针**

在临时脚本中替换 `PROFILE`、`LOGIN_URL` 后运行 `ego-browser nodejs < 脚本文件`。探针只点击、按 `ArrowDown`/`Enter` 并输出两个布尔值，不提交表单、不输出字段值：

```js
const PROFILE = '替换为测试 profile 目录名';
const LOGIN_URL = 'https://account.scm121.com/user/login';
const task = await createTaskSpace('wb-phase0-' + Date.now(), { profileId: PROFILE });
const page = task.page('p1');
try {
  await page.goto(LOGIN_URL);
  await page.cdp('Page.bringToFront');
  const at = await page.evaluate(() => {
    const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const center = (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
    const pw = [...document.querySelectorAll('input[type="password"]')].find(visible);
    const user = pw ? [...document.querySelectorAll('input')].filter((el) => visible(el) && el !== pw && ['text', 'email', 'tel', 'number'].includes(el.type)).find((el) => el.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING) : null;
    return { user: user ? center(user) : null, pass: pw ? center(pw) : null };
  });
  if (at.user) await page.mouse.click(at.user.x, at.user.y);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await new Promise((r) => setTimeout(r, 1000));
  const filled = await page.evaluate(() => {
    const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const pw = [...document.querySelectorAll('input[type="password"]')].find(visible);
    const user = pw ? [...document.querySelectorAll('input')].filter((el) => visible(el) && el !== pw && ['text', 'email', 'tel', 'number'].includes(el.type)).find((el) => el.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING) : null;
    return { passwordNonEmpty: !!(pw && String(pw.value || '').length), usernameNonEmpty: !!(user && String(user.value || '').length) };
  });
  console.log('WB_PHASE0', JSON.stringify({ foundFields: !!at.pass, ...filled }));
} finally {
  await task.finish({ keep: [] });
}
```

- [ ] **Step 3: 判定门禁**

预期（有已保存密码时）：`foundFields:true` 且 `passwordNonEmpty:true`，用户名存在时 `usernameNonEmpty:true`。若未填充，按“先点密码框再试一次 `ArrowDown`/`Enter`”复测一轮；仍失败则不进入 Task 3，直接向用户回报实际输出和可选方案（检测+人工登录，或改选工作台密码库）。对四个内置登录页有可用测试环境时分别验证并记录结论。

---

### Task 1: 内置默认登录页与账号编辑

**Files:**
- Create: `src/core/accounts/loginDefaults.ts`
- Create: `src/core/accounts/loginDefaults.test.ts`
- Modify: `src/core/accounts/accounts.ts`
- Modify: `src/core/accounts/accounts.test.ts`
- Modify: `src/core/app.ts`
- Modify: `src/core/app.test.ts`
- Modify: `src/main/ipc.test.ts`
- Modify: `src/renderer/src/pages/AccountsPage.tsx`
- Modify: `src/renderer/src/pages/AccountsPage.test.tsx`

**Interfaces:**
- Produces:
  - `BUILTIN_LOGIN_URLS: Readonly<Record<string, string>>`
  - `builtinLoginUrlForCategoryName(name: string): string | null`
  - `isBuiltinLoginCategoryName(name: string): boolean`
  - `resolveAccountLoginUrl(categoryName: string, storedUrl: string): string`
  - `syncBuiltinAccountLoginUrls(db: Db): void`
- Modifies: `AccountService.setDefaultLoginUrl` 对内置分类抛错；`AccountService.openEnv` 使用 `resolveAccountLoginUrl`；`create` 写入内置默认登录页；App 启动调用 `syncBuiltinAccountLoginUrls(db)`。

- [ ] **Step 1: 写失败测试 `src/core/accounts/loginDefaults.test.ts`**

覆盖断言：
- `BUILTIN_LOGIN_URLS` 四个键值精确等于 Global Constraints 中的 URL（特别断言阿里巴巴字符串完整含 `%252526defaultTarget` 与 `from=1688web`）。
- `builtinLoginUrlForCategoryName('聚水潭')` 返回聚水潭 URL；`builtinLoginUrlForCategoryName('自建')` 返回 `null`。
- `resolveAccountLoginUrl('聚水潭', '')` 返回内置 URL；`resolveAccountLoginUrl('自建', 'https://x.test/login')` 返回保存值。
- `syncBuiltinAccountLoginUrls(db)`：建内置分类 + 自建分类，插入两个账号（内置账号旧 URL 为空/错误值、自建账号保存自定义 URL），调用后内置账号被改为内置 URL、自建账号保持原值；WPS 分类账号同步为 kdocs URL。

运行：`npx vitest run src/core/accounts/loginDefaults.test.ts`，预期因模块不存在失败。

- [ ] **Step 2: 实现 `src/core/accounts/loginDefaults.ts`**

使用 `transaction(db, ...)` 批量更新（不修改 `updated_at`）；同步只处理 `account_categories.is_builtin = 1` 且分类名在内置映射中的账号。运行 Step 1 测试，预期 PASS。

- [ ] **Step 3: 扩展账号服务失败测试 `src/core/accounts/accounts.test.ts`**

更新/新增断言：
- 用内置分类创建账号（如 `categoryName: '聚水潭'`）→ `defaultLoginUrl` 等于聚水潭内置 URL；自建分类账号 → `defaultLoginUrl === ''`。
- 原有的默认登录页校验/清除/openEnv 测试改用自建分类名（如 `测试分类`），保留 HTTP(S) 校验、留空清除、自定义启动页行为。
- `setDefaultLoginUrl` 对聚水潭内置账号抛出 `内置分类账号的默认登录页由系统提供，不能修改`；对 WPS 账号仍抛出匹配 `/内置 WPS 账号/` 的错误。
- `openEnv` 对内置账号即使数据库 `default_login_url` 为空也传内置 `{ startUrl }`；自建账号按存储值打开或空白。

运行该文件，预期新断言失败。

- [ ] **Step 4: 修改 `src/core/accounts/accounts.ts`**

- `create` 的 INSERT 增加 `default_login_url`，值为 `builtinLoginUrlForCategoryName(category.name) ?? ''`。
- `setDefaultLoginUrl`：先执行现有 `assertNotBuiltinWpsAccount`，再查询账号所属分类名；内置分类名抛上述新错误；自建分类保持原校验/更新。
- `openEnv`：查询账号所属分类名，`const loginUrl = resolveAccountLoginUrl(categoryName, account.default_login_url)`，有值传 `{ startUrl: loginUrl }`，否则无 startUrl。
- 不要改变账号 `login_status` 的创建逻辑（Task 4 再改）。

运行 `npx vitest run src/core/accounts/accounts.test.ts src/core/accounts/loginDefaults.test.ts`，预期 PASS。

- [ ] **Step 5: App 启动同步与测试**

- `src/core/app.ts` 在 `ensureBuiltInWpsAccount(db, { now })` 之后调用 `syncBuiltinAccountLoginUrls(db)`。
- `src/core/app.test.ts` 增加：创建内置分类账号并手工将 DB `default_login_url` 改为空，关闭后重开 App，账号默认登录页恢复为内置 URL；自建分类账号自定义 URL 保持不变。
- 运行 `npx vitest run src/core/app.test.ts`，预期 PASS。

- [ ] **Step 6: 更新 IPC 测试**

`src/main/ipc.test.ts` 的转发测试中：
- 新建的聚水潭账号列表项 `defaultLoginUrl` 为聚水潭内置 URL；`openEnv` 调用带 `{ startUrl: 聚水潭URL }`。
- `setDefaultLoginUrl` 对内置账号调用应 reject（匹配“由系统提供，不能修改”）。
- 另建一个自建分类账号，验证 `setDefaultLoginUrl` 修改及 `openEnv` 使用自定义 URL 仍可用。
- 运行 `npx vitest run src/main/ipc.test.ts`，预期 PASS。

- [ ] **Step 7: 账号编辑弹窗内置登录页只读**

`src/renderer/src/pages/AccountsPage.tsx`：
- `handleSaveEdit` 仅在账号所属分类不是内置分类（`!category?.isBuiltin`）时才比较并调用 `setDefaultLoginUrl`。
- 编辑弹窗中：内置分类账号不渲染“默认登录页”输入框，改为只读文案 `默认登录页（内置）：<url>`（`account.defaultLoginUrl` 为空时显示 `<url>` 从 `account` 取，正常应已同步）；自建分类保持原输入框、提示与保存推断。WPS 仍无编辑入口。
- 编辑弹窗增加常驻提示：`自动登录使用 EGO 内置密码管理工具，请确保每个环境只保存该账号在本站点的密码。`（内置与自建分类账号都显示）
- 新增账号建内置账号无需输入登录页。

`src/renderer/src/pages/AccountsPage.test.tsx`：
- 测试 ACCOUNT（聚水潭分类）使用 `defaultLoginUrl: JST_URL`；内置账号编辑弹窗只有 1 个 textbox（名称），展示只读内置地址与“一个环境只保存该账号密码”提示，保存只调用 `rename`。
- 新增自建分类 fixture（`isBuiltin: false`）与自建账号，原“编辑名称+默认登录页 / 清空 / 非法 URL 保留表单”测试迁移到自建账号。
- 运行 `npx vitest run src/renderer/src/pages/AccountsPage.test.tsx src/renderer/src/App.test.tsx`，预期 PASS。

- [ ] **Step 8: 类型检查并提交**

运行 `npm run typecheck`。提交（仅在用户允许提交时）：

```bash
git add src/core/accounts/loginDefaults.ts src/core/accounts/loginDefaults.test.ts src/core/accounts/accounts.ts src/core/accounts/accounts.test.ts src/core/app.ts src/core/app.test.ts src/main/ipc.test.ts src/renderer/src/pages/AccountsPage.tsx src/renderer/src/pages/AccountsPage.test.tsx
git commit -m "feat: add built-in default login pages per category"
```

---

### Task 2: 登录平台配置与判定纯函数

**Files:**
- Create: `src/core/accounts/loginFlow.ts`
- Create: `src/core/accounts/loginFlow.test.ts`

**Interfaces:**
- Produces:
  - `interface LoginPlatformConfig { loginUrl: string; probeUrl: string; loginHostPattern: string; usernameSelectors: string[]; passwordSelectors: string[]; submitSelectors: string[] }`
  - `resolveLoginPlatform(input: { categoryName: string; defaultLoginUrl: string }): LoginPlatformConfig | null`
  - `isLoginPageState(input: { url: string; title: string; passwordVisible: boolean; loginHostPattern: string }): boolean`
  - `isVerificationState(input: { text: string; hasCaptchaElement: boolean }): boolean`
  - `LOGIN_MESSAGES`（见 Step 2 精确文案）
  - `type LoginScriptOutcome = 'already_logged_in' | 'auto_login_success' | 'manual_login_required'`
  - `interface LoginScriptData { outcome: LoginScriptOutcome; message: string }`

- [ ] **Step 1: 写失败测试 `loginFlow.test.ts`**

断言：
- 四个内置分类的 `loginUrl` 与默认登录页一致；`probeUrl` 分别为：
  - 聚水潭 `https://gyl.scm121.com/channel/my/exportOrder`
  - 店铺账号 `https://myseller.taobao.com/home.htm/whale-accountant/pay/capital/home?active=fund_month`
  - 阿里巴巴 `https://air.1688.com/app/ctf-page/trade-order-list/buyer-order-list.html`
  - WPS `https://www.kdocs.cn/`
- 自建分类传 `defaultLoginUrl: 'https://example.test/login'` → `loginUrl === probeUrl === 该地址`，使用通用 `loginHostPattern`；传空 URL → `null`。
- `isLoginPageState`：`passwordVisible:true` 返回 true；目标 URL 命中 `loginHostPattern`（如 `https://login.taobao.com/x`、`https://account.scm121.com/user/login`）返回 true；标题含“登录”返回 true；受保护页（URL `https://gyl.scm121.com/channel/my/exportOrder`、标题“导出订单”、passwordVisible false）返回 false。隐藏密码框由调用方传入 `passwordVisible:false`，不得误判。
- `isVerificationState`：文本含“请完成验证/请完成安全验证/拖动滑块/滑动验证/二次验证/短信验证码已发送/请输入短信验证码/身份验证/人机验证”返回 true；`hasCaptchaElement:true` 返回 true；仅含“扫码登录”或普通登录页的“验证码登录/短信验证码登录”切页文案返回 false（避免把常驻登录方式文案误判为验证挑战，真正验证挑战通常伴随验证码容器或明确提示语）。
- `resolveLoginPlatform({ categoryName: '聚水潭', defaultLoginUrl: 'https://wrong.example' })` 仍返回内置聚水潭登录页，忽略过期存储值。

运行：`npx vitest run src/core/accounts/loginFlow.test.ts`，预期失败。

- [ ] **Step 2: 实现 `loginFlow.ts`**

导出 `LOGIN_MESSAGES` 精确文案：

```ts
export const LOGIN_MESSAGES = {
  formNotFound: '未识别到登录表单，请打开环境手动登录',
  noSavedPassword: '未从密码工具箱获取到已保存的账号密码，请先在 EGO 密码管理工具中保存该站点账号密码并允许自动填充',
  verificationRequired: '需要完成验证或扫码，请打开环境手动登录',
  autoLoginFailed: '自动登录未成功，请检查密码工具箱中的账号密码是否正确，或打开环境手动登录',
  autoLoginNotVerified: '自动填充后仍未登录，请检查密码工具箱中的账号密码是否正确，或打开环境手动登录',
  profileMissing: '环境尚未初始化，请先打开环境完成登录',
  notConfigured: '未设置默认登录页，无法检测登录状态',
} as const
```

- 平台配置使用 `BUILTIN_LOGIN_URLS` 与 `loginHostPattern`：
  - 聚水潭：`account\\.scm121\\.com|passport\\.scm121\\.com|\\/login`
  - 店铺账号：`login\\.taobao\\.com|login\\.alimama\\.com|passport\\.|member\\/login|\\/login`
  - 阿里巴巴：`login\\.taobao\\.com|login\\.1688\\.com|passport\\.|sso|\\/login`
  - WPS：`account\\.wps\\.cn|passport\\.|login\\.kdocs|\\/login`
  - 通用自建：`login|passport|sso|signin`
- 用户名选择器包含通用 `input[type="text"]`、`input[type="email"]`、`input[type="tel"]`、`input[name*="user" i]`、`input[name*="account" i]`、`input[name*="login" i]`；店铺/阿里增加 `#fm-login-id`、`input[name="fm-login-id"]`、`input[name="loginId"]`、`#loginId`；密码选择器以 `input[type="password"]` 兜底并包含 `input[name="fm-login-password"]`、`input[name="loginPassword"]`；提交选择器包含 `button[type="submit"]`、`input[type="submit"]`。文本按钮“登录/登录/Sign in/Log in”在 Task 3 的页面查找函数里按可见文案处理。
- `isLoginPageState` 用 `try { new RegExp(loginHostPattern, 'i').test(url) } catch { false }`，标题匹配 `/登录|sign\s*in|log\s*in/i`；`isVerificationState` 用 `/请完成验证|请完成安全验证|拖动滑块|滑动验证|二次验证|短信验证码已发送|请输入短信验证码|身份验证|人机验证|captcha|verification/i`，并靠 `hasCaptchaElement` 覆盖普通“验证码”挑战（不把常驻“验证码登录/扫码登录”标签当验证挑战）。
- 函数必须自包含，方便 Task 3 通过 `.toString()` 嵌入页面脚本。

运行测试，预期 PASS。

- [ ] **Step 3: 提交**

```bash
git add src/core/accounts/loginFlow.ts src/core/accounts/loginFlow.test.ts
git commit -m "feat: add login flow config and detection helpers"
```

---

### Task 3: 登录探测与密码工具箱自动填充脚本

**Files:**
- Create: `src/core/accounts/loginScript.ts`
- Create: `src/core/accounts/loginScript.test.ts`

**Interfaces:**
- Consumes: `LoginPlatformConfig`、`LOGIN_MESSAGES`、`isLoginPageState`、`isVerificationState`、`LoginScriptOutcome`、`LoginScriptData`（Task 2）。
- Produces:
  - `interface LoginTiming { navigationTimeoutMs: number; probeSettleMs: number; formWaitMs: number; pollIntervalMs: number; autofillSettleMs: number; submitWaitMs: number; verifySettleMs: number }`
  - `DEFAULT_LOGIN_TIMING = { navigationTimeoutMs: 30000, probeSettleMs: 1500, formWaitMs: 15000, pollIntervalMs: 500, autofillSettleMs: 600, submitWaitMs: 30000, verifySettleMs: 1500 }`
  - `type LoginScriptMode = 'check' | 'auto-login'`
  - `buildLoginScript(input: { taskSpaceName: string; profileDirName: string; platform: LoginPlatformConfig; mode: LoginScriptMode; timing?: Partial<LoginTiming> }): string`

**脚本协议：** 通过 `console.log('__WB_RESULT__' + JSON.stringify(...))` 输出：
- 成功：`{ status:'ok', downloads: [], data: LoginScriptData }`
- 失败：`{ status:'failed', message: '登录检测失败：…', downloads: [] }`

- [ ] **Step 1: 写失败测试 `loginScript.test.ts`**

仿照 `src/core/collection/items/jstItems.test.ts` 用 `AsyncFunction` 执行生成脚本，提供假 `createTaskSpace`/`page`/`console`。假 `page` 支持 `goto`、`url`、`title`、`evaluate`（按 `arg.step` 返回预设值并记录步骤）、`cdp`（记录 `Page.bringToFront`）、`mouse.click`、`keyboard.press`；`task.finish` 计数。

测试（都使用极小的 `timing`，如 `probeSettleMs: 1, pollIntervalMs: 1, autofillSettleMs: 1, ...`）：
1. `check` 模式探测返回 `{ loginRequired:false }` → `parseResultMarker` 结果 `status:'ok'`，`data.outcome === 'already_logged_in'`；只访问 `probeUrl`，不调用鼠标/键盘，不打开登录页。
2. `check` 模式探测登录页 → 打开 `loginUrl`；`findLoginControls` 返回 `{ passwordVisible:true, username:{x,y}, password:{x,y} }`；点击用户名后 `checkFieldsFilled` 返回 `{ filled:true }`；点击提交按钮后 `inspectAfterSubmit` 先返回 `{ loginRequired:true, verificationRequired:false }` 再返回 `{ loginRequired:false, verificationRequired:false }`；验证探测返回 `{ loginRequired:false }` → `auto_login_success`。断言调用 `page.cdp('Page.bringToFront')`、点击坐标、提交按钮点击或回车、结果 marker 不含任何字段值。另断言 `findSubmitButton` 返回 `null` 时会调用 `keyboard.press('Enter')` 提交。
3. `auto-login` 模式跳过首次探测，直接打开 `loginUrl`；成功后仍访问 `probeUrl` 验证 → `auto_login_success`。
4. 保存密码无填充：点击用户名、方向下+回车、点击密码框后 `checkFieldsFilled` 始终 `{ filled:false }` → `manual_login_required`，message 精确等于 `LOGIN_MESSAGES.noSavedPassword`；不点击提交按钮。
5. 提交后 `inspectAfterSubmit` 返回 `{ loginRequired:true, verificationRequired:true }` → 立即 `manual_login_required`，message 为 `verificationRequired`，不再验证探测。
6. 提交后一直 `{ loginRequired:true, verificationRequired:false }` 到超时 → `manual_login_required`，message 为 `autoLoginFailed`。
7. 提交后看似成功但验证探测仍 `{ loginRequired:true }` → `manual_login_required`，message 为 `autoLoginNotVerified`。
8. `findLoginControls` 一直 `{ passwordVisible:false, switched:false }` 到超时 → `manual_login_required`，message 为 `formNotFound`。
9. `findLoginControls` 首次返回 `{ passwordVisible:false, switched:true }`（点“密码登录”标签）再次返回表单 → 正常继续场景 2。
10. 脚本抛错（如 `goto` reject）→ `status:'failed'` 且 message 以 `登录检测失败：` 开头；`task.finish({ keep: [] })` 仍被调用；`createTaskSpace` 收到 `{ profileId: profileDirName }`。
11. 生成脚本包含阿里巴巴完整 URL（含 `%252526defaultTarget` 和 `from=1688web`），并对结果只读取布尔值。

运行测试，预期失败。

- [ ] **Step 2: 实现 `loginScript.ts`**

要求：
- 脚本结构仿照采集脚本：拼接纯函数源码 + `const CFG = ${JSON.stringify(config)}` + 自包含 `stepFn` + `runFlow` + `createTaskSpace` + `finally task.finish({ keep: [] })`。
- `stepFn` 按 `arg.step` 处理：
  - `inspectProbe`：找可见密码框，调用内嵌 `isLoginPageState({ url: location.href, title: document.title, passwordVisible, loginHostPattern: arg.loginHostPattern })`，返回 `{ loginRequired }`。
  - `findLoginControls`：按 `passwordSelectors` 找可见密码框；找不到时查找可见可点击文案含“密码登录/账号登录/密码登陆/账号登陆”的元素，点击并返回 `{ passwordVisible:false, switched:true }`；找到密码框则按 `usernameSelectors` 找可见且位于密码框之前的用户名框（`compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING`），`scrollIntoView({ block:'center' })` 后返回 `{ passwordVisible:true, username: {x,y}|null, password:{x,y} }`。
  - `checkFieldsFilled`：找可见用户名框/密码框，返回 `{ filled: boolean }`，只判断 `.value` 长度，不返回值（没有用户名框时只要求密码框非空）。
  - `findSubmitButton`：按 `submitSelectors` 与可见文案（`登录/登 录/立即登录/登陆/Sign in/Log in`）找按钮，优先密码框所在 form 内，返回中心坐标或 `null`。
  - `inspectAfterSubmit`：用 `isLoginPageState` 判 `loginRequired`，用 `isVerificationState({ text: document.body.innerText.slice(0, 8000), hasCaptchaElement })` 判 `verificationRequired`；验证码容器选择器包含 `[class*="captcha" i], [id*="captcha" i], iframe[src*="captcha" i], [class*="baxia" i], [id*="nocaptcha" i]` 并只算可见元素。
- `runFlow`：
  1. `mode === 'check'`：`goto(probeUrl)` → 等待 `probeSettleMs` → `inspectProbe`；未要求登录则输出 `already_logged_in` 并返回。
  2. `goto(loginUrl)`，尝试 `page.cdp('Page.bringToFront')`（失败忽略）；轮询 `findLoginControls` 直到 `formWaitMs`。每次 `switched:true` 后等待 `pollIntervalMs` 再查；超时 → `formNotFound`。
  3. 自动填充尝试：若 `username` 存在，真实鼠标点击用户名 → 等待 `autofillSettleMs` → `checkFieldsFilled`；未填充则 `keyboard.press('ArrowDown')`、`keyboard.press('Enter')`、等待后检查。仍未填充：若 `password` 存在，点击密码框、等待、检查，未填充再按 `ArrowDown`/`Enter`、等待检查。仍 `filled:false` → `noSavedPassword`。
  4. 提交：`findSubmitButton` 有坐标则鼠标点击，否则 `keyboard.press('Enter')`。
  5. 轮询 `inspectAfterSubmit` 直到 `submitWaitMs`：`verificationRequired` → `verificationRequired`；`!loginRequired` → 跳出；超时 → `autoLoginFailed`。
  6. 验证：`goto(probeUrl)` → 等待 `verifySettleMs` → `inspectProbe`；仍 `loginRequired` → `autoLoginNotVerified`；否则输出 `auto_login_success`。
  7. `try/catch/finally`：异常输出 `failed`，finally 关闭 task；日志中不得输出字段值或完整页面文本。
- 按 `LoginTiming` 合并默认值传入 CFG。

运行 `npx vitest run src/core/accounts/loginScript.test.ts`，预期 PASS。

- [ ] **Step 3: 提交**

```bash
git add src/core/accounts/loginScript.ts src/core/accounts/loginScript.test.ts
git commit -m "feat: add EGO login probe and password-manager autofill script"
```

---

### Task 4: 登录服务、单账号检测 API 与状态语义

**Files:**
- Create: `src/core/accounts/loginService.ts`
- Create: `src/core/accounts/loginService.test.ts`
- Modify: `src/core/accounts/accounts.ts`、`src/core/accounts/accounts.test.ts`
- Modify: `src/core/app.ts`、`src/core/app.test.ts`
- Modify: `src/shared/api.ts`、`src/shared/channels.ts`、`src/preload/index.ts`、`src/main/ipc.ts`、`src/main/ipc.test.ts`
- Modify: `src/renderer/src/pages/AccountsPage.tsx`、`src/renderer/src/pages/AccountsPage.test.tsx`
- Modify: `src/renderer/src/App.test.tsx`

**Interfaces:**
- Consumes: `resolveLoginPlatform`、`LOGIN_MESSAGES`、`LoginScriptData`（Task 2）；`buildLoginScript`（Task 3）；`resolveAccountLoginUrl`（Task 1）。
- Produces:
  - `type LoginCheckOutcome = 'already_logged_in' | 'auto_login_success' | 'manual_login_required' | 'profile_missing' | 'not_configured'`
  - `interface LoginCheckResult { accountId: string; status: LoginStatus; outcome: LoginCheckOutcome; message: string }`
  - `interface LoginService { checkLoginStatus(accountId: string): Promise<LoginCheckResult>; autoLoginAccount(accountId: string): Promise<LoginCheckResult>; markLoginStatus(accountId: string, status: LoginStatus): void }`
  - `createLoginService(db: Db, deps: { ego: Pick<EgoCli, 'listProfiles'>; runLoginScript: (script: string) => Promise<ScriptResult>; now?: () => Date; newId?: () => string }): LoginService`
  - `WorkbenchApi.accounts.checkLoginStatus(id: string): Promise<LoginCheckResult>`（移除 `refreshLoginStatus`）

- [ ] **Step 1: 写失败测试 `loginService.test.ts`**

用内存 SQLite（`createTestDb()`/迁移）建分类、账号（含 profile_dir_name）并注入假 ego/runLoginScript。断言：
1. 已登录：脚本返回 `{ status:'ok', downloads:[], data:{ outcome:'already_logged_in', message:'' } }` → 返回 `status:'ready', outcome:'already_logged_in'`，DB `login_status='ready'` 且 `updated_at` 更新；传给 `runLoginScript` 的脚本包含 `"mode":"check"`、账号 `profileDirName` 和聚水潭登录页/探测页常量。
2. 自动重登成功（check 模式）：脚本返回 `auto_login_success` → `status:'ready'`。
3. 需人工：脚本返回 `manual_login_required, message:'需要完成验证或扫码，请打开环境手动登录'` → `status:'expired'`，DB 写 `expired`，message 原样返回。
4. `autoLoginAccount`：脚本包含 `"mode":"auto-login"`；成功 → `ready`；人工 → `expired`。
5. profile 未登记（ego `listProfiles` 不含该目录）→ 不调用 `runLoginScript`；返回 `outcome:'profile_missing', status:'pending_login', message: LOGIN_MESSAGES.profileMissing`，DB 写 `pending_login`。
6. 自建分类无默认登录页（profile 已登记）→ 不调用脚本；返回 `outcome:'not_configured'`，`status` 保持账号原值，DB 不更新 `updated_at`，message 为 `LOGIN_MESSAGES.notConfigured`。
7. `runLoginScript` 返回 `status:'failed'` 或 `data` 结构非法/outcome 非法 → reject，DB 原状态与 `updated_at` 不变。
8. `ego.listProfiles` 抛错 → reject，DB 不变。
9. 账号不存在 → reject `/账号不存在/`，不调用 ego/脚本。
10. `markLoginStatus(id, 'ready')` 写 DB 并更新 `updated_at`。
11. 自建分类有默认登录页 → 脚本使用该 URL 作为 loginUrl/probeUrl。

运行：`npx vitest run src/core/accounts/loginService.test.ts`，预期失败。

- [ ] **Step 2: 实现 `loginService.ts`**

- 查询账号 join 分类：`id, name, profile_dir_name, default_login_url, login_status, category_name`。
- 共用内部 `run(accountId, mode)`：查账号 → `ego.listProfiles()`（抛错不写库）→ profile 缺失写 `pending_login` 返回 `profile_missing` → `resolveAccountLoginUrl` → `resolveLoginPlatform` 为 null 返回 `not_configured` 且不改库 → `buildLoginScript({ taskSpaceName: 'wb-login-' + newId().slice(0, 8), profileDirName, platform, mode })` → `runLoginScript` → 校验 `status === 'ok'` 与 `data` 形状 → outcome 映射 `manual_login_required → expired`，其余 → `ready` → 写库并返回 `LoginCheckResult`。
- `markLoginStatus` 用 `now().toISOString()` 更新 `login_status, updated_at`。
- 脚本失败时抛 `new Error(result.message || '登录检测失败')`；不要改变 DB。

运行测试，预期 PASS。

- [ ] **Step 3: 移除旧刷新并调整创建状态**

- `src/core/accounts/accounts.ts`：删除 `refreshLoginStatus` 方法/接口/返回项；`create` 不再在 profile 登记成功后把状态改成 `ready`（reused 分支和新 profile 分支都保持事务插入的 `pending_login`；不再需要第二次 readiness probe）。
- `src/core/accounts/accounts.test.ts`：删除 `refreshLoginStatus` 的 describe；更新原先断言创建后 `ready` 的用例为 `pending_login`（含复用已有 profile 的用例）；检查所有用 `UPDATE accounts SET login_status` 注入数据库失败/异常的测试（例如“does not delete a reused local profile when account creation fails”），改为在仍会执行的 SQL（如 `INSERT INTO accounts`）上抛错，保持清理与回滚覆盖；保留创建失败清理等无关测试。
- 运行 `npx vitest run src/core/accounts/accounts.test.ts`，预期 PASS。

- [ ] **Step 4: 接线 App、IPC、preload 与共享类型**

- `src/core/app.ts`：
  - `createWorkbenchApp` 选项新增 `runLoginScript?: (script: string) => Promise<ScriptResult>`；默认实现 `(script) => runEgoScript({ script, timeoutMs: 150000 }).result`。
  - 创建 `loginService = createLoginService(db, { ego, runLoginScript, now, newId })`。
  - `WorkbenchApp.accounts` 移除 `refreshLoginStatus`，新增 `checkLoginStatus(id): Promise<LoginCheckResult>`；实现先 `assertAccountNotRemoving(id)`，再调用 `loginService.checkLoginStatus(id)`（Task 5 再加锁）。
- `src/shared/api.ts`：type-only import `LoginCheckResult`；accounts 移除 `refreshLoginStatus`，新增 `checkLoginStatus(id): Promise<LoginCheckResult>`。
- `src/shared/channels.ts`：accounts 键 `refreshLoginStatus` 改为 `checkLoginStatus: 'wb:accounts:checkLoginStatus'`。
- `src/preload/index.ts`：实现 `checkLoginStatus: (id) => invoke(CHANNELS.accounts.checkLoginStatus, id)`，移除旧方法。
- `src/main/ipc.ts`：注册 `CHANNELS.accounts.checkLoginStatus` → `app.accounts.checkLoginStatus(id)`，移除旧 handler。
- `src/core/app.test.ts`：将原 `passes through accounts.refreshLoginStatus...` 改为通过注入 `ego`（profile 已登记）与 `runLoginScript` 返回 `auto_login_success`，断言 `app.accounts.checkLoginStatus(id)` 返回 `status:'ready'`、列表状态 `ready`、脚本含 `"mode":"check"`；再加 profile 缺失返回 `pending_login` 的接线断言。
- `src/main/ipc.test.ts`：`EXPECTED_TREE.accounts` 用 `checkLoginStatus` 替换 `refreshLoginStatus`（总 leaf 数仍 51）；新增/调整调用 `CHANNELS.accounts.checkLoginStatus` 在 ego profile 不存在时返回 `pending_login` 的用例（不实际启动 EGO）。
- `src/renderer/src/App.test.tsx` stub 的 accounts 用 `checkLoginStatus: vi.fn()` 替换 `refreshLoginStatus`。
- 运行 `npx vitest run src/core/app.test.ts src/main/ipc.test.ts src/renderer/src/App.test.tsx`，预期 PASS。

- [ ] **Step 5: 账号页单行按钮改为“检测状态”**

- `src/renderer/src/pages/AccountsPage.tsx`：每行按钮文案 `刷新登录状态` → `检测状态`；点击调用 `window.workbench.accounts.checkLoginStatus(account.id)` 后 `reload(activeCategoryId)`。
- `src/renderer/src/pages/AccountsPage.test.tsx`：stub 用 `checkLoginStatus`（返回 `{ accountId, status, outcome, message }`）替换 `refreshLoginStatus`；相关按钮名改为 `检测状态`；测试期望调用 `checkLoginStatus('acc1')` 并按 mock 的 `list` 更新徽标/WPS 分类按钮存在。
- 运行 `npx vitest run src/renderer/src/pages/AccountsPage.test.tsx`，预期 PASS。

- [ ] **Step 6: 类型检查并提交**

运行 `npm run typecheck`。提交：

```bash
git add src/core/accounts/loginService.ts src/core/accounts/loginService.test.ts src/core/accounts/accounts.ts src/core/accounts/accounts.test.ts src/core/app.ts src/core/app.test.ts src/shared/api.ts src/shared/channels.ts src/preload/index.ts src/main/ipc.ts src/main/ipc.test.ts src/renderer/src/pages/AccountsPage.tsx src/renderer/src/pages/AccountsPage.test.tsx src/renderer/src/App.test.tsx
git commit -m "feat: add real login status check service and API"
```

---

### Task 5: App 级自动化互斥锁

**Files:**
- Create: `src/core/automationLock.ts`
- Create: `src/core/automationLock.test.ts`
- Modify: `src/core/app.ts`
- Modify: `src/core/app.test.ts`

**Interfaces:**
- Produces:
  - `type AutomationOwner = 'collection' | 'login-check' | 'wps-inspect' | 'account-remove' | 'open-env'`
  - `automationBusyMessage(attempted: AutomationOwner, current: AutomationOwner): string`
  - `createAutomationLock(): { acquire(owner: AutomationOwner): () => void }`
- 锁为同步获取、可重复释放安全（release 幂等）；被占用时抛 `automationBusyMessage(attempted, current)`。

**占用规则（必须保持）：**
- 采集 `run` / `runItem` / `retryRun`：获取 `collection`，`await runner.*` 成功后保持锁直到 `collectionRunner.whenIdle()` resolve，再释放；启动失败立即释放。
- 单账号检测 `accounts.checkLoginStatus`：获取 `login-check`，await 完成 finally 释放。
- `collection.inspectWpsSpreadsheet`：获取 `wps-inspect`，finally 释放。
- `accounts.openEnv`：先 `assertAccountNotRemoving`，获取 `open-env`，finally 释放。
- `accounts.remove`：保留现有 `removingAccounts` 保护和等待 `collectionRunner.whenIdle()` 的行为；等待结束后获取 `account-remove` 锁执行删除，finally 释放并在外层移除 `removingAccounts`。
- `accounts.checkLoginStatus` 先 `assertAccountNotRemoving`。

**错误文案：**
- 尝试 `login-check` 遇到 `collection` → `当前有采集任务正在运行，请等待结束后再检测登录状态`
- 遇到 `login-check` → `正在检测登录状态，请等待完成后再操作`
- 遇到 `collection` → `当前有采集任务正在运行，请等待结束后再操作`
- 遇到 `account-remove` → `账号正在删除，请等待完成后再操作`
- 遇到 `wps-inspect` → `正在读取 WPS 在线表格，请等待完成后再操作`
- 遇到 `open-env` → `正在打开环境，请等待完成后再操作`

- [ ] **Step 1: 写失败测试 `automationLock.test.ts`**

断言：acquire 成功返回 release；release 后再 acquire 成功；重复调用同一 release 不报错；占用时再次 acquire 抛对应 owner 的错误文案；各 `automationBusyMessage` 组合覆盖上述 6 条。

- [ ] **Step 2: 实现 `automationLock.ts`**

简单闭包 `let owner: AutomationOwner | null = null`，acquire 同步检查、设置并返回幂等释放函数。

运行 `npx vitest run src/core/automationLock.test.ts`，预期 PASS。

- [ ] **Step 3: 在 App 中接入锁并写失败/通过测试**

`src/core/app.ts`：
- 创建 `const automationLock = createAutomationLock()` 和 `withAutomationLock<T>(owner, fn)` 辅助。
- 按上述占用规则包裹各方法；`startCollection` 辅助保持 collection 锁到 `whenIdle()`；`accounts.remove` 保留原有等待采集语义。
- 注意锁必须在第一个 `await` 前同步获取；`run` / `runItem` / `retryRun` 在 `assertNoAccountRemoval()` 之后获取。

`src/core/app.test.ts` 新增用例：
1. 采集进行中（用 deferred `runScript` 卡住），`accounts.checkLoginStatus` 抛 `当前有采集任务正在运行，请等待结束后再检测登录状态`；`openEnv` 抛采集运行中文案；`inspectWpsSpreadsheet` 抛对应文案；等待采集 `whenIdle()` 后 `openEnv` 可再次调用成功。现有“删除等待在途采集完成”测试仍通过。
2. 检测进行中（deferred `runLoginScript`，ego profile 已登记），`collection.run`、`collection.runItem`、`collection.retryRun`、`inspectWpsSpreadsheet`、`accounts.openEnv` 均抛 `正在检测登录状态，请等待完成后再操作`；释放脚本后检测完成，后续操作恢复可用。
3. 检测进行中调用 `accounts.remove` 抛 `正在检测登录状态，请等待完成后再操作`，账号仍存在；检测完成后删除成功（或在原删除保护测试基础上补充）。
4. 重复点击 `accounts.checkLoginStatus`：第二个并发调用抛 `正在检测登录状态，请等待完成后再操作`。
5. `run` / `runItem` / `retryRun` 获取锁后触发 runner 自身失败时锁被释放，下一次操作不会被永久阻塞。

运行 `npx vitest run src/core/app.test.ts`，预期 PASS。

- [ ] **Step 4: 类型检查并提交**

运行 `npm run typecheck`。提交：

```bash
git add src/core/automationLock.ts src/core/automationLock.test.ts src/core/app.ts src/core/app.test.ts
git commit -m "feat: serialize EGO profile automation operations"
```

---

### Task 6: 批量登录检测接口与进度事件

**Files:**
- Modify: `src/core/accounts/loginService.ts`（仅导出类型，可按需补充辅助）
- Modify: `src/core/app.ts`、`src/core/app.test.ts`
- Modify: `src/shared/api.ts`、`src/shared/channels.ts`
- Modify: `src/preload/index.ts`、`src/main/ipc.ts`、`src/main/ipc.test.ts`
- Modify: `src/renderer/src/App.test.tsx`（stub 补齐）

**Interfaces:**
- Produces in `src/core/accounts/loginService.ts`（类型）：
  - `interface LoginCheckProgress { accountId: string; accountName: string; index: number; total: number }`
  - `interface LoginBatchError { accountId: string; accountName: string; message: string }`
  - `interface LoginBatchResult { results: LoginCheckResult[]; errors: LoginBatchError[] }`
- `WorkbenchApp.accounts.checkAllLoginStatus(onProgress?: (progress: LoginCheckProgress) => void): Promise<LoginBatchResult>`
- `WorkbenchApi.accounts.checkAllLoginStatus(): Promise<LoginBatchResult>`
- `WorkbenchApi.accounts.onLoginCheckProgress(listener: (progress: LoginCheckProgress) => void): () => void`
- `ACCOUNTS_LOGIN_PROGRESS_CHANNEL = 'wb:accounts:loginCheckProgress'`（事件通道，不放进 `CHANNELS` 的 invoke 树）
- `CHANNELS.accounts.checkAllLoginStatus = 'wb:accounts:checkAllLoginStatus'`

- [ ] **Step 1: 扩展 App 测试（失败）**

`src/core/app.test.ts` 新增：
1. 两个有已登记 profile 的账号 + deferred `runLoginScript`：调用 `app.accounts.checkAllLoginStatus(onProgress)`；在第一个脚本未完成时 `collection.runItem` 抛 `正在检测登录状态，请等待完成后再操作`（整批持锁）；依次 resolve 两个脚本为 `auto_login_success`/`already_logged_in` 后，返回 `results` 两项、`errors` 空，`onProgress` 依次收到 `{ index:1,total:2, accountId, accountName }` 与 `{ index:2,total:2,... }`，DB 两个状态均为 `ready`。
2. 一个账号脚本抛错、第二个成功 → `errors` 记录第一个账号错误信息，`results` 仍包含第二个成功结果，后续账号继续检测，进度覆盖全部账号。
3. 全部账号包含 WPS 内置账号（按 `accounts.list()` 顺序）；若其 profile 未登记 → `profile_missing`，不启动脚本。

运行 `npx vitest run src/core/app.test.ts`，预期失败。

- [ ] **Step 2: 实现 `checkAllLoginStatus`**

`src/core/app.ts`：
- 获取 `login-check` 锁（整批持锁，finally 释放）；无需再套单账号公开方法，直接循环调用 `loginService.checkLoginStatus(id)`。
- 遍历 `accounts.list()`：函数参数 `onProgress?` 存在时先回调 `{ accountId, accountName, index: i+1, total }`，再执行检测；抛错时把 `{ accountId, accountName, message }` 放入 `errors` 继续；成功 push 到 `results`。
- 单账号的 `assertAccountNotRemoving` 只在循环里对应账号？检测自身锁由外层持有；可在循环前跳过/如账号被删由 service 抛错进入 errors。保持简单：调用 `loginService.checkLoginStatus`，捕获异常。
- 返回 `{ results, errors }`。

运行 App 测试，预期 PASS。

- [ ] **Step 3: 接 IPC / preload / 共享类型与事件**

- `src/shared/api.ts`：type-only import 新类型；accounts 增加 `checkAllLoginStatus()` 与 `onLoginCheckProgress(listener)`。
- `src/shared/channels.ts`：
  - 导出 `ACCOUNTS_LOGIN_PROGRESS_CHANNEL = 'wb:accounts:loginCheckProgress'`。
  - `CHANNELS.accounts` 增加 `checkAllLoginStatus: 'wb:accounts:checkAllLoginStatus'`。
  - 调整 `ChannelTree` 映射，只要求返回 `Promise<unknown>` 的方法（用条件类型排除 `onLoginCheckProgress`，如 `[Method in keyof IpcApi[Domain] as IpcApi[Domain][Method] extends (...args: any[]) => Promise<unknown> ? Method : never]`）。
- `src/preload/index.ts`：
  - `checkAllLoginStatus: () => invoke(CHANNELS.accounts.checkAllLoginStatus)`。
  - `onLoginCheckProgress: (listener) => { const wrapped = (_event: unknown, progress: LoginCheckProgress) => listener(progress); ipcRenderer.on(ACCOUNTS_LOGIN_PROGRESS_CHANNEL, wrapped); return () => ipcRenderer.removeListener(ACCOUNTS_LOGIN_PROGRESS_CHANNEL, wrapped) }`。
- `src/main/ipc.ts`：
  - 用 `ipcMain.handle` 直接注册 `CHANNELS.accounts.checkAllLoginStatus`，调用 `app.accounts.checkAllLoginStatus((progress) => event.sender?.send?.(ACCOUNTS_LOGIN_PROGRESS_CHANNEL, progress))`；不要再用丢弃 event 的 `handle` 包装。
- `src/main/ipc.test.ts`：
  - `EXPECTED_TREE.accounts` 增加 `checkAllLoginStatus`，leaf 总数更新为 52。
  - 新增测试：调用 `CHANNELS.accounts.checkAllLoginStatus` 时传入带 `sender.send: vi.fn()` 的假 event（调整 call helper 支持自定义 event）；断言 handler 返回 `{ results, errors }`，且 `sender.send` 以 `ACCOUNTS_LOGIN_PROGRESS_CHANNEL` 及 `{ index,total,accountId,accountName }` 被调用（用 ego profiles 为空使账号走 `profile_missing`，避免启动真实脚本）。
- `src/renderer/src/App.test.tsx` stub 补 `checkAllLoginStatus: vi.fn()` 与 `onLoginCheckProgress: vi.fn(() => () => {})`。
- 运行 `npx vitest run src/core/app.test.ts src/main/ipc.test.ts src/renderer/src/App.test.tsx`，预期 PASS。

- [ ] **Step 4: 类型检查并提交**

运行 `npm run typecheck`。提交：

```bash
git add src/core/accounts/loginService.ts src/core/app.ts src/core/app.test.ts src/shared/api.ts src/shared/channels.ts src/preload/index.ts src/main/ipc.ts src/main/ipc.test.ts src/renderer/src/App.test.tsx
git commit -m "feat: add batch login status check with progress events"
```

---

### Task 7: 账号页一键检测与结果汇总

**Files:**
- Modify: `src/renderer/src/pages/AccountsPage.tsx`
- Modify: `src/renderer/src/pages/AccountsPage.test.tsx`
- Modify: `src/renderer/src/styles.css`（仅新增少量进度/汇总样式，如需要）

**Interfaces:**
- Consumes: `WorkbenchApi.accounts.checkAllLoginStatus`、`onLoginCheckProgress`、`checkLoginStatus` 与 `LoginCheckResult`/`LoginBatchResult` 类型。

- [ ] **Step 1: 更新测试 stub 并写失败测试**

`AccountsPage.test.tsx`：
- `stubWorkbench().accounts` 增加 `checkAllLoginStatus: vi.fn()`（默认 `{ results: [], errors: [] }`）、`checkLoginStatus` 返回合理结果、`onLoginCheckProgress: vi.fn(() => () => {})`。
- 新增用例：
  1. 工具栏存在“一键检测状态”按钮；无账号时禁用。
  2. 点击一键检测：`checkAllLoginStatus` 被调用；进行中按钮为“检测中…”且禁用、分类/行操作禁用；测试捕获 `onLoginCheckProgress` listener 并触发 `{ index:1,total:2,accountId:'acc1',accountName:'聚水潭一号' }`，页面显示“正在检测 1/2：聚水潭一号”；resolve 返回 `results` 后重新加载列表显示更新后的状态徽标，页面 `role="status"` 汇总显示“检测完成：1 个在线，1 个自动重登成功”（数量按 results 构造）。
  3. 批量结果含 `manual_login_required` 和 `errors`：汇总出现“1 个需人工登录，1 个检测失败”及问题行（账号名 + 后台 message / error message）。
  4. 单行点击“检测状态”：调用 `checkLoginStatus('acc1')`，重新加载后状态更新，并显示该账号结果提示（如失败原因）。
  5. 一键检测 API reject：显示错误 banner，按钮恢复可用（不永久卡在检测中）。
- 运行 `npx vitest run src/renderer/src/pages/AccountsPage.test.tsx`，预期失败。

- [ ] **Step 2: 实现 UI**

`AccountsPage.tsx`：
- 状态新增 `checkProgress: LoginCheckProgress | null`、`noticeLines: string[]`。
- `useEffect` 挂载时订阅 `window.workbench.accounts.onLoginCheckProgress((progress) => { if (mountedRef.current) setCheckProgress(progress) })`，卸载时调用返回的取消订阅（若 mock 返回 undefined 要容错，`unsubscribe?.()`）。
- 工具栏增加按钮：文案 `checkProgress ? '检测中…' : '一键检测状态'`，`disabled={busy || accounts.length === 0}`，点击在 `runAction` 中执行 `handleCheckAll`。
- `handleCheckAll`：
  - 清空 `noticeLines`，设置 `checkProgress` 初始为 `{ index:0, total: accounts.length, accountId:'', accountName:'' }` 以显示“正在检测…”状态。
  - `const batch = await window.workbench.accounts.checkAllLoginStatus()`；
  - 用 `batch.results` 立即映射更新本地 `accounts` 的 `loginStatus`；`await reload(activeCategoryId)`；构建并设置 `noticeLines`；
  - `finally` 清空 `checkProgress`（仅当 mounted）。
  - 进度文案：`checkProgress.index > 0 ? 正在检测 ${index}/${total}：${accountName} : 正在检测…`，渲染为 `<span className="login-check-progress" aria-live="polite">…</span>`（不加 `role="status"`，避免和汇总容器重复）。汇总 `notice-banner` 使用 `<div className="notice-banner" role="status">`，内含首行 `<p>` 与问题行 `<ul>`。
- 汇总格式化（可放组件内纯函数）：
  - 标签映射：`already_logged_in: '在线'`、`auto_login_success: '自动重登成功'`、`manual_login_required: '需人工登录'`、`profile_missing: '环境未初始化'`、`not_configured: '未配置登录页'`。
  - 首行：`检测完成：` + 按固定顺序列出非零计数 `${n} 个${label}`，有 errors 时追加 `${errors.length} 个检测失败`，用中文逗号 `，` 连接。
  - 问题行：对 `results` 中 outcome 非 `already_logged_in`/`auto_login_success` 的项显示 `${accountName}：${message || label}`；对 errors 显示 `${accountName}：检测失败：${message}`。使用当前 `accounts` 查账号名（results 无账号名）。
  - 渲染 `.notice-banner`：首行 `<p>` + 问题行 `<ul>`（如有）。
- 单行“检测状态”处理：
  - `const result = await checkLoginStatus(account.id)`；`await reload(activeCategoryId)`；设置 `noticeLines` 为单行 `${account.name}：${label}${message ? `（${message}）` : ''}`，清空 `checkProgress`。
- 测试细节：在 `stubWorkbench` 里捕获 `onLoginCheckProgress` 回调，测试中调用；进度文本用 `.login-check-progress`，汇总容器使用 `role="status"`，测试按文本断言。
- 运行测试，预期 PASS；再跑 `npm run typecheck`。

- [ ] **Step 3: 提交**

```bash
git add src/renderer/src/pages/AccountsPage.tsx src/renderer/src/pages/AccountsPage.test.tsx src/renderer/src/styles.css
git commit -m "feat: add one-click login status check UI"
```

---

### Task 8: 采集运行器自动重登并重试一次

**Files:**
- Modify: `src/core/collection/runner.ts`
- Modify: `src/core/collection/runner.test.ts`
- Modify: `src/core/app.ts`
- Modify: `src/core/app.collection.test.ts`

**Interfaces:**
- Consumes: `LoginService.autoLoginAccount` / `markLoginStatus`（Task 4）、`LoginCheckResult` 类型。
- `createCollectionRunner` deps 新增：
  - `autoRelogin?: (accountId: string) => Promise<LoginCheckResult>`
  - `setLoginStatus?: (accountId: string, status: LoginStatus) => void`
- App 创建 runner 时注入：
  - `autoRelogin: (id) => loginService.autoLoginAccount(id)`
  - `setLoginStatus: (id, status) => loginService.markLoginStatus(id, status)`

- [ ] **Step 1: 写失败测试 `runner.test.ts`**

扩展 Harness `runner(...extra)` 透传新回调。新增用例：
1. 首次脚本返回 `login_required`，`autoRelogin` resolve `{ accountId:'acc-1', status:'ready', outcome:'auto_login_success', message:'' }`；第二次脚本返回 `ok`。断言：`runScript` 调 2 次；`autoRelogin` 以 `acc-1` 调 1 次；最终运行 `status:'success'`；日志含“检测到登录失效，正在尝试使用密码工具箱自动登录”“自动登录成功，重新执行采集”；`setLoginStatus` 收到 `('acc-1','ready')`。
2. 重试前清理 `runDir`：第一次脚本在 `ctx.outDir` 写 `stale.tmp` 后返回 `login_required`；第二次脚本断言 `existsSync(join(ctx.outDir,'stale.tmp')) === false` 后写正常报告返回 `ok`；最终成功。
3. 重试仍 `login_required`：脚本两次都 login_required，`autoRelogin` 每次只调 1 次（共 1 次），`runScript` 只调 2 次（不再第 3 次）；最终 `status:'login_required'`，message 含“自动登录后仍未登录”；`setLoginStatus` 收到 `('acc-1','expired')`。
4. 自动登录未成功：`autoRelogin` resolve `{ status:'expired', outcome:'manual_login_required', message:'需要完成验证或扫码...' }`；`runScript` 只调 1 次；最终 `login_required`，message 含原脚本 message 与“自动登录未成功：需要完成验证或扫码...”；runner 不额外调用 `setLoginStatus`（由登录服务负责）。
5. 自动登录抛出基础设施错误：`autoRelogin` reject `new Error('ego-browser timed out')`；`runScript` 只调 1 次；最终 `login_required`，message 含“自动登录失败：ego-browser timed out”；`setLoginStatus` 不被调用。
6. 未注入 `autoRelogin`：`login_required` 行为与现状一致，调 1 次，不重试。
7. WPS 采购采集：用现有 WPS fixture 让脚本首次 `login_required` 后成功，断言 `autoRelogin` 收到 `WPS_ACCOUNT_ID`（不是店铺账号 ID），`runScript` 的 `ctx.profileDirName` 仍为 `WPS`。
8. 普通采集最终成功（含一次成功或重登后成功）时 `setLoginStatus` 收到执行账号 `ready`；失败（非 `login_required`）不强制改状态。

运行 `npx vitest run src/core/collection/runner.test.ts`，预期失败。

- [ ] **Step 2: 修改 `runner.ts`**

- 把 `runScript` 调用封装为 `runOnce`（保持现有抛错转 `failed` 行为）。
- 在 `executeRun` 中，`let result = await runOnce()` 后处理 `login_required && autoRelogin`：
  - 添加日志“检测到登录失效，正在尝试使用密码工具箱自动登录”。
  - `executorId = (entry.profileAccount ?? account).id`。
  - 调 `autoRelogin(executorId)`：
    - 抛出：日志“自动登录失败：<message>”，结果 message 追加 `；自动登录失败：<message>`，不重试、不调 `setLoginStatus`。
    - 返回 `status === 'ready'`：日志“自动登录成功，重新执行采集”；`rmSync(runDir,{recursive:true,force:true})` 后 `mkdirSync(runDir,{recursive:true})`；再次 `runOnce()`；若结果仍 `login_required`，message 追加 `；自动登录后仍未登录` 且 `setLoginStatus?.(executorId,'expired')`；若最终成功按正常入库。
    - 返回非 ready：日志“自动登录未成功：<message>”，结果 message 追加 `；自动登录未成功：<message>`，不重试，不调用 `setLoginStatus`。
  - 最终 `result.message` 只追加一次到 `logLines`（把原来在 runScript 后立即 push 的逻辑移到最后）。
  - 当最终入库成功 `status === 'success'` 时 `setLoginStatus?.(executorId,'ready')`。注意 `executorId` 在 try 外声明以便使用。
- 未配置 `autoRelogin` 时逻辑不变。

运行 runner 测试，预期 PASS。

- [ ] **Step 3: App 接线与集成测试**

- `src/core/app.ts`：先创建 `loginService` 再创建 `collectionRunner`，向 runner 传 `autoRelogin` 与 `setLoginStatus`。
- `src/core/app.collection.test.ts`：新增测试——绑定聚水潭采集项，脚本第一次返回 `login_required`、第二次写 report 返回 `ok`；`runLoginScript` 返回 `{ status:'ok', downloads:[], data:{ outcome:'auto_login_success', message:'' } }`；运行后 batch run 为 success，`runLoginScript` 调 1 次且脚本含 `"mode":"auto-login"`，账号 `login_status` 为 `ready`。另测自动登录失败时 run 保持 `login_required`、message 含原因、账号状态 `expired`。
- 运行 `npx vitest run src/core/app.collection.test.ts src/core/app.test.ts`，预期 PASS。

- [ ] **Step 4: 类型检查并提交**

运行 `npm run typecheck`。提交：

```bash
git add src/core/collection/runner.ts src/core/collection/runner.test.ts src/core/app.ts src/core/app.collection.test.ts
git commit -m "feat: auto-relogin and retry collection once on login_required"
```

---

### Task 9: 文档更新与全量验证

**Files:**
- Modify: `README.md`

**Interfaces:**
- Consumes: 前序任务完成的最终行为。

- [ ] **Step 1: 更新 README 账号管理章节**

- 用内置默认登录页表格替换“默认登录页为空/需手工编辑”描述；说明启动同步、内置账号只读、自建分类保留手工输入、WPS 规则。
- 登录状态说明改为真实检测语义：`待登录 / 已就绪 / 登录失效`，不再把 profile 登记等同已登录；说明“检测状态”和“一键检测状态”（跨全部分类顺序检测、进度、汇总、单个失败不中断）。
- 明确密码管理前提：密码保存在 EGO 浏览器内置密码管理工具/密码工具箱；**一个 EGO 环境只保存该站点目标账号的密码**，不增加登录用户名字段、不做身份比对、使用第一条保存密码建议；工作台不保存密码；遇到验证码/滑块/短信/二次验证/扫码/系统验证会要求人工登录。

- [ ] **Step 2: 更新 README 采集管理章节**

- 补充：脚本返回 `login_required` 时运行器会用同一登录服务调用 EGO 密码工具箱自动登录，成功后清理临时目录并重试该采集一次；再次失败或需要验证时保持“需重新登录”并写入账号状态；自动登录基础设施错误不覆盖原状态；采集运行与登录检测/WPS 读表/打开环境/删除互斥，冲突有明确提示。
- 更新数据存放章节：强调账号密码不写入 `data.db`/`raw/`，保存在 EGO 密码管理工具中。

- [ ] **Step 3: 全量验证**

依次运行：

```bash
npm test
npm run typecheck
npm run build
```

预期：全部测试通过、类型检查无错误、electron-vite 构建成功。若失败，修复后重跑对应命令，直到全部通过。

- [ ] **Step 4: 提交**

```bash
git add README.md
git commit -m "docs: document built-in login pages and auto relogin"
```
