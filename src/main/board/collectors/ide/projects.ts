import { basename, join } from 'node:path'

/** A JetBrains settings folder name (`AndroidStudio2026.2.2`) starts with its product; this is the app's bundle id. */
export const IDE_PRODUCTS: readonly { prefix: string; bundleId: string; app: string }[] = [
  { prefix: 'AndroidStudio', bundleId: 'com.google.android.studio', app: 'Android Studio' },
  { prefix: 'IntelliJIdea', bundleId: 'com.jetbrains.intellij', app: 'IntelliJ IDEA' },
  { prefix: 'IdeaIC', bundleId: 'com.jetbrains.intellij.ce', app: 'IntelliJ IDEA CE' },
  { prefix: 'WebStorm', bundleId: 'com.jetbrains.WebStorm', app: 'WebStorm' },
  { prefix: 'PyCharm', bundleId: 'com.jetbrains.pycharm', app: 'PyCharm' },
  { prefix: 'GoLand', bundleId: 'com.jetbrains.goland', app: 'GoLand' }
]

export function productOf(folder: string): (typeof IDE_PRODUCTS)[number] | null {
  const name = basename(folder)
  return IDE_PRODUCTS.find((product) => name.startsWith(product.prefix)) ?? null
}

/** The file each IDE keeps its recent and open projects in. */
export function recentProjectsFile(settingsFolder: string): string {
  return join(settingsFolder, 'options', 'recentProjects.xml')
}

export interface OpenProject {
  name: string
  path: string
  frameTitle: string | null
  activatedAt: number | null
}

/** The projects marked open in `recentProjects.xml`, with `$USER_HOME$` expanded. */
export function parseOpenProjects(xml: string, home: string): OpenProject[] {
  const projects: OpenProject[] = []
  for (const match of xml.matchAll(/<entry key="([^"]*)">([\s\S]*?)<\/entry>/g)) {
    const body = match[2]
    const info = /<RecentProjectMetaInfo\b([^>]*)>/.exec(body)?.[1] ?? ''
    if (attribute(info, 'opened') !== 'true') continue
    const path = unescape(match[1]).replace('$USER_HOME$', home)
    const activated = Number(option(body, 'activationTimestamp'))
    projects.push({
      name: option(body, 'customProjectName') ?? basename(path),
      path,
      frameTitle: attribute(info, 'frameTitle'),
      activatedAt: Number.isFinite(activated) && activated > 0 ? activated : null
    })
  }
  return projects
}

function attribute(tag: string, name: string): string | null {
  const value = new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1]
  return value === undefined ? null : unescape(value)
}

function option(body: string, name: string): string | null {
  const value = new RegExp(`<option name="${name}" value="([^"]*)"`).exec(body)?.[1]
  return value === undefined ? null : unescape(value)
}

function unescape(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}
