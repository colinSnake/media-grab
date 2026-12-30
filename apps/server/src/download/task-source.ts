import { createHash } from 'node:crypto'
import type { StoredTask } from '../store/repositories.js'
import { taskSnapshotSchema, type TaskSnapshot } from '@mediagrab/shared'

/** A share URL may double as a credential. Only public video/part IDs belong in the history. */
export function publicSource(input: string): string {
  if (!/[?#@]/.test(input)) return input
  try {
    const url = new URL(input)
    const video = url.searchParams.get('v')
    const page = url.searchParams.get('p')
    url.username = url.password = url.hash = url.search = ''
    if (video && /(^|\.)youtube\.com$/i.test(url.hostname) && /^[\w-]{11}$/.test(video)) url.searchParams.set('v', video)
    if (page && /(^|\.)bilibili\.com$/i.test(url.hostname) && /^\d+$/.test(page)) url.searchParams.set('p', page)
    return url.href
  } catch {
    return input.split(/[?#]/, 1)[0]!.replace(/^[^/]*@/, '')
  }
}

export function publicMessage(text: string): string {
  return text.replace(/https?:\/\/[^\s]+/gi, publicSource)
}

// The extractor can fall back to a URL in place of a stable platform ID.
// Hash before removing query parameters. Distinct URLs must not acquire the same identity.
export function sourceIdentity(id: string, input: string): string {
  if (id && id !== input && !/^https?:\/\//i.test(id) && !/[?#]/.test(id)) return id
  return 'url:' + createHash('sha256').update(id || input).digest('hex')
}

export function normalizedTask(task: StoredTask): StoredTask {
  const input = publicSource(task.input)
  const sourceId = task.platform === 'bilibili' ? task.bvid : sourceIdentity(task.sourceId, task.input)
  return {
    ...task, input, sourceId,
    title: publicMessage(task.title),
    error: publicMessage(task.error),
    qualityLabel: task.qualityLabel && publicMessage(task.qualityLabel),
    streamId: task.streamId && publicMessage(task.streamId),
    privateInput: task.privateInput || (task.platform !== 'bilibili' && input !== task.input ? true : undefined),
  }
}

// Parse through the shared contract so internal state cannot leak to HTTP or WebSocket clients.
export function publicTask(task: StoredTask): TaskSnapshot {
  return taskSnapshotSchema.parse(normalizedTask(task))
}
