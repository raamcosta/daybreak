#!/usr/bin/env node
// Lets an agent see and drive Daybreak in browser mode. See docs/browser-mode.md.
//
//   node scripts/look.mjs <url> '[{"click":{"role":"button","name":"Run now"}},{"screenshot":"today.png"}]'
//
// Steps run in order. Then it prints the page's visible text (or, with
// --snapshot, the accessibility tree). Screenshots go under .look/.

import { mkdir } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright'

const LOOK_DIR = resolve('.look')
const STEP_TIMEOUT_MS = 10_000

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    snapshot: { type: 'boolean', default: false },
    width: { type: 'string', default: '1280' },
    height: { type: 'string', default: '800' },
    dark: { type: 'boolean', default: false }
  }
})

const [url, stepsJson = '[]'] = positionals
if (!url) {
  console.error('Usage: node scripts/look.mjs <url> [steps-json] [--snapshot] [--dark]')
  process.exit(64)
}
const steps = JSON.parse(stepsJson)
if (!Array.isArray(steps)) throw new Error('Steps must be a JSON array')

/** `{ role, name }`, `{ text }`, `{ label }`, `{ placeholder }` or `{ css }`. */
function locate(page, target) {
  if (typeof target === 'string') return page.getByText(target, { exact: false }).first()
  if (target.role) {
    return page.getByRole(target.role, { name: target.name, exact: target.exact ?? false }).first()
  }
  if (target.text) return page.getByText(target.text, { exact: target.exact ?? false }).first()
  if (target.label) return page.getByLabel(target.label).first()
  if (target.placeholder) return page.getByPlaceholder(target.placeholder).first()
  if (target.css) return page.locator(target.css).first()
  throw new Error(`Cannot find ${JSON.stringify(target)}`)
}

async function screenshot(page, name) {
  await mkdir(LOOK_DIR, { recursive: true })
  // Only a file name, so a step can't write outside .look/.
  const file = join(LOOK_DIR, basename(name.endsWith('.png') ? name : `${name}.png`))
  await page.screenshot({ path: file, fullPage: false })
  console.log(`screenshot: ${file}`)
}

async function run(page, step) {
  const [kind] = Object.keys(step)
  const arg = step[kind]
  switch (kind) {
    case 'goto':
      return page.goto(new URL(arg, page.url() === 'about:blank' ? url : page.url()).toString())
    case 'click':
      return locate(page, arg).click()
    case 'fill':
      return locate(page, arg).fill(arg.value ?? '')
    case 'press':
      return typeof arg === 'string' ? page.keyboard.press(arg) : locate(page, arg).press(arg.key)
    case 'wait':
      if (typeof arg === 'number') return page.waitForTimeout(arg)
      return locate(page, arg).waitFor({ state: 'visible' })
    case 'screenshot':
      return screenshot(page, arg)
    default:
      throw new Error(`Unknown step: ${JSON.stringify(step)}`)
  }
}

const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({
  viewport: { width: Number(values.width), height: Number(values.height) },
  colorScheme: values.dark ? 'dark' : 'light'
})
page.setDefaultTimeout(STEP_TIMEOUT_MS)
const problems = []
page.on('pageerror', (error) => problems.push(`page error: ${error.message}`))
page.on('console', (message) => {
  if (message.type() === 'error') problems.push(`console error: ${message.text()}`)
})

let failed = false
try {
  await page.goto(url)
  await page.waitForLoadState('networkidle')
  for (const [index, step] of steps.entries()) {
    try {
      await run(page, step)
    } catch (error) {
      failed = true
      console.error(`step ${index + 1} failed: ${JSON.stringify(step)}\n  ${error.message}`)
      await screenshot(page, `failed-step-${index + 1}.png`)
      break
    }
  }
  await page.waitForTimeout(300)
  console.log(values.snapshot ? '--- accessibility snapshot ---' : '--- visible text ---')
  console.log(
    values.snapshot ? await page.locator('body').ariaSnapshot() : await page.innerText('body')
  )
  for (const problem of problems) console.log(problem)
} finally {
  await browser.close()
}
process.exit(failed ? 1 : 0)
