// In dev, macOS takes the app's name and icon from the Electron.app bundle in
// node_modules, and the Dock tooltip from its folder name. So this renames the
// bundle to Daybreak.app, gives it our name and icon, and points Electron's
// path.txt at it. Electron's install check then misses Electron.app, so the
// next `npm install` unpacks a fresh one; this script runs from postinstall
// and renames that one in turn.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP_NAME = 'Daybreak'

if (process.platform !== 'darwin') process.exit(0)

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const electron = join(root, 'node_modules', 'electron')
const fresh = join(electron, 'dist', 'Electron.app')
const bundle = join(electron, 'dist', `${APP_NAME}.app`)
const lsregister =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'

if (existsSync(fresh)) {
  // A fresh unpack: the old renamed bundle is out of date.
  if (existsSync(bundle)) {
    renameSync(bundle, join(homedir(), '.Trash', `${APP_NAME}-dev-${Date.now()}.app`))
  }
  // Forget the old path, so macOS does not list a missing "Electron" app.
  refreshCache('-u', fresh)
  renameSync(fresh, bundle)
}
if (!existsSync(bundle)) {
  console.warn(`dev-app-name: no Electron app in ${join(electron, 'dist')}, skipping`)
  process.exit(0)
}

writeFileSync(join(electron, 'path.txt'), `${APP_NAME}.app/Contents/MacOS/Electron`)

const plist = join(bundle, 'Contents', 'Info.plist')
for (const key of ['CFBundleName', 'CFBundleDisplayName']) {
  execFileSync('plutil', ['-replace', key, '-string', APP_NAME, plist])
}

const icon = join(root, 'build', 'icon.icns')
const bundleIcon = join(bundle, 'Contents', 'Resources', 'electron.icns')
if (existsSync(icon) && !readFileSync(icon).equals(readFileSync(bundleIcon))) {
  copyFileSync(icon, bundleIcon)
}

// Makes macOS read the name and icon again instead of its cache.
refreshCache('-f', bundle)

/** Only macOS's app cache: the bundle is correct even when this fails. */
function refreshCache(flag, path) {
  if (!existsSync(lsregister)) return
  try {
    execFileSync(lsregister, [flag, path], { stdio: 'ignore' })
  } catch {
    console.warn(`dev-app-name: lsregister ${flag} failed for ${path}`)
  }
}
