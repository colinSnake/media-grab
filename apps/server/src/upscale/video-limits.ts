import type { UpscaleMedia } from '@mediagrab/shared'

// Keep the original twelve-1080p-frame scratch budget as input resolution grows.
export const videoLimits = { maxWidth: 3840, maxHeight: 2160, maxPixels: 3840 * 2160, maxBatch: 12 }
export function videoBatchSize(media: Pick<UpscaleMedia, 'width' | 'height'>): number {
  return Math.max(1, Math.min(videoLimits.maxBatch, Math.floor(1920 * 1080 * videoLimits.maxBatch / (media.width * media.height))))
}
