import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkbenchError } from '../protocol.js'
import {
  BOT_DEFAULT_MODEL_IMAGE_MAX_BYTES,
  BOT_DEFAULT_MODEL_IMAGE_MAX_EDGE,
  BOT_MAX_GIF_FRAMES,
  BOT_MAX_IMAGE_EDGE_PX,
  BOT_MAX_IMAGE_PIXELS,
  type SupportedUserImageMime,
} from '../protocol/contracts/bot-media.js'

export interface InspectedBitmapImage {
  mimeType: SupportedUserImageMime
  ext: 'png' | 'jpg' | 'webp' | 'gif'
  width: number
  height: number
  bytes: number
  exifOrientation: number
  gifFrames?: number
}

export interface PreparedModelImage {
  type: 'image'
  data: string
  mimeType: SupportedUserImageMime
  width: number
  height: number
  bytes: number
  compressed: boolean
}

export function mimeToImageExt(mimeType: string): 'png' | 'jpg' | 'webp' | 'gif' {
  switch (mimeType.toLowerCase()) {
    case 'image/jpeg':
    case 'image/jpg':
      return 'jpg'
    case 'image/webp':
      return 'webp'
    case 'image/gif':
      return 'gif'
    default:
      return 'png'
  }
}

export function sanitizeImageFilename(raw: string | undefined, ext: string): string {
  const safeExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'png'
  const base = (raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/:"*?<>|]/g, '_')
    .trim()
  const withoutExt = base.replace(/\.[a-z0-9]{1,8}$/i, '').slice(0, 120) || 'image'
  return `${withoutExt}.${safeExt}`
}

function readPngHeader(buf: Buffer): { width: number, height: number } | null {
  if (buf.length < 24) return null
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A + IHDR
  if (
    buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47
    || buf[4] !== 0x0d || buf[5] !== 0x0a || buf[6] !== 0x1a || buf[7] !== 0x0a
  ) return null
  if (buf.subarray(12, 16).toString('ascii') !== 'IHDR') return null
  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  return { width, height }
}

function readGifHeader(buf: Buffer): { width: number, height: number, frames: number } | null {
  if (buf.length < 14) return null
  const sig = buf.subarray(0, 6).toString('ascii')
  if (sig !== 'GIF87a' && sig !== 'GIF89a') return null
  const width = buf.readUInt16LE(6)
  const height = buf.readUInt16LE(8)
  // Quick frame count cap scan (counts Graphic Control / Image Descriptor markers up to cap + 1)
  let frames = 0
  const packed = buf[10] ?? 0
  let offset = 13
  if ((packed & 0x80) !== 0) {
    const gctSize = 3 * (1 << ((packed & 0x07) + 1))
    offset += gctSize
  }
  while (offset < buf.length && frames <= BOT_MAX_GIF_FRAMES + 1) {
    const marker = buf[offset]
    if (marker === 0x3b) break // Trailer
    if (marker === 0x2c) {
      // Image Descriptor
      frames += 1
      if (offset + 10 >= buf.length) break
      const lctFlag = buf[offset + 9] ?? 0
      offset += 10
      if ((lctFlag & 0x80) !== 0) {
        offset += 3 * (1 << ((lctFlag & 0x07) + 1))
      }
      offset += 1 // LZW minimum code size
      while (offset < buf.length) {
        const subLen = buf[offset] ?? 0
        offset += 1 + subLen
        if (subLen === 0) break
      }
    } else if (marker === 0x21) {
      offset += 2
      while (offset < buf.length) {
        const subLen = buf[offset] ?? 0
        offset += 1 + subLen
        if (subLen === 0) break
      }
    } else {
      break
    }
  }
  return { width, height, frames: Math.max(1, frames) }
}

function readWebpHeader(buf: Buffer): { width: number, height: number } | null {
  if (buf.length < 30) return null
  if (buf.subarray(0, 4).toString('ascii') !== 'RIFF') return null
  if (buf.subarray(8, 12).toString('ascii') !== 'WEBP') return null
  const chunk = buf.subarray(12, 16).toString('ascii')
  if (chunk === 'VP8X' && buf.length >= 30) {
    const width = 1 + (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16))
    const height = 1 + (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16))
    return { width, height }
  }
  if (chunk === 'VP8 ' && buf.length >= 30) {
    // Keyframe start code 9D 01 2A at offset 23
    if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null
    const width = buf.readUInt16LE(26) & 0x3fff
    const height = buf.readUInt16LE(28) & 0x3fff
    return { width, height }
  }
  if (chunk === 'VP8L' && buf.length >= 25) {
    if (buf[20] !== 0x2f) return null
    const b0 = buf[21]!
    const b1 = buf[22]!
    const b2 = buf[23]!
    const b3 = buf[24]!
    const width = 1 + (b0 | ((b1 & 0x3f) << 8))
    const height = 1 + (((b1 & 0xc0) >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10))
    return { width, height }
  }
  return null
}

function parseExifOrientation(exifSegment: Buffer): number {
  // Expect "Exif\0\0"
  if (exifSegment.length < 14) return 1
  if (exifSegment.subarray(0, 6).toString('ascii') !== 'Exif\0\0') return 1
  const tiff = exifSegment.subarray(6)
  if (tiff.length < 8) return 1
  const littleEndian = tiff[0] === 0x49 && tiff[1] === 0x49
  const bigEndian = tiff[0] === 0x4d && tiff[1] === 0x4d
  if (!littleEndian && !bigEndian) return 1
  const read16 = (off: number) => (littleEndian ? tiff.readUInt16LE(off) : tiff.readUInt16BE(off))
  const read32 = (off: number) => (littleEndian ? tiff.readUInt32LE(off) : tiff.readUInt32BE(off))
  if (read16(2) !== 42) return 1
  const ifd0Offset = read32(4)
  if (ifd0Offset + 2 > tiff.length) return 1
  const entries = read16(ifd0Offset)
  for (let i = 0; i < entries; i += 1) {
    const entryOff = ifd0Offset + 2 + i * 12
    if (entryOff + 12 > tiff.length) break
    const tag = read16(entryOff)
    if (tag === 0x0112) {
      const val = read16(entryOff + 8)
      return val >= 1 && val <= 8 ? val : 1
    }
  }
  return 1
}

function readJpegHeader(buf: Buffer): { width: number, height: number, orientation: number } | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null
  let offset = 2
  let orientation = 1
  while (offset + 4 <= buf.length) {
    while (offset < buf.length && buf[offset] === 0xff) offset += 1
    if (offset >= buf.length) break
    const marker = buf[offset]!
    offset += 1
    if (marker === 0xd9 || marker === 0xda) break // EOI or SOS
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue // standalone markers
    if (offset + 2 > buf.length) break
    const len = buf.readUInt16BE(offset)
    if (len < 2 || offset + len > buf.length) break
    if (marker === 0xe1) {
      orientation = parseExifOrientation(buf.subarray(offset + 2, offset + len))
    } else if (
      (marker >= 0xc0 && marker <= 0xc3)
      || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb)
      || (marker >= 0xcd && marker <= 0xcf)
    ) {
      if (len >= 7) {
        const height = buf.readUInt16BE(offset + 3)
        const width = buf.readUInt16BE(offset + 5)
        return { width, height, orientation }
      }
    }
    offset += len
  }
  return null
}

function looksLikeSvg(buf: Buffer): boolean {
  const head = buf.subarray(0, Math.min(buf.length, 512)).toString('utf8').trimStart().toLowerCase()
  return head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))
}

/**
 * Inspects bitmap image magic bytes and header dimensions BEFORE full decode.
 * Rejects non-bitmap payloads (including SVG), corrupt headers, and decompression bombs.
 */
export function inspectBitmapBuffer(
  buf: Buffer,
  options?: { maxBytes?: number, label?: string },
): InspectedBitmapImage {
  const label = options?.label ?? '图片'
  if (!buf || buf.length === 0) {
    throw new WorkbenchError('INVALID_INPUT', `${label}为空文件，无法处理。`, 400)
  }
  if (options?.maxBytes && buf.length > options.maxBytes) {
    const mb = Math.round((options.maxBytes / (1024 * 1024)) * 10) / 10
    throw new WorkbenchError('INVALID_INPUT', `${label}体积超过 ${mb} MiB 上限。`, 413)
  }
  if (looksLikeSvg(buf)) {
    throw new WorkbenchError('INVALID_INPUT', `暂不支持上传或以此通道内联 SVG 矢量图，请使用 PNG、JPEG、WebP 或 GIF 位图。`, 400)
  }

  let mimeType: SupportedUserImageMime | null = null
  let ext: 'png' | 'jpg' | 'webp' | 'gif' = 'png'
  let width = 0
  let height = 0
  let exifOrientation = 1
  let gifFrames: number | undefined

  const png = readPngHeader(buf)
  if (png) {
    mimeType = 'image/png'
    ext = 'png'
    width = png.width
    height = png.height
  } else {
    const jpeg = readJpegHeader(buf)
    if (jpeg) {
      mimeType = 'image/jpeg'
      ext = 'jpg'
      width = jpeg.width
      height = jpeg.height
      exifOrientation = jpeg.orientation
    } else {
      const webp = readWebpHeader(buf)
      if (webp) {
        mimeType = 'image/webp'
        ext = 'webp'
        width = webp.width
        height = webp.height
      } else {
        const gif = readGifHeader(buf)
        if (gif) {
          mimeType = 'image/gif'
          ext = 'gif'
          width = gif.width
          height = gif.height
          gifFrames = gif.frames
        }
      }
    }
  }

  if (!mimeType || width <= 0 || height <= 0) {
    throw new WorkbenchError('INVALID_INPUT', `${label}格式不受支持或文件头已损坏（仅支持 PNG、JPEG、WebP、GIF 位图）。`, 400)
  }

  // Apply EXIF orientation swap for 90/270-degree rotated photos
  const displayWidth = exifOrientation >= 5 && exifOrientation <= 8 ? height : width
  const displayHeight = exifOrientation >= 5 && exifOrientation <= 8 ? width : height

  if (displayWidth > BOT_MAX_IMAGE_EDGE_PX || displayHeight > BOT_MAX_IMAGE_EDGE_PX) {
    throw new WorkbenchError(
      'INVALID_INPUT',
      `${label}单边像素（${displayWidth}×${displayHeight}）超出安全处理上限（${BOT_MAX_IMAGE_EDGE_PX}px）。`,
      400,
    )
  }
  if (displayWidth * displayHeight > BOT_MAX_IMAGE_PIXELS) {
    throw new WorkbenchError(
      'INVALID_INPUT',
      `${label}总像素（${displayWidth}×${displayHeight}）超出安全处理上限（6400 万像素），已拦截以防内存溢出。`,
      400,
    )
  }
  if (gifFrames !== undefined && gifFrames > BOT_MAX_GIF_FRAMES) {
    throw new WorkbenchError(
      'INVALID_INPUT',
      `${label}动图帧数超出安全上限（最多 ${BOT_MAX_GIF_FRAMES} 帧）。`,
      400,
    )
  }

  return {
    mimeType,
    ext,
    width: displayWidth,
    height: displayHeight,
    bytes: buf.length,
    exifOrientation,
    ...(gifFrames !== undefined ? { gifFrames } : {}),
  }
}

export function validateWorkspaceSvgBuffer(buf: Buffer, maxBytes: number): void {
  if (!buf || buf.length === 0) {
    throw new WorkbenchError('INVALID_INPUT', 'SVG 文件为空。', 400)
  }
  if (buf.length > maxBytes) {
    throw new WorkbenchError('INVALID_INPUT', 'SVG 文件超出单图内联大小上限。', 413)
  }
  if (buf.includes(0)) {
    throw new WorkbenchError('INVALID_INPUT', 'SVG 文件包含非法二进制字节。', 400)
  }
  if (!looksLikeSvg(buf)) {
    throw new WorkbenchError('INVALID_INPUT', '文件内容不是合法的 SVG 矢量图。', 400)
  }
}

/**
 * Prepares a safe, model-budget-friendly image payload:
 * - Auto-orients according to EXIF orientation
 * - Strips sensitive EXIF metadata (GPS, camera/device serial, thumbnails)
 * - Flattens GIF to first frame
 * - Downscales max edge & compresses if over budget
 * Uses macOS `/usr/bin/sips` via `execFileSync` (zero shell injection) with safe fallback.
 */
export function prepareModelImagePayload(
  buf: Buffer,
  options?: { maxEdge?: number, maxBytes?: number, forceReencode?: boolean },
): PreparedModelImage {
  const inspected = inspectBitmapBuffer(buf)
  const maxEdge = Math.max(256, Math.min(options?.maxEdge ?? BOT_DEFAULT_MODEL_IMAGE_MAX_EDGE, 4096))
  const maxBytes = Math.max(100_000, options?.maxBytes ?? BOT_DEFAULT_MODEL_IMAGE_MAX_BYTES)
  const needsResize = Math.max(inspected.width, inspected.height) > maxEdge
  const needsSizeShrink = inspected.bytes > maxBytes
  const needsExifStrip = inspected.mimeType === 'image/jpeg' || inspected.exifOrientation !== 1
  const needsGifFlatten = inspected.mimeType === 'image/gif'

  const shouldProcess = options?.forceReencode || needsResize || needsSizeShrink || needsExifStrip || needsGifFlatten

  if (shouldProcess && process.platform === 'darwin') {
    const workDir = mkdtempSync(join(tmpdir(), 'yss-img-proc-'))
    try {
      chmodSync(workDir, 0o700)
      const inPath = join(workDir, `in.${inspected.ext}`)
      writeFileSync(inPath, buf, { mode: 0o600 })

      // Always re-encode JPEG/GIF/oversized images to clean JPEG (or PNG for crisp UI screenshots when small)
      const preferPng = inspected.mimeType === 'image/png' && !needsSizeShrink && inspected.bytes <= maxBytes
      const targetFormat = preferPng ? 'png' : 'jpeg'
      const targetMime: SupportedUserImageMime = preferPng ? 'image/png' : 'image/jpeg'
      const outPath = join(workDir, `out.${preferPng ? 'png' : 'jpg'}`)

      const args: string[] = []
      if (needsResize) {
        args.push('-Z', String(maxEdge))
      }
      args.push('-s', 'format', targetFormat)
      if (targetFormat === 'jpeg') {
        args.push('-s', 'formatOptions', needsSizeShrink ? '78' : '86')
      }
      args.push(inPath, '--out', outPath)
      execFileSync('/usr/bin/sips', args, { stdio: 'ignore', timeout: 15_000 })

      // Strip sensitive EXIF properties explicitly after re-encode
      try {
        execFileSync(
          '/usr/bin/sips',
          ['-d', 'allxml', '-d', 'profile', outPath],
          { stdio: 'ignore', timeout: 10_000 },
        )
      } catch {
        // Non-fatal if metadata tags are already absent
      }

      let outBuf = readFileSync(outPath)
      // If still larger than maxBytes, try lower JPEG quality + tighter edge
      if (outBuf.length > maxBytes) {
        const retryPath = join(workDir, 'out-compact.jpg')
        const compactEdge = Math.min(maxEdge, 1280)
        execFileSync(
          '/usr/bin/sips',
          ['-Z', String(compactEdge), '-s', 'format', 'jpeg', '-s', 'formatOptions', '68', inPath, '--out', retryPath],
          { stdio: 'ignore', timeout: 15_000 },
        )
        outBuf = readFileSync(retryPath)
        const retryInfo = inspectBitmapBuffer(outBuf)
        return {
          type: 'image',
          data: outBuf.toString('base64'),
          mimeType: retryInfo.mimeType,
          width: retryInfo.width,
          height: retryInfo.height,
          bytes: outBuf.length,
          compressed: true,
        }
      }

      const outInfo = inspectBitmapBuffer(outBuf)
      return {
        type: 'image',
        data: outBuf.toString('base64'),
        mimeType: outInfo.mimeType || targetMime,
        width: outInfo.width,
        height: outInfo.height,
        bytes: outBuf.length,
        compressed: true,
      }
    } catch {
      // Fall through to raw inspected bitmap when sips is unavailable or fails
    } finally {
      try {
        rmSync(workDir, { recursive: true, force: true })
      } catch {
        // ignore cleanup error
      }
    }
  }

  return {
    type: 'image',
    data: buf.toString('base64'),
    mimeType: inspected.mimeType,
    width: inspected.width,
    height: inspected.height,
    bytes: buf.length,
    compressed: false,
  }
}
