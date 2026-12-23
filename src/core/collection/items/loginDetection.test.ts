// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import type { ScriptContext } from '../types'
import { buildAlibabaOrdersScript } from './alibabaOrdersScript'
import { buildStoreAccountBalanceScript } from './storeAccountBalanceScript'

type StepFn = (arg: Record<string, unknown>) => Promise<Record<string, unknown>>

function makeCtx(itemId: string, accountName: string, profileDirName: string): ScriptContext {
  return {
    itemId,
    runId: 'run-1',
    accountId: 'acc-1',
    accountName,
    profileDirName,
    fields: {},
    links: [],
    outDir: 'C:/tmp/out',
    taskSpaceName: 'wb-test',
    params: { period: '2026-11' },
  }
}

function extractStepFn(script: string): StepFn {
  const marker = 'const stepFn = '
  const start = script.indexOf(marker) + marker.length
  const end = script.indexOf(';\nconst runStep', start)
  const source = script.slice(start, end)
  return new Function('return (' + source + ')')() as StepFn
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

function stubLocation(href: string) {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: new URL(href),
  })
}

const storeStep = extractStepFn(
  buildStoreAccountBalanceScript(
    makeCtx('store-account-balance', '测试店', '店铺账号测试店'),
  ),
)
const alibabaStep = extractStepFn(
  buildAlibabaOrdersScript(makeCtx('alibaba-orders', '测试店', '阿里巴巴测试店')),
)

afterEach(() => {
  document.body.innerHTML = ''
})

describe('collection script login detection', () => {
  it('recognises the Taobao seller login host (loginmyseller.taobao.com)', async () => {
    stubLocation('https://loginmyseller.taobao.com/?from=taobaoindex')
    expect(await storeStep({ step: 'probeSettlement' })).toEqual({
      loginRequired: true,
      ready: false,
    })
  })

  it('recognises a visible login iframe on the Taobao seller probe page', async () => {
    stubLocation(
      'https://myseller.taobao.com/home.htm/whale-accountant/pay/capital/home?active=fund_month',
    )
    document.body.innerHTML = `<iframe id="loginFrame" src="https://havanalogin.taobao.com/mini_login.htm?x=1"></iframe>`
    mockRect(document.getElementById('loginFrame')!, 100, 100, 400, 500)
    expect(await storeStep({ step: 'probeSettlement' })).toEqual({
      loginRequired: true,
      ready: false,
    })
  })

  it('ignores an off-screen login iframe and proceeds to readiness checks', async () => {
    stubLocation(
      'https://myseller.taobao.com/home.htm/whale-accountant/pay/capital/home?active=fund_month',
    )
    document.body.innerHTML = `
      <iframe id="loginFrame" src="https://havanalogin.taobao.com/mini_login.htm"></iframe>
      <input placeholder="起始日期" />
      <input placeholder="结束日期" />
      <button id="search">搜索</button>
    `
    Object.defineProperty(document.body, 'innerText', {
      configurable: true,
      value: '月汇总',
    })
    mockRect(document.getElementById('loginFrame')!, -5000, 0, 400, 500)
    mockRect(document.querySelector('input[placeholder="起始日期"]')!, 10, 10, 100, 30)
    mockRect(document.querySelector('input[placeholder="结束日期"]')!, 10, 50, 100, 30)
    mockRect(document.getElementById('search')!, 10, 90, 60, 30)
    expect(await storeStep({ step: 'probeSettlement' })).toEqual({
      loginRequired: false,
      ready: true,
    })
  })

  it('recognises the login iframe on the 1688 order list probe page', async () => {
    stubLocation(
      'https://air.1688.com/app/ctf-page/trade-order-list/buyer-order-list.html?page=1&pageSize=10',
    )
    document.body.innerHTML = `<iframe id="loginFrame" src="https://login.taobao.com/member/login.jhtml?x=1"></iframe>`
    mockRect(document.getElementById('loginFrame')!, 100, 100, 400, 500)
    const result = await alibabaStep({ step: 'probeOrdersPage' })
    expect(result.loginRequired).toBe(true)
    expect(result.ready).toBe(false)
  })

  it('does not treat login-like query parameters as a login page', async () => {
    stubLocation(
      'https://air.1688.com/app/ctf-page/trade-order-list/buyer-order-list.html?sellerLoginId=shop',
    )
    document.body.innerHTML = `<iframe id="loginFrame" src="https://login.taobao.com/member/login.jhtml"></iframe>`
    mockRect(document.getElementById('loginFrame')!, -5000, 0, 400, 500)
    const result = await alibabaStep({ step: 'probeOrdersPage' })
    expect(result.loginRequired).toBe(false)
    expect(result.ready).toBe(false)
  })

  it('recognises the top-level Taobao login URL', async () => {
    stubLocation('https://login.taobao.com/member/login.jhtml?style=b2b')
    const result = await alibabaStep({ step: 'probeOrdersPage' })
    expect(result.loginRequired).toBe(true)
  })
})
