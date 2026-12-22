import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium, type Browser, type Locator, type Page } from 'playwright'
import { build } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { setupDemo, type Demo } from '../../src/server/demo'
import { startServer, type RunningServer } from '../../src/server/server'

// Needs `npx playwright install chromium`; without it the test is skipped, not failed.
const hasChromium = existsSync(chromium.executablePath())

describe.skipIf(!hasChromium)('browser mode, end to end', () => {
  let out: string
  let demo: Demo
  let server: RunningServer
  let browser: Browser
  let page: Page
  const errors: string[] = []

  beforeAll(async () => {
    out = await mkdtemp(join(tmpdir(), 'daybreak-e2e-'))
    await build({
      configFile: resolve('vite.web.config.mts'),
      logLevel: 'silent',
      build: { outDir: out, emptyOutDir: true }
    })
    demo = await setupDemo(resolve('.'), new Date())
    server = await startServer({
      port: 0,
      rendererDir: out,
      paths: { isPackaged: false, resourcesPath: '', appPath: resolve('.') },
      routinesRoot: demo.root,
      claude: demo.claude,
      skillsRoot: demo.skillsRoot,
      demo: true
    })
    await server.wired.ready
    browser = await chromium.launch({ headless: true })
    page = await browser.newPage()
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(server.urlWithToken)
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await server?.close()
    await demo?.cleanup()
    await rm(out, { recursive: true, force: true })
  })

  const row = (name: string): Locator => page.getByRole('button', { name })
  const pane = (): Locator => page.getByRole('region', { name: 'Run' })

  it('shows every demo run that needs me in Today', async () => {
    await expect.poll(() => page.getByText('Demo data').count()).toBe(1)
    for (const name of [
      'Standup notes: Waits for approval',
      'CI report: Report ready',
      'Standup notes: Retro proposals to approve',
      'Review reminders: Failed at triage'
    ]) {
      await row(name).waitFor()
    }
    expect(new URL(page.url()).searchParams.has('token')).toBe(false)
  }, 30_000)

  it('shows the report with its changes, warning and shown output', async () => {
    await row('CI report: Report ready').click()
    const report = pane().getByRole('region', { name: 'Report' })
    await report.getByRole('region', { name: 'What changed' }).waitFor()
    await report.getByText('Step "post-status" can write, but recorded no changes.').waitFor()
    await report.getByRole('region', { name: 'Output of summarize' }).waitFor()
    await pane().getByLabel('At the same time').waitFor()
  }, 30_000)

  it('approves a gate, and the run goes on to its report', async () => {
    await row('Standup notes: Waits for approval').click()
    await pane().getByRole('button', { name: 'Approve all 2' }).click()
    await row('Standup notes: Report ready').waitFor()
  }, 30_000)

  it('retries a failed step', async () => {
    await row('Review reminders: Failed at triage').click()
    await pane().getByRole('button', { name: 'Retry from this step' }).click()
    await row('Review reminders: Report ready').waitFor()
  }, 30_000)

  it('approves a retro proposal', async () => {
    await row('Standup notes: Retro proposals to approve').click()
    await pane().getByRole('button', { name: 'Approve 1 selected' }).click()
    await expect.poll(() => row('Standup notes: Retro proposals to approve').count()).toBe(0)
  }, 30_000)

  it('lists finished and dismissed runs in History', async () => {
    await page.getByRole('button', { name: 'History', exact: true }).click()
    const history = page.getByRole('region', { name: 'History' })
    await history.getByText('Dismissed').first().waitFor()
    await history.getByText('Done').first().waitFor()
    expect(errors).toEqual([])
  }, 30_000)
})
