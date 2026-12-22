import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { locateClaude, once } from './claudeEnv'

let dir: string
let shell: string

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'daybreak-shell-')))
  await mkdir(join(dir, 'bin'))
  await writeFile(join(dir, 'bin', 'claude'), '#!/bin/sh\n')
  await chmod(join(dir, 'bin', 'claude'), 0o755)
  // Stands in for a login shell that sets its own PATH and prints a banner.
  shell = join(dir, 'login-shell')
  await writeFile(
    shell,
    `#!/bin/sh\necho "Welcome back"\nPATH="${dir}/bin:/usr/bin:/bin"\nexport PATH\nexec /bin/sh -c "$2"\n`
  )
  await chmod(shell, 0o755)
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('locateClaude', () => {
  it("uses the login shell's claude and PATH", async () => {
    const found = await locateClaude({
      shell,
      baseEnv: { PATH: '/usr/bin:/bin', HOME: '/home/me' },
      timeoutMs: 5000
    })

    expect(found.binary).toBe(join(dir, 'bin', 'claude'))
    expect(found.env).toEqual({ PATH: `${dir}/bin:/usr/bin:/bin`, HOME: '/home/me' })
  })

  it('prefers the override', async () => {
    const overridden = await locateClaude({
      override: '/opt/claude',
      shell,
      baseEnv: {},
      timeoutMs: 5000
    })
    expect(overridden.binary).toBe('/opt/claude')
  })

  it('looks on PATH when the shell gives no answer', async () => {
    const found = await locateClaude({
      shell: join(dir, 'missing-shell'),
      baseEnv: { PATH: `/nowhere:${dir}/bin` },
      timeoutMs: 5000
    })
    expect(found).toEqual({
      binary: join(dir, 'bin', 'claude'),
      env: { PATH: `/nowhere:${dir}/bin` }
    })
  })

  it('fails when claude is nowhere, so the next run asks again', async () => {
    // As while Claude Code updates itself and `claude` is briefly gone.
    let present = false
    const locate = once(() =>
      locateClaude({
        shell: join(dir, 'missing-shell'),
        baseEnv: { PATH: present ? `${dir}/bin` : '/nowhere' },
        timeoutMs: 5000
      })
    )
    await expect(locate()).rejects.toThrow('Could not find claude')
    present = true
    expect((await locate()).binary).toBe(join(dir, 'bin', 'claude'))
  })

  it('asks only once', async () => {
    let calls = 0
    const cached = once(async () => ++calls)
    expect([await cached(), await cached()]).toEqual([1, 1])
  })
})
