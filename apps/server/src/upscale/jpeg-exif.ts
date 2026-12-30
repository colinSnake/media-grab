import { open } from 'node:fs/promises'

function orientationFromTiff(data: Buffer): number | undefined {
  if (data.length < 8) return
  const little = data.toString('ascii', 0, 2) === 'II'
  if (!little && data.toString('ascii', 0, 2) !== 'MM') return
  const u16 = (offset: number) => little ? data.readUInt16LE(offset) : data.readUInt16BE(offset)
  const u32 = (offset: number) => little ? data.readUInt32LE(offset) : data.readUInt32BE(offset)
  if (u16(2) !== 42) return
  const ifd = u32(4)
  if (ifd + 2 > data.length) return
  const count = u16(ifd)
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12
    if (entry + 12 > data.length) return
    if (u16(entry) === 0x0112 && u16(entry + 2) === 3 && u32(entry + 4) === 1) return u16(entry + 8)
  }
}

/** Read bounded JPEG metadata and detect EXIF transforms before FFmpeg auto-rotates. */
export async function jpegExifOrientation(file: string): Promise<number | undefined> {
  const handle = await open(file, 'r')
  try {
    const data = Buffer.alloc(4 * 1024 * 1024)
    const { bytesRead } = await handle.read(data, 0, data.length, 0)
    const jpeg = data.subarray(0, bytesRead)
    if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return
    let offset = 2, segments = 0
    while (offset + 4 <= jpeg.length && segments++ < 4096) {
      if (jpeg[offset] !== 0xff) return
      while (jpeg[offset] === 0xff) offset++
      const marker = jpeg[offset++]!
      if (marker === 0xda || marker === 0xd9) return
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
      const length = jpeg.readUInt16BE(offset)
      if (length < 2 || offset + length > jpeg.length) return
      const payload = jpeg.subarray(offset + 2, offset + length)
      if (marker === 0xe1 && payload.toString('binary', 0, 6) === 'Exif\0\0') {
        return orientationFromTiff(payload.subarray(6))
      }
      offset += length
    }
  } finally { await handle.close() }
}
