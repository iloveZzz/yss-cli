import { deflateRawSync, inflateRawSync } from 'node:zlib'

export const MAX_OOXML_INPUT_BYTES = 20 * 1024 * 1024
export const MAX_ZIP_ENTRIES = 512
export const MAX_SINGLE_ENTRY_UNCOMPRESSED_BYTES = 24 * 1024 * 1024
export const MAX_TOTAL_UNCOMPRESSED_BYTES = 48 * 1024 * 1024

// Standard IEEE 802.3 CRC-32 lookup table
const CRC32_TABLE = new Uint32Array(256)
for (let i = 0; i < 256; i += 1) {
  let c = i
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  }
  CRC32_TABLE[i] = c >>> 0
}

export function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

export interface ZipEntry {
  name: string
  data: Buffer
}

export function isZipBuffer(buf: Buffer): boolean {
  return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04
}

export function readZipEntries(archive: Buffer): Map<string, Buffer> {
  // Locate End of Central Directory (EOCD) signature 0x06054b50 from end
  const minEocdPos = Math.max(0, archive.length - 65557)
  let eocdPos = -1
  for (let i = archive.length - 22; i >= minEocdPos; i -= 1) {
    if (
      archive[i] === 0x50
      && archive[i + 1] === 0x4b
      && archive[i + 2] === 0x05
      && archive[i + 3] === 0x06
    ) {
      eocdPos = i
      break
    }
  }
  if (eocdPos < 0) {
    throw new Error('无效的 OOXML/ZIP 文件：未找到 Central Directory 结束标记。')
  }
  const totalEntries = archive.readUInt16LE(eocdPos + 10)
  const cdOffset = archive.readUInt32LE(eocdPos + 16)
  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error(`OOXML 包内条目过多（${totalEntries} > ${MAX_ZIP_ENTRIES}），已拒绝解析。`)
  }
  const entries = new Map<string, Buffer>()
  let offset = cdOffset
  let totalUncompressed = 0
  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (offset + 46 > archive.length || archive.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error('无效的 OOXML/ZIP Central Directory 结构。')
    }
    const method = archive.readUInt16LE(offset + 10)
    const compressedSize = archive.readUInt32LE(offset + 20)
    const uncompressedSize = archive.readUInt32LE(offset + 24)
    const nameLen = archive.readUInt16LE(offset + 28)
    const extraLen = archive.readUInt16LE(offset + 30)
    const commentLen = archive.readUInt16LE(offset + 32)
    const localHeaderOffset = archive.readUInt32LE(offset + 42)
    const name = archive.subarray(offset + 46, offset + 46 + nameLen).toString('utf8')
    offset += 46 + nameLen + extraLen + commentLen

    if (name.endsWith('/')) continue
    if (uncompressedSize > MAX_SINGLE_ENTRY_UNCOMPRESSED_BYTES) {
      throw new Error(`OOXML 条目 ${name} 解压体积超出安全上限。`)
    }
    if (localHeaderOffset + 30 > archive.length || archive.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`OOXML 条目 ${name} 的 Local Header 损坏。`)
    }
    const localNameLen = archive.readUInt16LE(localHeaderOffset + 26)
    const localExtraLen = archive.readUInt16LE(localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > archive.length) {
      throw new Error(`OOXML 条目 ${name} 数据越界。`)
    }
    const raw = archive.subarray(dataStart, dataEnd)
    let data: Buffer
    if (method === 0) {
      data = Buffer.from(raw)
    } else if (method === 8) {
      data = inflateRawSync(raw, { maxOutputLength: MAX_SINGLE_ENTRY_UNCOMPRESSED_BYTES })
    } else {
      throw new Error(`不支持的 OOXML 压缩方式（method=${method}）。`)
    }
    totalUncompressed += data.length
    if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES) {
      throw new Error('OOXML 解压总体积超出安全上限，已拒绝解析。')
    }
    entries.set(name, data)
  }
  return entries
}

export function buildZipArchive(entries: readonly ZipEntry[]): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let localOffset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const crc = crc32(entry.data)
    const compressed = deflateRawSync(entry.data)
    const useDeflate = compressed.length < entry.data.length
    const method = useDeflate ? 8 : 0
    const payload = useDeflate ? compressed : entry.data

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4)
    localHeader.writeUInt16LE(0x0800, 6)
    localHeader.writeUInt16LE(method, 8)
    localHeader.writeUInt16LE(0, 10)
    localHeader.writeUInt16LE(0, 12)
    localHeader.writeUInt32LE(crc, 14)
    localHeader.writeUInt32LE(payload.length, 18)
    localHeader.writeUInt32LE(entry.data.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28)

    localParts.push(localHeader, nameBuf, payload)

    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0)
    centralHeader.writeUInt16LE(20, 4)
    centralHeader.writeUInt16LE(20, 6)
    centralHeader.writeUInt16LE(0x0800, 8)
    centralHeader.writeUInt16LE(method, 10)
    centralHeader.writeUInt16LE(0, 12)
    centralHeader.writeUInt16LE(0, 14)
    centralHeader.writeUInt32LE(crc, 16)
    centralHeader.writeUInt32LE(payload.length, 20)
    centralHeader.writeUInt32LE(entry.data.length, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30)
    centralHeader.writeUInt16LE(0, 32)
    centralHeader.writeUInt16LE(0, 34)
    centralHeader.writeUInt16LE(0, 36)
    centralHeader.writeUInt32LE(0, 38)
    centralHeader.writeUInt32LE(localOffset, 42)

    centralParts.push(centralHeader, nameBuf)
    localOffset += localHeader.length + nameBuf.length + payload.length
  }

  const centralDir = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralDir.length, 12)
  eocd.writeUInt32LE(localOffset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, centralDir, eocd])
}

export function decodeXmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

export function encodeXmlText(text: string): string {
  const safe = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
  return safe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export function parseXmlAttr(attrs: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)
  const m = re.exec(attrs)
  if (!m) return undefined
  return decodeXmlEntities(m[1] ?? m[2] ?? '')
}
