import { type Db, transaction } from '../db/database'

/** Built-in category name -> default login page URL. Values must stay byte-for-byte exact. */
export const BUILTIN_LOGIN_URLS: Readonly<Record<string, string>> = Object.freeze({
  聚水潭: 'https://account.scm121.com/user/login',
  店铺账号: 'https://loginmyseller.taobao.com/',
  阿里巴巴:
    'https://login.taobao.com/?redirect_url=https%3A%2F%2Flogin.1688.com%2Fmember%2Fjump.htm%3Ftarget%3Dhttps%253A%252F%252Flogin.1688.com%252Fmember%252FmarketSigninJump.htm%253FDone%253Dhttps%25253A%25252F%25252Fmember.1688.com%25252Fmember%25252Foperations%25252Fmember_operations_jump_engine.htm%25253Ftracelog%25253Dlogin%252526operSceneId%25253Dafter_pass_from_taobao_new%252526defaultTarget%25253Dhttps%2525253A%2525252F%2525252Fwork.1688.com%2525252F%2525253Ftracelog%2525253Dlogin_target_is_blank_1688&style=tao_custom&from=1688web',
  WPS: 'https://www.kdocs.cn/',
})

export function builtinLoginUrlForCategoryName(name: string): string | null {
  return Object.hasOwn(BUILTIN_LOGIN_URLS, name) ? BUILTIN_LOGIN_URLS[name] : null
}

export function isBuiltinLoginCategoryName(name: string): boolean {
  return builtinLoginUrlForCategoryName(name) !== null
}

/** Built-in categories always resolve to the built-in URL; custom categories keep their stored URL. */
export function resolveAccountLoginUrl(categoryName: string, storedUrl: string): string {
  return builtinLoginUrlForCategoryName(categoryName) ?? storedUrl
}

/**
 * Rewrites the stored default login URL of accounts in built-in categories to the current built-in
 * value. Does not touch custom categories or `updated_at`.
 */
export function syncBuiltinAccountLoginUrls(db: Db): void {
  transaction(db, () => {
    const update = db.prepare(
      `UPDATE accounts SET default_login_url = ?
       WHERE category_id IN (
         SELECT id FROM account_categories WHERE is_builtin = 1 AND name = ?
       )
         AND default_login_url <> ?`,
    )
    for (const [categoryName, url] of Object.entries(BUILTIN_LOGIN_URLS)) {
      update.run(url, categoryName, url)
    }
  })
}
