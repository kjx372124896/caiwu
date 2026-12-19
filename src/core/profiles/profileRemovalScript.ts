/** Use EGO's own profile picker so Chromium closes that profile and unregisters it safely. */
export function buildProfileRemovalScript(profilePath: string, dirName: string, taskName: string): string {
  const locateMenu = `
    const main = document.querySelector('profile-picker-app')?.shadowRoot?.querySelector('profile-picker-main-view');
    const normalize = value => value.replaceAll('\\\\', '/').toLowerCase();
    const card = Array.from(main?.shadowRoot?.querySelectorAll('profile-card') ?? []).find(
      item => typeof item.profileState?.profilePath === 'string'
        && normalize(item.profileState.profilePath) === normalize(${JSON.stringify(profilePath)})
    );
    const menu = card?.shadowRoot?.querySelector('profile-card-menu')?.shadowRoot;
  `
  const ready = `(() => { ${locateMenu} return Boolean(menu); })()`
  const openConfirmation = `(() => {
    ${locateMenu}
    if (!menu) throw new Error('EGO 中未找到指定路径的 profile，已取消删除');
    const more = menu.querySelector('#moreActionsButton');
    const remove = menu.querySelector('button.dropdown-item cr-icon[icon="cr:delete"]')?.closest('button');
    if (!more || !remove) throw new Error('当前 EGO 版本不支持此 profile 删除入口');
    more.click();
    remove.click();
  })()`
  const confirmationReady = `(() => {
    ${locateMenu}
    return Boolean(menu?.querySelector('#removeConfirmationDialog')?.open);
  })()`
  const confirm = `(() => {
    ${locateMenu}
    if (!menu?.querySelector('#removeConfirmationDialog')?.open) throw new Error('EGO 删除确认未就绪');
    const button = menu.querySelector('#removeConfirmationButton');
    if (!button) throw new Error('EGO 删除确认按钮不可用');
    button.click();
  })()`

  return `
const available = await profiles();
const host = available.find(profile => profile.id !== ${JSON.stringify(dirName)}) ?? available[0];
if (!host) throw new Error('EGO 没有可用的 profile 管理上下文');
const task = await createTaskSpace(${JSON.stringify(taskName)}, { profileId: host.id });
try {
  const page = task.page('p1');
  await page.goto('chrome://profile-picker/');
  await page.waitForFunction(${JSON.stringify(ready)}, undefined, { timeout: 10000 });
  await page.evaluate(${JSON.stringify(openConfirmation)});
  await page.waitForFunction(${JSON.stringify(confirmationReady)}, undefined, { timeout: 10000 });
  try {
    await page.evaluate(${JSON.stringify(confirm)});
  } catch (error) {
    // Removing the last profile can close the page before its evaluate reply arrives.
    if ((await profiles()).some(profile => profile.id === ${JSON.stringify(dirName)})) throw error;
  }
  console.log('__WB_PROFILE_REMOVE_REQUESTED__');
} finally {
  try { await task.finish({ keep: [] }); } catch { /* The native removal may already have closed it. */ }
}
`
}
