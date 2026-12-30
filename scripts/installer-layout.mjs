import path from 'node:path'
import { readFileSync, readdirSync } from 'node:fs'

export function localTestDmg(root) {
  const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
  const config = JSON.parse(readFileSync(path.join(root, 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8'))
  if (config.version !== version || !/^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?$/.test(version)) throw new Error('打包版本不一致或格式无效')
  return path.join(root, 'apps/desktop/src-tauri/target/release/bundle/dmg', config.productName + '_' + version + '_aarch64_upscale-test.dmg')
}

// Called with the actual resources directory resolved from the running installed core.
export function verifyBaseResources(root) {
  const names = []
  function visit(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name)
      const name = path.relative(root, file).split(path.sep).join('/')
      if (entry.isSymbolicLink()) throw new Error('Unexpected resource symlink: ' + name)
      if (/\.onnx$/i.test(name) || /(^|\/)upscale(\/|$)/i.test(name) || /^inpainting\/(?!README\.md$)/i.test(name)) {
        throw new Error('Unexpected test or optional model resource: ' + name)
      }
      if (entry.isDirectory()) visit(file)
      else names.push(name)
    }
  }
  visit(path.join(root, 'media-tools'))
  if (readdirSync(root).includes('inpainting')) visit(path.join(root, 'inpainting'))
  const manifest = 'media-tools/' + process.platform + '-' + process.arch + '/tools-manifest.json'
  if (!names.includes(manifest)) throw new Error('Missing installed tool manifest: ' + manifest)
  return names.sort()
}
