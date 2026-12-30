// Exercise the same desktop navigation as a user, including tools moved off the home page.
export async function go(page, route) {
  if (await page.locator('#help-page').isVisible()) await page.click('#close-help')
  if (await page.locator('body').getAttribute('data-route') === route) return
  if (!(await page.locator('#home-page').isVisible())) await page.click('.workspace-nav [data-go=home]')
  if (route === 'home') return
  if (['library','sessions','advanced','system','demo'].includes(route)) {
    await page.click('#home-page [data-go=tools]')
    if (route === 'library' || route === 'sessions') {
      await page.click('#tools-page [data-go=' + route + ']')
    } else {
      await page.click('#open-help')
      if (route === 'demo') await page.click('#help-page [data-go=demo]')
      else {
        const diagnostics = page.locator('#help-page .advanced-help')
        if (!(await diagnostics.evaluate(el=>el.open))) await diagnostics.locator('summary').click()
        await diagnostics.locator('[data-go=advanced]').click()
        if (route === 'system') await page.click('#check-loopback')
      }
    }
  } else await page.click('#home-page [data-go=' + route + ']')
}

export const inputMode = (page, value) =>
  go(page, {practice:'advanced', microphone:'live', system:'system'}[value])
