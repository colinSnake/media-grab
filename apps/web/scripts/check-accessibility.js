// Playwright CLI run-code --filename. Run on a populated history view.
async page => {
  const reports = []
  for (const scheme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, scheme, { timeout: 3000 })
    for (const [width, height] of [[960, 640], [1280, 820]]) {
      await page.setViewportSize({ width, height })
      const checks = await page.evaluate(() => {
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 1
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        const luminance = () => [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).reduce((sum, value, i) => {
          const c = value / 255
          return sum + [0.2126, 0.7152, 0.0722][i] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
        }, 0)
        const results = []
        for (const selector of ['h2', '.task-title strong', '.task-state-line span:first-child', '.task-actions .task-command']) {
          const element = document.querySelector(selector)
          if (!element?.getClientRects().length) throw Error('Missing visible sample ' + selector)
          const layers = []
          for (let node = element; node; node = node.parentElement) layers.unshift(getComputedStyle(node).backgroundColor)
          for (const color of ['white', ...layers]) { ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1) }
          const bg = luminance()
          const style = getComputedStyle(element)
          ctx.fillStyle = style.color
          ctx.fillRect(0, 0, 1, 1)
          const fg = luminance()
          const ratio = (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05)
          const size = parseFloat(style.fontSize)
          const minimum = size >= 24 || (size >= 18.67 && Number(style.fontWeight) >= 700) ? 3 : 4.5
          results.push({ selector, ratio: Number(ratio.toFixed(2)), pass: ratio >= minimum })
        }
        if (document.documentElement.scrollWidth > innerWidth) throw Error('Horizontal overflow')
        return results
      })
      const buttons = page.getByRole('button')
      const unnamed = await page.getByRole('button', { name: '', exact: true }).count()
      if (unnamed) throw Error(unnamed + ' buttons lack an accessible name')
      const open = page.locator('.task-open').first()
      await open.focus()
      await page.keyboard.press('Enter')
      const dialog = page.getByRole('dialog')
      await dialog.waitFor({ timeout: 3000 })
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden', timeout: 3000 })
      await page.waitForFunction(() => document.activeElement?.classList.contains('task-open'), null, { timeout: 3000 })
      reports.push({ scheme, width, buttons: await buttons.count(), unnamed, checks })
    }
  }
  if (reports.some(report => report.checks.some(check => !check.pass))) throw Error(JSON.stringify(reports))
  return reports
}
