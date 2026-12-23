import { BUILTIN_LOGIN_URLS } from './loginDefaults'

export interface LoginPlatformConfig {
  loginUrl: string
  probeUrl: string
  loginHostPattern: string
  usernameSelectors: string[]
  passwordSelectors: string[]
  submitSelectors: string[]
}

export type LoginScriptOutcome = 'already_logged_in' | 'auto_login_success' | 'manual_login_required'

export interface LoginScriptData {
  outcome: LoginScriptOutcome
  message: string
}

export const LOGIN_MESSAGES = {
  formNotFound: '未识别到登录表单，请打开环境手动登录',
  noSavedPassword: '未从密码工具箱获取到已保存的账号密码，请先在 EGO 密码管理工具中保存该站点账号密码并允许自动填充',
  verificationRequired: '需要完成验证或扫码，请打开环境手动登录',
  autoLoginFailed: '自动登录未成功，请检查密码工具箱中的账号密码是否正确，或打开环境手动登录',
  autoLoginNotVerified: '自动填充后仍未登录，请检查密码工具箱中的账号密码是否正确，或打开环境手动登录',
  profileMissing: '环境尚未初始化，请先打开环境完成登录',
  notConfigured: '未设置默认登录页，无法检测登录状态',
} as const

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

const GENERIC_LOGIN_HOST_PATTERN = 'login|passport|sso|signin'

const BUILTIN_PLATFORM_CONFIGS: Readonly<Record<string, LoginPlatformConfig>> = {
  聚水潭: {
    loginUrl: BUILTIN_LOGIN_URLS['聚水潭'],
    probeUrl: 'https://gyl.scm121.com/channel/my/exportOrder',
    loginHostPattern: 'account\\.scm121\\.com|passport\\.scm121\\.com|\\/login',
    usernameSelectors: COMMON_USERNAME_SELECTORS,
    passwordSelectors: PASSWORD_SELECTORS,
    submitSelectors: SUBMIT_SELECTORS,
  },
  店铺账号: {
    loginUrl: BUILTIN_LOGIN_URLS['店铺账号'],
    probeUrl:
      'https://myseller.taobao.com/home.htm/whale-accountant/pay/capital/home?active=fund_month',
    loginHostPattern:
      'login\\.taobao\\.com|loginmyseller\\.taobao\\.com|havanalogin\\.taobao\\.com|login\\.alimama\\.com|passport\\.|member\\/login|\\/login',
    usernameSelectors: [...TAOBAO_USERNAME_SELECTORS, ...COMMON_USERNAME_SELECTORS],
    passwordSelectors: PASSWORD_SELECTORS,
    submitSelectors: SUBMIT_SELECTORS,
  },
  阿里巴巴: {
    loginUrl: BUILTIN_LOGIN_URLS['阿里巴巴'],
    probeUrl: 'https://air.1688.com/app/ctf-page/trade-order-list/buyer-order-list.html',
    loginHostPattern: 'login\\.taobao\\.com|login\\.1688\\.com|passport\\.|sso|\\/login',
    usernameSelectors: [...TAOBAO_USERNAME_SELECTORS, ...COMMON_USERNAME_SELECTORS],
    passwordSelectors: PASSWORD_SELECTORS,
    submitSelectors: SUBMIT_SELECTORS,
  },
  WPS: {
    loginUrl: BUILTIN_LOGIN_URLS['WPS'],
    probeUrl: 'https://www.kdocs.cn/',
    loginHostPattern: 'account\\.wps\\.cn|passport\\.|login\\.kdocs|\\/login',
    usernameSelectors: COMMON_USERNAME_SELECTORS,
    passwordSelectors: PASSWORD_SELECTORS,
    submitSelectors: SUBMIT_SELECTORS,
  },
}

function clonePlatformConfig(config: LoginPlatformConfig): LoginPlatformConfig {
  return {
    ...config,
    usernameSelectors: [...config.usernameSelectors],
    passwordSelectors: [...config.passwordSelectors],
    submitSelectors: [...config.submitSelectors],
  }
}

/**
 * Built-in categories always use the built-in login/probe URLs (stale stored URLs are ignored).
 * Custom categories probe the stored login page itself and fall back to the generic host pattern.
 */
export function resolveLoginPlatform(input: {
  categoryName: string
  defaultLoginUrl: string
}): LoginPlatformConfig | null {
  if (Object.hasOwn(BUILTIN_PLATFORM_CONFIGS, input.categoryName)) {
    return clonePlatformConfig(BUILTIN_PLATFORM_CONFIGS[input.categoryName])
  }
  const loginUrl = input.defaultLoginUrl.trim()
  if (!loginUrl) return null
  return {
    loginUrl,
    probeUrl: loginUrl,
    loginHostPattern: GENERIC_LOGIN_HOST_PATTERN,
    usernameSelectors: [...COMMON_USERNAME_SELECTORS],
    passwordSelectors: [...PASSWORD_SELECTORS],
    submitSelectors: [...SUBMIT_SELECTORS],
  }
}

/**
 * Self-contained on purpose: Task 3 embeds this function via `.toString()` into the page script,
 * so it must not reference any imported or module-scope values.
 */
export function isLoginPageState(input: {
  url: string
  title: string
  passwordVisible: boolean
  loginHostPattern: string
}): boolean {
  if (input.passwordVisible) return true
  if (input.loginHostPattern) {
    try {
      if (new RegExp(input.loginHostPattern, 'i').test(input.url)) return true
    } catch {
      // Invalid pattern: fall through to the title check.
    }
  }
  return /登录|sign\s*in|log\s*in/i.test(input.title)
}

/**
 * Self-contained on purpose: Task 3 embeds this function via `.toString()` into the page script,
 * so it must not reference any imported or module-scope values.
 *
 * Routine login-method labels ("验证码登录", "扫码登录") are intentionally not matched; a real
 * captcha challenge is reported through the explicit phrases below or `hasCaptchaElement`.
 */
export function isVerificationState(input: { text: string; hasCaptchaElement: boolean }): boolean {
  if (input.hasCaptchaElement) return true
  return /请完成验证|请完成安全验证|拖动滑块|滑动验证|二次验证|短信验证码已发送|请输入短信验证码|身份验证|人机验证|captcha|verification/i.test(
    input.text,
  )
}
