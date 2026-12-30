import { lstatSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const target = 'apps/desktop/src-tauri/target'
const bundle = target + '/release/bundle'
const installer = /\.(?:app|dmg|pkg|msi|exe|appimage|deb|rpm|tar\.gz|app\.zip|nsis\.zip)$/i
const month = 30 * 24 * 60 * 60_000

// Only walk real project cache directories. Old timestamps alone never authorize removal.
export function inspectStorage(base, now = Date.now()) {
  const caches = [target, '.release-tools', 'artifacts', 'node_modules']
  const blocked = []
  const old = []
  function info(rel) {
    const stat = lstatSync(path.join(base, rel), { throwIfNoEntry: false })
    if (stat?.isSymbolicLink()) {
      if (rel.startsWith(bundle) || bundle.startsWith(rel + '/')) blocked.push(rel)
      return
    }
    return stat
  }
  function children(rel) {
    return readdirSync(path.join(base, rel)).map(name => rel + '/' + name)
  }
  for (const group of ['apps', 'packages']) {
    if (!info(group)?.isDirectory()) continue
    for (const pkg of children(group)) {
      if (info(pkg)?.isDirectory()) caches.push(pkg + '/node_modules', pkg + '/dist')
    }
  }
  function scan(rel) {
    const stat = info(rel)
    if (!stat) return { bytes: 0, latest: 0 }
    if (rel.startsWith(bundle + '/') && installer.test(rel)) {
      blocked.push(rel)
      return { bytes: 0, latest: now }
    }
    if (!stat.isDirectory()) {
      if (stat.size && stat.mtimeMs < now - month) old.push({ path: rel, bytes: stat.size, days: Math.floor((now - stat.mtimeMs) / 86400000) })
      return { bytes: stat.size, latest: stat.mtimeMs }
    }
    const start = old.length
    let bytes = 0, latest = stat.mtimeMs
    for (const child of children(rel)) {
      const part = scan(child)
      bytes += part.bytes
      latest = Math.max(latest, part.latest)
    }
    if (bytes && latest < now - month) {
      old.length = start
      old.push({ path: rel, bytes, days: Math.floor((now - latest) / 86400000) })
    }
    return { bytes, latest }
  }
  for (const cache of caches) {
    if (cache.split('/').some((_, i, parts) => !info(parts.slice(0, i + 1).join('/'))?.isDirectory())) continue
    for (const child of children(cache)) scan(child)
  }
  return { old, blocked }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { old, blocked } = inspectStorage(root)
  console.log('超过 30 天的候选项（只读）', old.length, '项，共', old.reduce((sum, item) => sum + item.bytes, 0), '字节')
  if (!process.argv.includes('--packaging')) for (const item of old) console.log(item.days, item.bytes, item.path)
  if (blocked.length) {
    console.warn('打包前请核对旧安装包或符号链接，保留发布产物并移出旧包。', blocked)
    if (process.argv.includes('--packaging')) process.exitCode = 1
  }
}
