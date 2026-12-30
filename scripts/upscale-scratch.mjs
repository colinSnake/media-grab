import { lstatSync, readdirSync } from 'node:fs'
import path from 'node:path'

function measure(parent, prefix) {
  let bytes = 0, pngs = 0
  const directories = []
  function visit(file, top) {
    const info = lstatSync(file, { throwIfNoEntry: false })
    if (!info || info.isSymbolicLink()) return
    if (info.isDirectory()) {
      let names
      try { names = readdirSync(file) }
      catch (error) { if (error.code === 'ENOENT') return; throw error }
      for (const name of names) {
        if (top && !name.startsWith(prefix)) continue
        const child = path.join(file, name)
        if (top) directories.push(child)
        visit(child, false)
      }
    } else if (!top && info.isFile()) {
      bytes += info.size
      if (file.endsWith('.png')) pngs++
    }
  }
  visit(parent, true)
  return { bytes, pngs, directories }
}

export function sampleScratch(workspace, output, peaks, taskId) {
  const prefix = '.mediagrab-upscale-' + (taskId ? taskId + '-' : '')
  const cache = measure(path.join(workspace, 'upscale', 'work'), prefix)
  const publish = measure(output, prefix)
  peaks.cacheLogicalBytes = Math.max(peaks.cacheLogicalBytes ?? 0, cache.bytes)
  peaks.publishLogicalBytes = Math.max(peaks.publishLogicalBytes ?? 0, publish.bytes)
  peaks.scratchLogicalBytes = Math.max(peaks.scratchLogicalBytes ?? 0, cache.bytes + publish.bytes)
  peaks.pngFiles = Math.max(peaks.pngFiles ?? 0, cache.pngs)
  return cache.directories.concat(publish.directories)
}
