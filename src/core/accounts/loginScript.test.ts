// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { parseResultMarker } from '../collection/runtime'
import {
  LOGIN_MESSAGES,
  resolveLoginPlatform,
  type LoginPlatformConfig,
  type LoginScriptData,
} from './loginFlow'
import {
  DEFAULT_LOGIN_TIMING,
  buildLoginScript,
  type LoginScriptMode,
  type LoginTiming,
} from './loginScript'

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
  ...args: string[]
) => (...values: unknown[]) => Promise<void>

type StepArg = Record<string, unknown>
type StepHandler = (arg: StepArg) => unknown | Promise<unknown>

function sequence<T>(values: T[]): StepHandler {
  let index = 0
  return () => {
    const value = values[Math.min(index, values.length - 1)]
    index += 1
    return value
  }
}

function makeFakePage(
  handlers: Record<string, StepHandler>,
  overrides: { goto?: (url: string) => Promise<void> } = {},
) {
  const calls = {
    visited: [] as string[],
    gotoOptions: [] as unknown[],
    cdp: [] as unknown[][],
    mouseClicks: [] as { x: number; y: number }[],
    keys: [] as string[],
    evaluate: [] as { step: string; arg: StepArg }[],
    fnSources: [] as string[],
  }
  const page = {
    goto: async (url: string, options?: unknown) => {
      calls.visited.push(url)
      calls.gotoOptions.push(options)
      if (overrides.goto) await overrides.goto(url)
    },
    url: async () => 'https://gyl.scm121.com/channel/my/exportOrder',
    title: async () => '订单导出',
    evaluate: async (fn: unknown, arg: StepArg) => {
      const step = String(arg.step)
      calls.evaluate.push({ step, arg })
      calls.fnSources.push(typeof fn === 'function' ? fn.toString() : String(fn))
      const handler = handlers[step]
      if (!handler) throw new Error('unexpected step: ' + step)
      return handler(arg)
    },
    cdp: async (...args: unknown[]) => {
      calls.cdp.push(args)
    },
    mouse: {
      click: async (x: number, y: number) => {
        calls.mouseClicks.push({ x, y })
      },
    },
    keyboard: {
      press: async (key: string) => {
        calls.keys.push(key)
      },
    },
  }
  return { page, calls }
}

function fakeTask(page: unknown) {
  const calls = {
    created: [] as { name: string; opts: unknown }[],
    finished: [] as unknown[],
  }
  const task = {
    page(label: string) {
      expect(label).toBe('p1')
      return page
    },
    async finish(opts?: unknown) {
      calls.finished.push(opts)
    },
  }
  const createTaskSpace = async (name: string, opts: unknown) => {
    calls.created.push({ name, opts })
    return task
  }
  return { calls, createTaskSpace }
}

async function executeScript(
  script: string,
  createTaskSpace: (name: string, opts: unknown) => unknown,
) {
  const lines: string[] = []
  const fn = new AsyncFunction('createTaskSpace', 'console', 'importModule', script)
  await fn(
    createTaskSpace,
    { log: (line: string) => lines.push(line) },
    (name: string) => import(name),
  )
  return { result: parseResultMarker(lines.join('\n')), lines }
}

const FAST_TIMING: Partial<LoginTiming> = {
  navigationTimeoutMs: 50,
  probeSettleMs: 1,
  formWaitMs: 20,
  pollIntervalMs: 1,
  autofillSettleMs: 1,
  submitWaitMs: 20,
  verifySettleMs: 1,
}

function platformFor(categoryName: string): LoginPlatformConfig {
  const platform = resolveLoginPlatform({ categoryName, defaultLoginUrl: '' })
  if (!platform) throw new Error('unexpected missing platform: ' + categoryName)
  return platform
}

function build(
  platform: LoginPlatformConfig,
  mode: LoginScriptMode = 'check',
  timing: Partial<LoginTiming> = FAST_TIMING,
): string {
  return buildLoginScript({
    taskSpaceName: 'wb-login-test',
    profileDirName: 'acct-p1',
    platform,
    mode,
    timing,
  })
}

function successHandlers(overrides: Record<string, StepHandler> = {}): Record<string, StepHandler> {
  return {
    inspectProbe: sequence([{ loginRequired: true }, { loginRequired: false }]),
    findLoginControls: () => ({
      passwordVisible: true,
      username: { x: 100, y: 200 },
      password: { x: 100, y: 260 },
    }),
    checkFieldsFilled: () => ({ filled: true }),
    acceptAgreement: () => ({ checkbox: null }),
    findSubmitButton: () => ({ x: 150, y: 320 }),
    inspectAfterSubmit: sequence([
      { loginRequired: true, verificationRequired: false },
      { loginRequired: false, verificationRequired: false },
    ]),
    ...overrides,
  }
}

function outcomeOf(result: ReturnType<typeof parseResultMarker>): LoginScriptData | undefined {
  return result?.data as LoginScriptData | undefined
}

function extractStepFn(script: string): (arg: StepArg) => Promise<unknown> {
  const start = script.indexOf('const stepFn = ')
  const end = script.indexOf('\nconst runFlow = ')
  const code = script.slice(start, end).replace(/;\s*$/, '')
  return new Function(code + '; return stepFn;')() as (arg: StepArg) => Promise<unknown>
}

function mockRect(el: Element, left: number, top: number, width: number, height: number) {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
      x: left,
      y: top,
      toJSON: () => ({}),
    }),
  })
}

describe('loginScript configuration', () => {
  it('merges partial timing with the exact default timing values', () => {
    expect(DEFAULT_LOGIN_TIMING).toEqual({
      navigationTimeoutMs: 30000,
      probeSettleMs: 1500,
      formWaitMs: 15000,
      pollIntervalMs: 500,
      autofillSettleMs: 600,
      submitWaitMs: 30000,
      verifySettleMs: 1500,
    })
    const script = build(platformFor('聚水潭'), 'check', { formWaitMs: 1234 })
    expect(script).toContain('"formWaitMs":1234')
    expect(script).toContain('"navigationTimeoutMs":30000')
    expect(script).toContain('"submitWaitMs":30000')
    expect(script).toContain('"mode":"check"')
    expect(script).toContain('const CFG = ')
    expect(script).toContain('task.finish({ keep: [] })')
    expect(script).toContain('__WB_RESULT__')
    expect(() => new AsyncFunction(script)).not.toThrow()
  })

  it('embeds the full Alibaba login URL and only reads boolean fill state', () => {
    const platform = platformFor('阿里巴巴')
    expect(platform.loginUrl).toContain('%252526defaultTarget')
    expect(platform.loginUrl).toContain('from=1688web')
    const script = build(platform, 'check')
    expect(script).toContain(platform.loginUrl)
    expect(script).toContain('%252526defaultTarget')
    expect(script).toContain('from=1688web')
    expect(script).toContain('createTaskSpace(CFG.taskSpaceName, { profileId: CFG.profileDirName })')
    // 填充检测只读取 .value 的长度布尔值，不读取/返回字段值
    expect(script).toContain("String(pw.value || '').length > 0")
    expect(script).toContain("String(user.value || '').length > 0")
    expect(script).not.toContain('passwordValue')
    expect(script).not.toContain('usernameValue')
    expect(() => new AsyncFunction(script)).not.toThrow()
  })
})

describe('loginScript flow', () => {
  it('returns already_logged_in in check mode without opening the login page', async () => {
    const platform = platformFor('聚水潭')
    const { page, calls } = makeFakePage({
      inspectProbe: () => ({ loginRequired: false }),
    })
    const { calls: taskCalls, createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(build(platform, 'check'), createTaskSpace)

    expect(result?.status).toBe('ok')
    expect(result?.downloads).toEqual([])
    expect(outcomeOf(result)).toEqual({ outcome: 'already_logged_in', message: '' })
    expect(calls.visited).toEqual([platform.probeUrl])
    expect(calls.evaluate.map((c) => c.step)).toEqual(['inspectProbe'])
    expect(calls.evaluate[0].arg.loginHostPattern).toBe(platform.loginHostPattern)
    expect(calls.cdp).toEqual([])
    expect(calls.mouseClicks).toEqual([])
    expect(calls.keys).toEqual([])
    expect(taskCalls.created).toEqual([
      { name: 'wb-login-test', opts: { profileId: 'acct-p1' } },
    ])
    expect(taskCalls.finished).toEqual([{ keep: [] }])
  })

  it('opens the login page, autofills via password manager and verifies login', async () => {
    const platform = platformFor('聚水潭')
    const SECRET = 'super-secret-field-value-12345'
    const { page, calls } = makeFakePage(
      successHandlers({
        inspectProbe: sequence([
          { loginRequired: true, value: SECRET },
          { loginRequired: false, value: SECRET },
        ]),
        findLoginControls: () => ({
          passwordVisible: true,
          username: { x: 100, y: 200 },
          password: { x: 100, y: 260 },
          value: SECRET,
        }),
        checkFieldsFilled: () => ({ filled: true, value: SECRET }),
        inspectAfterSubmit: sequence([
          { loginRequired: true, verificationRequired: false, value: SECRET },
          { loginRequired: false, verificationRequired: false, value: SECRET },
        ]),
      }),
    )
    const { calls: taskCalls, createTaskSpace } = fakeTask(page)

    const { result, lines } = await executeScript(
      build(platform, 'check'),
      createTaskSpace,
    )

    expect(result?.status).toBe('ok')
    expect(result?.downloads).toEqual([])
    expect(outcomeOf(result)).toEqual({ outcome: 'auto_login_success', message: '' })
    expect(Object.keys(outcomeOf(result) ?? {}).sort()).toEqual(['message', 'outcome'])
    expect(calls.visited).toEqual([platform.probeUrl, platform.loginUrl, platform.probeUrl, platform.probeUrl])
    expect(calls.gotoOptions[0]).toMatchObject({
      waitUntil: 'domcontentloaded',
      timeout: FAST_TIMING.navigationTimeoutMs,
    })
    expect(calls.cdp).toEqual([['Page.bringToFront']])
    expect(calls.mouseClicks).toEqual([
      { x: 100, y: 200 },
      { x: 150, y: 320 },
    ])
    expect(calls.keys).toEqual([])
    expect(calls.evaluate.map((c) => c.step)).toEqual([
      'inspectProbe',
      'findLoginControls',
      'checkFieldsFilled',
      'acceptAgreement',
      'findSubmitButton',
      'inspectAfterSubmit',
      'inspectAfterSubmit',
      'inspectAfterSubmit',
      'inspectProbe',
      'inspectProbe',
    ])
    expect(calls.evaluate[0].arg.loginHostPattern).toBe(platform.loginHostPattern)
    for (const source of calls.fnSources) {
      expect(source).toContain('isLoginPageState')
      expect(source).toContain('isVerificationState')
      expect(source).not.toMatch(/\bCFG\b/)
    }
    for (const line of lines) expect(line).not.toContain(SECRET)
    expect(taskCalls.created).toEqual([
      { name: 'wb-login-test', opts: { profileId: 'acct-p1' } },
    ])
    expect(taskCalls.finished).toEqual([{ keep: [] }])
  })

  it('submits with Enter when findSubmitButton returns null', async () => {
    const platform = platformFor('聚水潭')
    const { page, calls } = makeFakePage(
      successHandlers({
        findSubmitButton: () => null,
        inspectAfterSubmit: () => ({ loginRequired: false, verificationRequired: false }),
      }),
    )
    const { createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(build(platform, 'check'), createTaskSpace)

    expect(result?.status).toBe('ok')
    expect(outcomeOf(result)?.outcome).toBe('auto_login_success')
    expect(calls.keys).toEqual(['Enter'])
    expect(calls.mouseClicks).toEqual([{ x: 100, y: 200 }])
  })

  it('skips the initial probe in auto-login mode and verifies through probeUrl after success', async () => {
    const platform = platformFor('聚水潭')
    const { page, calls } = makeFakePage(
      successHandlers({
        inspectProbe: sequence([{ loginRequired: false }]),
        inspectAfterSubmit: () => ({ loginRequired: false, verificationRequired: false }),
      }),
    )
    const { createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(
      build(platform, 'auto-login'),
      createTaskSpace,
    )

    expect(result?.status).toBe('ok')
    expect(outcomeOf(result)).toEqual({ outcome: 'auto_login_success', message: '' })
    expect(calls.visited).toEqual([platform.loginUrl, platform.probeUrl, platform.probeUrl])
    const steps = calls.evaluate.map((c) => c.step)
    expect(steps[0]).toBe('findLoginControls')
    expect(steps.filter((step) => step === 'inspectProbe')).toEqual(['inspectProbe', 'inspectProbe'])
  })

  it('re-confirms after settling and does not trust a transient non-login page', async () => {
    const platform = platformFor('聚水潭')
    const { page, calls } = makeFakePage(
      successHandlers({
        inspectProbe: sequence([{ loginRequired: true }]),
        inspectAfterSubmit: sequence([
          { loginRequired: false, verificationRequired: false },
          { loginRequired: true, verificationRequired: false },
          { loginRequired: true, verificationRequired: false },
        ]),
      }),
    )
    const { createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(
      build(platform, 'check', { ...FAST_TIMING, submitWaitMs: 60 }),
      createTaskSpace,
    )

    expect(outcomeOf(result)).toEqual({
      outcome: 'manual_login_required',
      message: LOGIN_MESSAGES.autoLoginFailed,
    })
    expect(calls.visited).toEqual([platform.probeUrl, platform.loginUrl])
    expect(
      calls.evaluate.filter((c) => c.step === 'inspectAfterSubmit').length,
    ).toBeGreaterThan(2)
  })

  it('requires the login session to stay valid across a second probe load', async () => {
    const platform = platformFor('聚水潭')
    const { page, calls } = makeFakePage(
      successHandlers({
        inspectProbe: sequence([
          { loginRequired: true },
          { loginRequired: false },
          { loginRequired: true },
        ]),
      }),
    )
    const { createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(build(platform, 'check'), createTaskSpace)

    expect(outcomeOf(result)).toEqual({
      outcome: 'manual_login_required',
      message: LOGIN_MESSAGES.autoLoginNotVerified,
    })
    expect(calls.visited).toEqual([
      platform.probeUrl,
      platform.loginUrl,
      platform.probeUrl,
      platform.probeUrl,
    ])
    expect(calls.evaluate.filter((c) => c.step === 'inspectProbe')).toHaveLength(3)
  })

  it('reports manual_login_required with noSavedPassword when nothing was autofilled', async () => {
    const platform = platformFor('聚水潭')
    const { page, calls } = makeFakePage({
      inspectProbe: sequence([{ loginRequired: true }]),
      findLoginControls: () => ({
        passwordVisible: true,
        username: { x: 10, y: 20 },
        password: { x: 10, y: 40 },
      }),
      checkFieldsFilled: () => ({ filled: false }),
    })
    const { createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(build(platform, 'check'), createTaskSpace)

    expect(result?.status).toBe('ok')
    expect(outcomeOf(result)).toEqual({
      outcome: 'manual_login_required',
      message: LOGIN_MESSAGES.noSavedPassword,
    })
    expect(calls.visited).toEqual([platform.probeUrl, platform.loginUrl])
    expect(calls.mouseClicks).toEqual([
      { x: 10, y: 20 },
      { x: 10, y: 40 },
    ])
    expect(calls.keys).toEqual(['ArrowDown', 'Enter', 'ArrowDown', 'Enter'])
    const steps = calls.evaluate.map((c) => c.step)
    expect(steps.filter((step) => step === 'checkFieldsFilled')).toHaveLength(4)
    expect(steps).not.toContain('findSubmitButton')
    expect(steps).not.toContain('inspectAfterSubmit')
  })

  it('reports verificationRequired immediately after submit and does not re-probe', async () => {
    const platform = platformFor('聚水潭')
    const { page, calls } = makeFakePage(
      successHandlers({
        inspectAfterSubmit: () => ({ loginRequired: true, verificationRequired: true }),
      }),
    )
    const { createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(build(platform, 'check'), createTaskSpace)

    expect(result?.status).toBe('ok')
    expect(outcomeOf(result)).toEqual({
      outcome: 'manual_login_required',
      message: LOGIN_MESSAGES.verificationRequired,
    })
    expect(calls.visited).toEqual([platform.probeUrl, platform.loginUrl])
    const steps = calls.evaluate.map((c) => c.step)
    expect(steps.filter((step) => step === 'inspectProbe')).toHaveLength(1)
    expect(steps.filter((step) => step === 'inspectAfterSubmit')).toHaveLength(1)
  })

  it('reports autoLoginFailed when the page stays on the login page until timeout', async () => {
    const platform = platformFor('聚水潭')
    const { page, calls } = makeFakePage(
      successHandlers({
        inspectAfterSubmit: () => ({ loginRequired: true, verificationRequired: false }),
      }),
    )
    const { createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(
      build(platform, 'check', { ...FAST_TIMING, submitWaitMs: 60 }),
      createTaskSpace,
    )

    expect(result?.status).toBe('ok')
    expect(outcomeOf(result)).toEqual({
      outcome: 'manual_login_required',
      message: LOGIN_MESSAGES.autoLoginFailed,
    })
    expect(calls.visited).toEqual([platform.probeUrl, platform.loginUrl])
    expect(
      calls.evaluate.filter((c) => c.step === 'inspectAfterSubmit').length,
    ).toBeGreaterThan(1)
  })

  it('reports autoLoginNotVerified when the verification probe still requires login', async () => {
    const platform = platformFor('聚水潭')
    const { page, calls } = makeFakePage(
      successHandlers({
        inspectProbe: sequence([{ loginRequired: true }, { loginRequired: true }]),
        inspectAfterSubmit: () => ({ loginRequired: false, verificationRequired: false }),
      }),
    )
    const { createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(build(platform, 'check'), createTaskSpace)

    expect(result?.status).toBe('ok')
    expect(outcomeOf(result)).toEqual({
      outcome: 'manual_login_required',
      message: LOGIN_MESSAGES.autoLoginNotVerified,
    })
    expect(calls.visited).toEqual([platform.probeUrl, platform.loginUrl, platform.probeUrl])
  })

  it('reports formNotFound when no login form appears before formWaitMs', async () => {
    const platform = platformFor('聚水潭')
    const { page, calls } = makeFakePage({
      inspectProbe: sequence([{ loginRequired: true }]),
      findLoginControls: () => ({ passwordVisible: false, switched: false }),
    })
    const { createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(
      build(platform, 'check', { ...FAST_TIMING, formWaitMs: 60 }),
      createTaskSpace,
    )

    expect(result?.status).toBe('ok')
    expect(outcomeOf(result)).toEqual({
      outcome: 'manual_login_required',
      message: LOGIN_MESSAGES.formNotFound,
    })
    expect(calls.visited).toEqual([platform.probeUrl, platform.loginUrl])
    expect(calls.cdp).toEqual([['Page.bringToFront']])
    expect(calls.evaluate.filter((c) => c.step === 'findLoginControls').length).toBeGreaterThan(1)
    expect(calls.mouseClicks).toEqual([])
    expect(calls.keys).toEqual([])
  })

  it('continues after the login page switches from QR tab to password form', async () => {
    const platform = platformFor('聚水潭')
    const { page, calls } = makeFakePage(
      successHandlers({
        findLoginControls: sequence([
          { passwordVisible: false, switched: true },
          {
            passwordVisible: true,
            username: { x: 100, y: 200 },
            password: { x: 100, y: 260 },
          },
        ]),
      }),
    )
    const { createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(build(platform, 'check'), createTaskSpace)

    expect(result?.status).toBe('ok')
    expect(outcomeOf(result)?.outcome).toBe('auto_login_success')
    expect(calls.evaluate.filter((c) => c.step === 'findLoginControls')).toHaveLength(2)
    expect(calls.mouseClicks).toEqual([
      { x: 100, y: 200 },
      { x: 150, y: 320 },
    ])
  })

  it('fails when the initial check probe returns no boolean loginRequired', async () => {
    const platform = platformFor('聚水潭')
    for (const bad of [undefined, {}, { loginRequired: 'yes' }]) {
      const { page, calls } = makeFakePage({ inspectProbe: () => bad })
      const { calls: taskCalls, createTaskSpace } = fakeTask(page)

      const { result } = await executeScript(build(platform, 'check'), createTaskSpace)

      expect(result?.status).toBe('failed')
      expect(result?.message).toContain('登录检测探测结果无效')
      expect(result?.downloads).toEqual([])
      expect(outcomeOf(result)).toBeUndefined()
      expect(calls.evaluate.map((c) => c.step)).toEqual(['inspectProbe'])
      expect(taskCalls.finished).toEqual([{ keep: [] }])
    }
  })

  it('fails instead of reporting auto_login_success when the post-login verification probe is invalid', async () => {
    const platform = platformFor('聚水潭')
    for (const bad of [undefined, {}]) {
      const { page, calls } = makeFakePage(
        successHandlers({
          inspectProbe: sequence([{ loginRequired: true }, bad]),
          inspectAfterSubmit: () => ({ loginRequired: false, verificationRequired: false }),
        }),
      )
      const { createTaskSpace } = fakeTask(page)

      const { result } = await executeScript(build(platform, 'check'), createTaskSpace)

      expect(result?.status).toBe('failed')
      expect(result?.message).toContain('登录检测探测结果无效')
      expect(outcomeOf(result)).toBeUndefined()
      expect(calls.visited).toEqual([platform.probeUrl, platform.loginUrl, platform.probeUrl])
    }
  })

  it('emits failed with the login detection prefix and still finishes the task on errors', async () => {
    const platform = platformFor('聚水潭')
    const { page, calls } = makeFakePage(
      {},
      {
        goto: async () => {
          throw new Error('nav failed')
        },
      },
    )
    const { calls: taskCalls, createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(build(platform, 'check'), createTaskSpace)

    expect(result).toEqual({
      status: 'failed',
      message: '登录检测失败：nav failed',
      downloads: [],
    })
    expect(calls.evaluate).toEqual([])
    expect(taskCalls.created).toEqual([
      { name: 'wb-login-test', opts: { profileId: 'acct-p1' } },
    ])
    expect(taskCalls.finished).toEqual([{ keep: [] }])
  })
})

describe('generated stepFn submit button lookup in DOM', () => {
  const platform = platformFor('聚水潭')
  const stepFn = extractStepFn(build(platform, 'check'))
  const baseSelectors = {
    usernameSelectors: platform.usernameSelectors,
    passwordSelectors: platform.passwordSelectors,
    submitSelectors: platform.submitSelectors,
    loginHostPattern: platform.loginHostPattern,
  }

  afterEach(() => {
    document.body.innerHTML = ''
  })

  function findSubmit() {
    return stepFn({ step: 'findSubmitButton', ...baseSelectors })
  }

  it('prefers a type=button with nested span over an earlier non-interactive 登录 heading', async () => {
    document.body.innerHTML = `
      <div id="heading">登录</div>
      <div class="login-panel">
        <input id="account" type="text" />
        <input id="password" type="password" />
        <button id="submit" type="button"><span>登 录</span></button>
      </div>
    `
    const heading = document.getElementById('heading')!
    const account = document.getElementById('account')!
    const password = document.getElementById('password')!
    const button = document.getElementById('submit')!
    mockRect(heading, 0, 0, 200, 40)
    mockRect(account, 10, 60, 200, 30)
    mockRect(password, 10, 100, 200, 30)
    mockRect(button, 10, 140, 120, 36)
    // 密码框不在 <form> 中：pw.form 为 null，且 button 没有 type=submit
    expect((password as HTMLInputElement).form).toBeNull()

    expect(await findSubmit()).toEqual({ x: 70, y: 158 })
  })

  it('skips headings and 密码登录 tabs and uses a clickable container only as fallback', async () => {
    document.body.innerHTML = `
      <form>
        <input id="password" type="password" />
        <div id="heading">登录</div>
        <div id="tab" style="cursor:pointer">密码登录</div>
        <div id="fake" style="cursor:pointer">登录</div>
      </form>
    `
    const password = document.getElementById('password')!
    const heading = document.getElementById('heading')!
    const tab = document.getElementById('tab')!
    const fake = document.getElementById('fake')!
    mockRect(password, 10, 40, 200, 30)
    mockRect(heading, 10, 80, 200, 30)
    mockRect(tab, 10, 120, 100, 30)
    mockRect(fake, 10, 160, 100, 36)

    expect(await findSubmit()).toEqual({ x: 60, y: 178 })
  })

  it('reads value only from submit/button inputs and keeps submit label lookup', async () => {
    document.body.innerHTML = `
      <form>
        <input id="account" type="text" value="登录" />
        <input id="password" type="password" value="登录" />
        <input id="submit" type="submit" value="登 录" />
      </form>
    `
    const account = document.getElementById('account')!
    const password = document.getElementById('password')!
    const submit = document.getElementById('submit')!
    mockRect(account, 10, 60, 200, 30)
    mockRect(password, 10, 100, 200, 30)
    mockRect(submit, 10, 140, 120, 36)

    expect(await findSubmit()).toEqual({ x: 70, y: 158 })
  })

  it('matches compound interactive labels like 登录 / Login ahead of clickable containers', async () => {
    document.body.innerHTML = `
      <div id="clickable" style="cursor:pointer">登录 / Login</div>
      <form>
        <a id="trigger" role="button">登录 / Login</a>
        <input id="password" type="password" />
      </form>
    `
    const clickable = document.getElementById('clickable')!
    const trigger = document.getElementById('trigger')!
    const password = document.getElementById('password')!
    mockRect(clickable, 0, 0, 200, 40)
    mockRect(trigger, 10, 50, 160, 36)
    mockRect(password, 10, 100, 200, 30)

    expect(await findSubmit()).toEqual({ x: 90, y: 68 })
  })
})

describe('generated stepFn form recognition and consent handling', () => {
  const platform = platformFor('聚水潭')
  const stepFn = extractStepFn(build(platform, 'check'))
  const base = {
    usernameSelectors: platform.usernameSelectors,
    passwordSelectors: platform.passwordSelectors,
    submitSelectors: platform.submitSelectors,
    loginHostPattern: platform.loginHostPattern,
  }

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('ignores off-screen decoy password inputs when probing and finding controls', async () => {
    document.body.innerHTML = `<input id="decoy" type="password" />`
    mockRect(document.getElementById('decoy')!, -99832, 0, 167, 28)
    expect(await stepFn({ step: 'inspectProbe', ...base })).toEqual({ loginRequired: false })

    document.body.innerHTML = `
      <input id="decoy2" type="password" />
      <input id="account" type="text" />
      <input id="password" type="password" />
    `
    mockRect(document.getElementById('decoy2')!, -99832, 0, 167, 28)
    mockRect(document.getElementById('account')!, 10, 20, 200, 30)
    mockRect(document.getElementById('password')!, 10, 60, 200, 30)

    const controls = (await stepFn({ step: 'findLoginControls', ...base })) as Record<string, unknown>
    expect(controls.passwordVisible).toBe(true)
    expect(controls.password).toEqual({ x: 110, y: 75 })
  })

  it('detects a visible login iframe and returns its url for top-level navigation', async () => {
    document.body.innerHTML = `<iframe id="loginFrame" src="https://havanalogin.taobao.com/mini_login.htm?x=1"></iframe>`
    mockRect(document.getElementById('loginFrame')!, 100, 100, 400, 500)

    expect(await stepFn({ step: 'inspectProbe', ...base })).toEqual({ loginRequired: true })
    expect(await stepFn({ step: 'findLoginControls', ...base })).toEqual({
      passwordVisible: false,
      switched: false,
      iframeUrl: 'https://havanalogin.taobao.com/mini_login.htm?x=1',
    })
  })

  it('ignores an off-screen login iframe', async () => {
    document.body.innerHTML = `<iframe id="loginFrame" src="https://havanalogin.taobao.com/mini_login.htm"></iframe>`
    mockRect(document.getElementById('loginFrame')!, -5000, 0, 400, 500)
    expect(await stepFn({ step: 'inspectProbe', ...base })).toEqual({ loginRequired: false })
  })

  it('finds only unchecked agreement checkboxes before submit', async () => {
    document.body.innerHTML = `
      <form>
        <input id="account" type="text" />
        <input id="password" type="password" />
        <label><input id="remember" type="checkbox" />记住我</label>
        <label><input id="agree" type="checkbox" />阅读并同意《用户协议》、《隐私政策》</label>
        <button id="submit" type="submit">立即登录</button>
      </form>
    `
    mockRect(document.getElementById('account')!, 10, 20, 200, 30)
    mockRect(document.getElementById('password')!, 10, 60, 200, 30)
    mockRect(document.getElementById('remember')!, 10, 100, 16, 16)
    mockRect(document.getElementById('agree')!, 10, 130, 16, 16)
    mockRect(document.getElementById('submit')!, 10, 170, 120, 36)

    expect(await stepFn({ step: 'acceptAgreement', ...base })).toEqual({
      checkbox: { x: 18, y: 138 },
    })

    ;(document.getElementById('agree') as HTMLInputElement).checked = true
    expect(await stepFn({ step: 'acceptAgreement', ...base })).toEqual({ checkbox: null })
  })

  it('clicks the visible wrapper when the native agreement checkbox is transparent', async () => {
    document.body.innerHTML = `
      <form>
        <input id="password" type="password" />
        <label class="ant-checkbox-wrapper">
          <span id="boxWrap" class="ant-checkbox"><input id="agree" type="checkbox" style="opacity:0" /></span>
          <span>阅读并同意《用户协议》</span>
        </label>
      </form>
    `
    mockRect(document.getElementById('password')!, 10, 60, 200, 30)
    mockRect(document.getElementById('agree')!, 10, 100, 16, 16)
    mockRect(document.getElementById('boxWrap')!, 10, 100, 16, 16)

    expect(await stepFn({ step: 'acceptAgreement', ...base })).toEqual({
      checkbox: { x: 18, y: 108 },
    })
  })

  it('finds the agree button inside an agreement dialog after submit', async () => {
    document.body.innerHTML = `
      <div role="dialog" class="ant-modal">
        <div>用户协议及隐私政策</div>
        <div>为了更好的保障您的合法权益，请您阅读并同意以下协议</div>
        <button id="disagree">不同意</button>
        <button id="agree">同 意</button>
      </div>
    `
    mockRect(document.querySelector('[role="dialog"]')!, 0, 0, 400, 300)
    mockRect(document.getElementById('disagree')!, 50, 200, 80, 30)
    mockRect(document.getElementById('agree')!, 150, 200, 80, 30)

    const res = (await stepFn({ step: 'inspectAfterSubmit', ...base })) as Record<string, unknown>
    expect(res.agreePoint).toEqual({ x: 190, y: 215 })
  })
})

describe('loginScript flow with iframe and consent handling', () => {
  it('opens the login iframe as a top-level page and completes auto-login', async () => {
    const platform = platformFor('店铺账号')
    const iframeUrl = 'https://havanalogin.taobao.com/mini_login.htm?x=1'
    const { page, calls } = makeFakePage({
      inspectProbe: sequence([{ loginRequired: true }, { loginRequired: false }]),
      findLoginControls: sequence([
        { passwordVisible: false, switched: false, iframeUrl },
        { passwordVisible: true, username: { x: 1, y: 2 }, password: { x: 1, y: 3 } },
      ]),
      checkFieldsFilled: () => ({ filled: true }),
      acceptAgreement: () => ({ checkbox: null }),
      findSubmitButton: () => ({ x: 5, y: 6 }),
      inspectAfterSubmit: () => ({ loginRequired: false, verificationRequired: false }),
    })
    const { createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(build(platform, 'check'), createTaskSpace)

    expect(outcomeOf(result)).toEqual({ outcome: 'auto_login_success', message: '' })
    expect(calls.visited).toEqual([platform.probeUrl, platform.loginUrl, iframeUrl, platform.probeUrl, platform.probeUrl])
    expect(calls.mouseClicks).toEqual([
      { x: 1, y: 2 },
      { x: 5, y: 6 },
    ])
  })

  it('clicks the agreement checkbox before submitting', async () => {
    const platform = platformFor('聚水潭')
    const { page, calls } = makeFakePage(
      successHandlers({
        acceptAgreement: () => ({ checkbox: { x: 30, y: 40 } }),
        findSubmitButton: () => ({ x: 150, y: 320 }),
        inspectAfterSubmit: () => ({ loginRequired: false, verificationRequired: false }),
      }),
    )
    const { createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(build(platform, 'check'), createTaskSpace)

    expect(outcomeOf(result)?.outcome).toBe('auto_login_success')
    expect(calls.mouseClicks).toEqual([
      { x: 100, y: 200 },
      { x: 30, y: 40 },
      { x: 150, y: 320 },
    ])
  })

  it('clicks the agree button in a post-submit consent dialog and keeps waiting', async () => {
    const platform = platformFor('聚水潭')
    const { page, calls } = makeFakePage(
      successHandlers({
        inspectAfterSubmit: sequence([
          { loginRequired: true, verificationRequired: false, agreePoint: { x: 190, y: 215 } },
          { loginRequired: false, verificationRequired: false },
        ]),
      }),
    )
    const { createTaskSpace } = fakeTask(page)

    const { result } = await executeScript(build(platform, 'check'), createTaskSpace)

    expect(outcomeOf(result)?.outcome).toBe('auto_login_success')
    expect(calls.mouseClicks).toEqual([
      { x: 100, y: 200 },
      { x: 150, y: 320 },
      { x: 190, y: 215 },
    ])
  })
})
