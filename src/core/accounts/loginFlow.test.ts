import { describe, expect, it } from 'vitest'
import { BUILTIN_LOGIN_URLS } from './loginDefaults'
import {
  LOGIN_MESSAGES,
  isLoginPageState,
  isVerificationState,
  resolveLoginPlatform,
  type LoginPlatformConfig,
  type LoginScriptData,
  type LoginScriptOutcome,
} from './loginFlow'

const JST_LOGIN_URL = 'https://account.scm121.com/user/login'
const STORE_LOGIN_URL = 'https://loginmyseller.taobao.com/'
const WPS_LOGIN_URL = 'https://www.kdocs.cn/'

const JST_PROBE_URL = 'https://gyl.scm121.com/channel/my/exportOrder'
const STORE_PROBE_URL =
  'https://myseller.taobao.com/home.htm/whale-accountant/pay/capital/home?active=fund_month'
const ALIBABA_PROBE_URL =
  'https://air.1688.com/app/ctf-page/trade-order-list/buyer-order-list.html'
const WPS_PROBE_URL = 'https://www.kdocs.cn/'

const COMMON_USERNAME_SELECTORS = [
  'input[type="text"]',
  'input[type="email"]',
  'input[type="tel"]',
  'input[name*="user" i]',
  'input[name*="account" i]',
  'input[name*="login" i]',
]
const TAOBAO_USERNAME_SELECTORS = [
  '#fm-login-id',
  'input[name="fm-login-id"]',
  'input[name="loginId"]',
  '#loginId',
]
const PASSWORD_SELECTORS = [
  'input[name="fm-login-password"]',
  'input[name="loginPassword"]',
  'input[type="password"]',
]
const SUBMIT_SELECTORS = ['button[type="submit"]', 'input[type="submit"]']

const resolveRequired = (categoryName: string, defaultLoginUrl = ''): LoginPlatformConfig => {
  const config = resolveLoginPlatform({ categoryName, defaultLoginUrl })
  if (!config) throw new Error(`expected platform config for ${categoryName}`)
  return config
}

describe('resolveLoginPlatform', () => {
  it('resolves the four built-in categories to their built-in login page and probe page', () => {
    expect(resolveRequired('聚水潭', 'https://wrong.example')).toMatchObject({
      loginUrl: JST_LOGIN_URL,
      probeUrl: JST_PROBE_URL,
      loginHostPattern: 'account\\.scm121\\.com|passport\\.scm121\\.com|\\/login',
    })
    expect(resolveRequired('店铺账号', 'https://wrong.example')).toMatchObject({
      loginUrl: STORE_LOGIN_URL,
      probeUrl: STORE_PROBE_URL,
      loginHostPattern:
        'login\\.taobao\\.com|loginmyseller\\.taobao\\.com|havanalogin\\.taobao\\.com|login\\.alimama\\.com|passport\\.|member\\/login|\\/login',
    })
    expect(resolveRequired('阿里巴巴', 'https://wrong.example')).toMatchObject({
      loginUrl: BUILTIN_LOGIN_URLS['阿里巴巴'],
      probeUrl: ALIBABA_PROBE_URL,
      loginHostPattern: 'login\\.taobao\\.com|login\\.1688\\.com|passport\\.|sso|\\/login',
    })
    expect(resolveRequired('WPS', 'https://wrong.example')).toMatchObject({
      loginUrl: WPS_LOGIN_URL,
      probeUrl: WPS_PROBE_URL,
      loginHostPattern: 'account\\.wps\\.cn|passport\\.|login\\.kdocs|\\/login',
    })
  })

  it('keeps the built-in login URLs byte-for-byte identical to BUILTIN_LOGIN_URLS', () => {
    expect(resolveRequired('聚水潭').loginUrl).toBe(BUILTIN_LOGIN_URLS['聚水潭'])
    expect(resolveRequired('店铺账号').loginUrl).toBe(BUILTIN_LOGIN_URLS['店铺账号'])
    expect(resolveRequired('阿里巴巴').loginUrl).toBe(BUILTIN_LOGIN_URLS['阿里巴巴'])
    expect(resolveRequired('WPS').loginUrl).toBe(BUILTIN_LOGIN_URLS['WPS'])
    expect(resolveRequired('阿里巴巴').loginUrl).toContain('%252526defaultTarget')
    expect(resolveRequired('阿里巴巴').loginUrl).toContain('from=1688web')
  })

  it('ignores stale stored URLs for built-in categories', () => {
    const config = resolveLoginPlatform({
      categoryName: '聚水潭',
      defaultLoginUrl: 'https://wrong.example',
    })
    expect(config?.loginUrl).toBe(JST_LOGIN_URL)
    expect(config?.probeUrl).toBe(JST_PROBE_URL)
  })

  it('uses the stored URL for custom categories with the generic host pattern', () => {
    const config = resolveLoginPlatform({
      categoryName: '自建',
      defaultLoginUrl: 'https://example.test/login',
    })
    expect(config).not.toBeNull()
    expect(config?.loginUrl).toBe('https://example.test/login')
    expect(config?.probeUrl).toBe('https://example.test/login')
    expect(config?.loginHostPattern).toBe('login|passport|sso|signin')
    expect(config?.usernameSelectors).toEqual(COMMON_USERNAME_SELECTORS)
    expect(config?.passwordSelectors).toEqual(PASSWORD_SELECTORS)
    expect(config?.submitSelectors).toEqual(SUBMIT_SELECTORS)
  })

  it('returns null for custom categories without a default login URL', () => {
    expect(resolveLoginPlatform({ categoryName: '自建', defaultLoginUrl: '' })).toBeNull()
    expect(resolveLoginPlatform({ categoryName: '自建', defaultLoginUrl: '   ' })).toBeNull()
  })

  it('does not treat inherited object keys as built-in categories', () => {
    const config = resolveLoginPlatform({
      categoryName: 'toString',
      defaultLoginUrl: 'https://example.test/login',
    })
    expect(config?.loginUrl).toBe('https://example.test/login')
    expect(config?.loginHostPattern).toBe('login|passport|sso|signin')
  })

  it('uses platform-specific and common selectors', () => {
    const jst = resolveRequired('聚水潭')
    const store = resolveRequired('店铺账号')
    const alibaba = resolveRequired('阿里巴巴')
    const wps = resolveRequired('WPS')

    expect(jst.usernameSelectors).toEqual(COMMON_USERNAME_SELECTORS)
    expect(wps.usernameSelectors).toEqual(COMMON_USERNAME_SELECTORS)
    expect(store.usernameSelectors).toEqual([
      ...TAOBAO_USERNAME_SELECTORS,
      ...COMMON_USERNAME_SELECTORS,
    ])
    expect(alibaba.usernameSelectors).toEqual([
      ...TAOBAO_USERNAME_SELECTORS,
      ...COMMON_USERNAME_SELECTORS,
    ])

    for (const config of [jst, store, alibaba, wps]) {
      expect(config.usernameSelectors).toEqual(
        expect.arrayContaining(COMMON_USERNAME_SELECTORS),
      )
      expect(config.passwordSelectors).toEqual(
        expect.arrayContaining([
          'input[type="password"]',
          'input[name="fm-login-password"]',
          'input[name="loginPassword"]',
        ]),
      )
      expect(config.passwordSelectors.at(-1)).toBe('input[type="password"]')
      expect(config.submitSelectors).toEqual(
        expect.arrayContaining(['button[type="submit"]', 'input[type="submit"]']),
      )
    }

    expect(jst.usernameSelectors).not.toContain('#fm-login-id')
    expect(wps.usernameSelectors).not.toContain('#loginId')
  })
})

describe('isLoginPageState', () => {
  const jst = resolveRequired('聚水潭')
  const store = resolveRequired('店铺账号')
  const alibaba = resolveRequired('阿里巴巴')

  it('returns true when a password field is visible', () => {
    expect(
      isLoginPageState({
        url: JST_PROBE_URL,
        title: '导出订单',
        passwordVisible: true,
        loginHostPattern: jst.loginHostPattern,
      }),
    ).toBe(true)
  })

  it('returns true when the URL matches the login host pattern', () => {
    expect(
      isLoginPageState({
        url: 'https://login.taobao.com/x',
        title: '',
        passwordVisible: false,
        loginHostPattern: alibaba.loginHostPattern,
      }),
    ).toBe(true)
    expect(
      isLoginPageState({
        url: 'https://account.scm121.com/user/login',
        title: '',
        passwordVisible: false,
        loginHostPattern: jst.loginHostPattern,
      }),
    ).toBe(true)
    expect(
      isLoginPageState({
        url: 'https://login.alimama.com/member/login',
        title: '',
        passwordVisible: false,
        loginHostPattern: store.loginHostPattern,
      }),
    ).toBe(true)
  })

  it('returns true when the title indicates a login page', () => {
    expect(
      isLoginPageState({
        url: 'https://example.test/',
        title: '账号登录',
        passwordVisible: false,
        loginHostPattern: '',
      }),
    ).toBe(true)
    expect(
      isLoginPageState({
        url: 'https://example.test/',
        title: 'Sign in to your account',
        passwordVisible: false,
        loginHostPattern: 'login|passport|sso|signin',
      }),
    ).toBe(true)
    expect(
      isLoginPageState({
        url: 'https://example.test/',
        title: 'Log in',
        passwordVisible: false,
        loginHostPattern: 'login|passport|sso|signin',
      }),
    ).toBe(true)
  })

  it('returns false for a protected page with a hidden password field', () => {
    expect(
      isLoginPageState({
        url: JST_PROBE_URL,
        title: '导出订单',
        passwordVisible: false,
        loginHostPattern: jst.loginHostPattern,
      }),
    ).toBe(false)
  })

  it('treats an invalid login host pattern as non-matching instead of throwing', () => {
    expect(
      isLoginPageState({
        url: 'https://gyl.scm121.com/channel/my/exportOrder',
        title: '导出订单',
        passwordVisible: false,
        loginHostPattern: '[',
      }),
    ).toBe(false)
  })
})

describe('isVerificationState', () => {
  const phrases = [
    '请完成验证',
    '请完成安全验证',
    '拖动滑块',
    '滑动验证',
    '二次验证',
    '短信验证码已发送',
    '请输入短信验证码',
    '身份验证',
    '人机验证',
  ]

  it.each(phrases)('returns true when the page text contains %s', (phrase) => {
    expect(isVerificationState({ text: `请${phrase}后继续`, hasCaptchaElement: false })).toBe(
      true,
    )
    expect(isVerificationState({ text: phrase, hasCaptchaElement: false })).toBe(true)
  })

  it('returns true when a captcha element is present', () => {
    expect(isVerificationState({ text: '', hasCaptchaElement: true })).toBe(true)
  })

  it('returns false for routine login-method labels such as sms or QR login', () => {
    expect(isVerificationState({ text: '扫码登录', hasCaptchaElement: false })).toBe(false)
    expect(
      isVerificationState({ text: '验证码登录 / 短信验证码登录 / 密码登录', hasCaptchaElement: false }),
    ).toBe(false)
    expect(
      isVerificationState({
        text: '账号登录 扫码登录 验证码登录 忘记密码 登录',
        hasCaptchaElement: false,
      }),
    ).toBe(false)
  })
})

describe('LOGIN_MESSAGES', () => {
  it('provides the exact user-facing messages', () => {
    expect(LOGIN_MESSAGES).toEqual({
      formNotFound: '未识别到登录表单，请打开环境手动登录',
      noSavedPassword:
        '未从密码工具箱获取到已保存的账号密码，请先在 EGO 密码管理工具中保存该站点账号密码并允许自动填充',
      verificationRequired: '需要完成验证或扫码，请打开环境手动登录',
      autoLoginFailed: '自动登录未成功，请检查密码工具箱中的账号密码是否正确，或打开环境手动登录',
      autoLoginNotVerified: '自动填充后仍未登录，请检查密码工具箱中的账号密码是否正确，或打开环境手动登录',
      profileMissing: '环境尚未初始化，请先打开环境完成登录',
      notConfigured: '未设置默认登录页，无法检测登录状态',
    })
  })

  it('exposes the script outcome and data contract', () => {
    const outcomes: LoginScriptOutcome[] = [
      'already_logged_in',
      'auto_login_success',
      'manual_login_required',
    ]
    const data: LoginScriptData = {
      outcome: outcomes[2],
      message: LOGIN_MESSAGES.formNotFound,
    }
    expect(data).toEqual({
      outcome: 'manual_login_required',
      message: '未识别到登录表单，请打开环境手动登录',
    })
  })
})

describe('browser script self-containment', () => {
  it('keeps isLoginPageState and isVerificationState runnable via toString()', () => {
    const standaloneLogin = new Function(
      `return (${isLoginPageState.toString()})`,
    )() as typeof isLoginPageState
    const standaloneVerification = new Function(
      `return (${isVerificationState.toString()})`,
    )() as typeof isVerificationState

    expect(
      standaloneLogin({
        url: 'https://account.scm121.com/user/login',
        title: '',
        passwordVisible: false,
        loginHostPattern: 'account\\.scm121\\.com|passport\\.scm121\\.com|\\/login',
      }),
    ).toBe(true)
    expect(
      standaloneLogin({
        url: 'https://gyl.scm121.com/channel/my/exportOrder',
        title: '导出订单',
        passwordVisible: false,
        loginHostPattern: 'account\\.scm121\\.com|passport\\.scm121\\.com|\\/login',
      }),
    ).toBe(false)
    expect(
      standaloneVerification({ text: '请完成安全验证', hasCaptchaElement: false }),
    ).toBe(true)
    expect(standaloneVerification({ text: '扫码登录', hasCaptchaElement: false })).toBe(false)
  })
})
