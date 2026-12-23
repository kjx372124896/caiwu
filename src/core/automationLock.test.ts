import { describe, expect, it } from 'vitest'
import {
  automationBusyMessage,
  createAutomationLock,
  type AutomationOwner,
} from './automationLock'

describe('automationLock', () => {
  it('acquires, releases idempotently and allows acquiring again', () => {
    const lock = createAutomationLock()
    const release = lock.acquire('collection')
    expect(typeof release).toBe('function')
    release()
    expect(() => release()).not.toThrow()
    const next = lock.acquire('login-check')
    expect(typeof next).toBe('function')
    next()
  })

  it('throws the busy message while held and names the current owner', () => {
    const lock = createAutomationLock()
    const release = lock.acquire('collection')
    expect(() => lock.acquire('login-check')).toThrow(
      '当前有采集任务正在运行，请等待结束后再检测登录状态',
    )
    expect(() => lock.acquire('open-env')).toThrow(
      '当前有采集任务正在运行，请等待结束后再操作',
    )
    release()

    const next = lock.acquire('login-check')
    expect(() => lock.acquire('collection')).toThrow('正在检测登录状态，请等待完成后再操作')
    next()
  })

  it('does not let a stale release free a newer owner', () => {
    const lock = createAutomationLock()
    const releaseOld = lock.acquire('collection')
    releaseOld()
    const releaseNew = lock.acquire('login-check')
    releaseOld()
    expect(() => lock.acquire('open-env')).toThrow('正在检测登录状态，请等待完成后再操作')
    releaseNew()
    expect(() => lock.acquire('open-env')).not.toThrow()
  })

  it('maps every attempted/current owner pair to a busy message', () => {
    const owners: AutomationOwner[] = [
      'collection',
      'login-check',
      'wps-inspect',
      'account-remove',
      'open-env',
    ]
    const expected: Record<AutomationOwner, string> = {
      collection: '当前有采集任务正在运行，请等待结束后再操作',
      'login-check': '正在检测登录状态，请等待完成后再操作',
      'wps-inspect': '正在读取 WPS 在线表格，请等待完成后再操作',
      'account-remove': '账号正在删除，请等待完成后再操作',
      'open-env': '正在打开环境，请等待完成后再操作',
    }
    expect(automationBusyMessage('login-check', 'collection')).toBe(
      '当前有采集任务正在运行，请等待结束后再检测登录状态',
    )
    expect(automationBusyMessage('collection', 'login-check')).toBe(
      '正在检测登录状态，请等待完成后再操作',
    )
    expect(automationBusyMessage('open-env', 'collection')).toBe(
      '当前有采集任务正在运行，请等待结束后再操作',
    )
    expect(automationBusyMessage('collection', 'wps-inspect')).toBe(
      '正在读取 WPS 在线表格，请等待完成后再操作',
    )
    expect(automationBusyMessage('collection', 'account-remove')).toBe(
      '账号正在删除，请等待完成后再操作',
    )
    expect(automationBusyMessage('collection', 'open-env')).toBe(
      '正在打开环境，请等待完成后再操作',
    )
    for (const current of owners) {
      for (const attempted of owners) {
        expect(automationBusyMessage(attempted, current)).toBe(
          current === 'collection' && attempted === 'login-check'
            ? '当前有采集任务正在运行，请等待结束后再检测登录状态'
            : expected[current],
        )
      }
    }
  })
})
