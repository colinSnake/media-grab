/** Retry transient queue saturation; missing/changed sources remain a normal fallback. */
export async function loadUpscaleCover(fetchImage: () => Promise<Response>, signal: AbortSignal, sleep: (ms: number) => Promise<void>): Promise<Blob | undefined> {
  for (let attempt = 0; attempt < 4; attempt++) {
    if (signal.aborted) return
    try {
      const response = await fetchImage()
      if (signal.aborted) return
      if (response.ok && response.headers.get('Content-Type')?.startsWith('image/png')) {
        const image = await response.blob()
        return !signal.aborted && image.size <= 512 * 1024 ? image : undefined
      }
      if (![429, 503].includes(response.status)) return
    } catch { if (signal.aborted) return }
    if (attempt < 3) await sleep(750 * (attempt + 1))
  }
}
