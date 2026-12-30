import path from 'node:path'
import { z } from 'zod'
import { repairStrokesSchema } from '@mediagrab/shared'
import { videoLimits } from './video-limits.js'

const absolute = z.string().min(1).max(4096).refine(path.isAbsolute)
const timestamp = z.number().finite().nonnegative()
const digest = z.string().regex(/^[a-f0-9]{64}$/)
export function insideWork(work: string, file: string): boolean {
  const relative = path.relative(work, file)
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative) && path.normalize(file) === file
}
const result = z.object({ path: absolute, bytes: z.number().int().positive(), sha256: digest, audioSha256: z.string().regex(/^SHA256=[a-f0-9]{64}$/).optional() })
// SQLite snapshots are not a trusted type assertion: a damaged/old row must not
// prevent downloads or the desktop core from starting, nor drive unsafe cleanup.
export const upscaleRecordSchema = z.object({
  task: z.object({
    id: z.string().uuid(), input: absolute, output: absolute, kind: z.enum(['video', 'image']).default('video'),
    model: z.literal('realesr-animevideov3-x2'),
    status: z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted']),
    stage: z.enum(['queued', 'probing', 'decoding', 'upscaling', 'encoding', 'validating', 'done']),
    completedFrames: z.number().int().min(0).max(36000),
    media: z.object({
      width: z.number().int().min(16).max(4096), height: z.number().int().min(16).max(4096),
      fps: z.string().regex(/^\d+(?:\/\d+)?$/), frames: z.number().int().min(1).max(36000),
      duration: z.number().finite().positive().max(600), audio: z.boolean(),
    }).optional(),
    createdAt: timestamp, updatedAt: timestamp,
    storageWarning: z.string().optional(),
    error: z.object({ code: z.string(), message: z.string() }).optional(),
    result: result.optional(),
  }),
  identity: z.string().min(1), work: absolute.optional(), publishWork: absolute.optional(), pendingOutput: result.optional(), repair: repairStrokesSchema.optional(),
}).superRefine((record, context) => {
  const candidateIsOwned = Boolean(record.pendingOutput && (
    (record.work && insideWork(record.work, record.pendingOutput.path))
    || (record.publishWork && insideWork(record.publishWork, record.pendingOutput.path))
  ))
  if (record.pendingOutput && (!candidateIsOwned || record.pendingOutput.path === record.task.output)) context.addIssue({ code: z.ZodIssueCode.custom, path: ['pendingOutput'], message: '候选输出必须位于任务专属临时目录内' })
  const media = record.task.media
  if (media && record.task.kind === 'video' && (media.width > videoLimits.maxWidth || media.height > videoLimits.maxHeight || media.width * media.height > videoLimits.maxPixels || media.width % 2 !== 0 || media.height % 2 !== 0)) context.addIssue({ code: z.ZodIssueCode.custom, path: ['task', 'media'], message: '视频任务尺寸超出范围' })
  if (media && record.task.kind === 'image' && (media.width * media.height > 8_000_000 || media.frames !== 1)) context.addIssue({ code: z.ZodIssueCode.custom, path: ['task', 'media'], message: '图片任务超过像素或帧数上限' })
  if (record.work && !path.basename(record.work).startsWith(`.mediagrab-upscale-${record.task.id}-`)) context.addIssue({ code: z.ZodIssueCode.custom, path: ['work'], message: '临时目录不属于任务' })
  if (record.publishWork && (
    path.dirname(record.publishWork) !== path.dirname(record.task.output)
    || !path.basename(record.publishWork).startsWith(`.mediagrab-upscale-${record.task.id}-publish-`)
    || path.basename(record.publishWork).length <= `.mediagrab-upscale-${record.task.id}-publish-`.length
  )) context.addIssue({ code: z.ZodIssueCode.custom, path: ['publishWork'], message: '发布暂存目录不属于任务' })
})
