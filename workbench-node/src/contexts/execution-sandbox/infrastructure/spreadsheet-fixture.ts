import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { deflateRawSync, inflateRawSync } from 'node:zlib'

const MAX_INPUT_FILE_BYTES = 16 * 1024 * 1024
const MAX_ZIP_ENTRIES = 256
const MAX_SINGLE_ENTRY_UNCOMPRESSED_BYTES = 20 * 1024 * 1024
const MAX_TOTAL_UNCOMPRESSED_BYTES = 40 * 1024 * 1024
const MAX_WRITE_ROWS = 500
const MAX_WRITE_COLS = 100

// Standard IEEE 802.3 CRC-32 lookup table
const CRC32_TABLE = new Uint32Array(256)
for (let i = 0; i < 256; i += 1) {
  let c = i
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  }
  CRC32_TABLE[i] = c >>> 0
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

interface ZipEntry {
  name: string
  data: Buffer
}

function readZipEntries(archive: Buffer): Map<string, Buffer> {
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
    throw new Error('无效的 XLSX/ZIP 文件：未找到 Central Directory 结束标记。')
  }
  const totalEntries = archive.readUInt16LE(eocdPos + 10)
  const cdOffset = archive.readUInt32LE(eocdPos + 16)
  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error(`XLSX 包内条目过多（${totalEntries} > ${MAX_ZIP_ENTRIES}），已拒绝解析。`)
  }
  const entries = new Map<string, Buffer>()
  let offset = cdOffset
  let totalUncompressed = 0
  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (offset + 46 > archive.length || archive.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error('无效的 XLSX/ZIP Central Directory 结构。')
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
      throw new Error(`XLSX 条目 ${name} 解压体积超出安全上限。`)
    }
    if (localHeaderOffset + 30 > archive.length || archive.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`XLSX 条目 ${name} 的 Local Header 损坏。`)
    }
    const localNameLen = archive.readUInt16LE(localHeaderOffset + 26)
    const localExtraLen = archive.readUInt16LE(localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > archive.length) {
      throw new Error(`XLSX 条目 ${name} 数据越界。`)
    }
    const raw = archive.subarray(dataStart, dataEnd)
    let data: Buffer
    if (method === 0) {
      data = Buffer.from(raw)
    } else if (method === 8) {
      data = inflateRawSync(raw, { maxOutputLength: MAX_SINGLE_ENTRY_UNCOMPRESSED_BYTES })
    } else {
      throw new Error(`不支持的 XLSX 压缩方式（method=${method}）。`)
    }
    totalUncompressed += data.length
    if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES) {
      throw new Error('XLSX 解压总体积超出安全上限，已拒绝解析。')
    }
    entries.set(name, data)
  }
  return entries
}

function buildZipArchive(entries: readonly ZipEntry[]): Buffer {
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
    localHeader.writeUInt16LE(20, 4) // version needed 2.0
    localHeader.writeUInt16LE(0x0800, 6) // UTF-8 filename flag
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

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function encodeXmlText(text: string): string {
  // Strip XML 1.0 illegal control characters except \t, \n, \r
  const safe = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
  return safe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function columnLettersToIndex(letters: string): number {
  let idx = 0
  const upper = letters.toUpperCase()
  for (let i = 0; i < upper.length; i += 1) {
    idx = idx * 26 + (upper.charCodeAt(i) - 64)
  }
  return idx - 1
}

function columnIndexToLetters(index: number): string {
  let n = index + 1
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

function parseXmlAttr(attrs: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)
  const m = re.exec(attrs)
  if (!m) return undefined
  return decodeXmlEntities(m[1] ?? m[2] ?? '')
}

function parseSharedStrings(xml: string): string[] {
  const strings: string[] = []
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g
  let siMatch: RegExpExecArray | null
  while ((siMatch = siRegex.exec(xml)) !== null) {
    const body = siMatch[1] ?? ''
    const parts: string[] = []
    const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g
    let tMatch: RegExpExecArray | null
    while ((tMatch = tRegex.exec(body)) !== null) {
      parts.push(decodeXmlEntities(tMatch[1] ?? ''))
    }
    strings.push(parts.join(''))
  }
  return strings
}

interface WorkbookSheetRef {
  name: string
  path: string
}

function resolveWorkbookSheets(entries: Map<string, Buffer>): WorkbookSheetRef[] {
  const workbookBuf = entries.get('xl/workbook.xml')
  const relsBuf = entries.get('xl/_rels/workbook.xml.rels')
  if (!workbookBuf) {
    const fallback = [...entries.keys()].find(k => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    return fallback ? [{ name: 'Sheet1', path: fallback }] : []
  }

  const relTargetById = new Map<string, string>()
  if (relsBuf) {
    const relXml = relsBuf.toString('utf8')
    const relRegex = /<Relationship\b([^>]*)\/?>/g
    let m: RegExpExecArray | null
    while ((m = relRegex.exec(relXml)) !== null) {
      const attrs = m[1] ?? ''
      const id = parseXmlAttr(attrs, 'Id')
      const target = parseXmlAttr(attrs, 'Target')
      if (id && target) {
        const normalized = target.startsWith('/')
          ? target.slice(1)
          : target.startsWith('xl/')
            ? target
            : `xl/${target.replace(/^\.\//, '')}`
        relTargetById.set(id, normalized)
      }
    }
  }

  const wbXml = workbookBuf.toString('utf8')
  const sheets: WorkbookSheetRef[] = []
  const sheetRegex = /<sheet\b([^>]*)\/?>/g
  let m: RegExpExecArray | null
  let fallbackIdx = 1
  while ((m = sheetRegex.exec(wbXml)) !== null) {
    const attrs = m[1] ?? ''
    const name = parseXmlAttr(attrs, 'name') || `Sheet${fallbackIdx}`
    const rId = parseXmlAttr(attrs, 'r:id') ?? parseXmlAttr(attrs, 'id')
    const target = (rId ? relTargetById.get(rId) : undefined) ?? `xl/worksheets/sheet${fallbackIdx}.xml`
    if (entries.has(target)) {
      sheets.push({ name, path: target })
    }
    fallbackIdx += 1
  }
  return sheets
}

export interface ParsedSpreadsheetRow {
  rowNumber: number
  cells: string[]
}

function parseWorksheetRows(sheetXml: string, sharedStrings: readonly string[]): ParsedSpreadsheetRow[] {
  const rows: ParsedSpreadsheetRow[] = []
  const rowRegex = /<row\b([^>]*)>([\s\S]*?)<\/row>/g
  let rowMatch: RegExpExecArray | null
  let fallbackRowNum = 1
  while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
    const rowAttrs = rowMatch[1] ?? ''
    const rowBody = rowMatch[2] ?? ''
    const rAttr = parseXmlAttr(rowAttrs, 'r')
    const rowNumber = rAttr && /^\d+$/.test(rAttr) ? parseInt(rAttr, 10) : fallbackRowNum
    fallbackRowNum = rowNumber + 1

    const cells: string[] = []
    const cellRegex = /<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g
    let cellMatch: RegExpExecArray | null
    let nextColIdx = 0
    while ((cellMatch = cellRegex.exec(rowBody)) !== null) {
      const cellAttrs = cellMatch[1] ?? ''
      const cellBody = cellMatch[2] ?? ''
      const refAttr = parseXmlAttr(cellAttrs, 'r')
      const colMatch = refAttr ? /^([A-Za-z]+)\d+$/.exec(refAttr) : null
      const colIdx = colMatch ? columnLettersToIndex(colMatch[1]!) : nextColIdx
      nextColIdx = colIdx + 1

      const cellType = parseXmlAttr(cellAttrs, 't') ?? ''
      let value = ''
      if (cellType === 'inlineStr') {
        const parts: string[] = []
        const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g
        let tm: RegExpExecArray | null
        while ((tm = tRegex.exec(cellBody)) !== null) {
          parts.push(decodeXmlEntities(tm[1] ?? ''))
        }
        value = parts.join('')
      } else {
        const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(cellBody)
        const rawV = vMatch ? decodeXmlEntities(vMatch[1] ?? '') : ''
        if (cellType === 's') {
          const idx = parseInt(rawV, 10)
          value = Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx]! : ''
        } else if (cellType === 'b') {
          value = rawV === '1' ? 'TRUE' : 'FALSE'
        } else {
          value = rawV
        }
      }
      while (cells.length < colIdx) cells.push('')
      cells[colIdx] = value
    }
    while (cells.length > 0 && cells[cells.length - 1] === '') cells.pop()
    if (cells.length > 0) {
      rows.push({ rowNumber, cells })
    }
  }
  return rows
}

/** Parse RFC 4180 CSV text into rows of string cells (supports UTF-8 BOM, CRLF/LF, quoted fields). */
export function parseCsvRows(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
      continue
    }
    if (ch === '"' && field.length === 0) {
      inQuotes = true
    } else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else if (ch === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else {
      field += ch
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows.filter(r => r.some(cell => cell.trim().length > 0))
}

function serializeCsvRows(rows: readonly (readonly string[])[]): string {
  const escapeCell = (cell: string): string => {
    if (/[",\r\n]/.test(cell)) {
      return `"${cell.replace(/"/g, '""')}"`
    }
    return cell
  }
  return '\uFEFF' + rows.map(row => row.map(c => escapeCell(String(c ?? ''))).join(',')).join('\r\n') + '\r\n'
}

function buildWorksheetRowXml(rowNumber: number, cells: readonly string[]): string {
  const cellXml = cells
    .slice(0, MAX_WRITE_COLS)
    .map((val, colIdx) => {
      const str = String(val ?? '')
      if (str.length === 0) return ''
      const ref = `${columnIndexToLetters(colIdx)}${rowNumber}`
      const preserveSpace = /^\s|\s$|\n/.test(str) ? ' xml:space="preserve"' : ''
      return `<c r="${ref}" t="inlineStr"><is><t${preserveSpace}>${encodeXmlText(str)}</t></is></c>`
    })
    .filter(Boolean)
    .join('')
  return `<row r="${rowNumber}">${cellXml}</row>`
}

function buildMinimalXlsx(sheetName: string, rows: readonly (readonly string[])[]): Buffer {
  const safeSheetName = sheetName.replace(/[:\\/?*[\]]/g, '_').slice(0, 31) || 'Sheet1'
  const sheetDataRows = rows.map((r, idx) => buildWorksheetRowXml(idx + 1, r)).join('')
  const sheetXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
    + `<sheetData>${sheetDataRows}</sheetData>`
    + `</worksheet>`

  const contentTypes =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
    + `<Default Extension="xml" ContentType="application/xml"/>`
    + `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>`
    + `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    + `</Types>`

  const rootRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>`
    + `</Relationships>`

  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`
    + `<sheets><sheet name="${encodeXmlText(safeSheetName)}" sheetId="1" r:id="rId1"/></sheets>`
    + `</workbook>`

  const workbookRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>`
    + `</Relationships>`

  return buildZipArchive([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rootRels, 'utf8') },
    { name: 'xl/workbook.xml', data: Buffer.from(workbookXml, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(workbookRels, 'utf8') },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.from(sheetXml, 'utf8') },
  ])
}

function patchTemplateWorksheetXml(
  sheetXml: string,
  newRows: readonly (readonly string[])[],
  opts: { mode: 'append' | 'replace_rows'; startRow?: number; existingRows: readonly ParsedSpreadsheetRow[] },
): { xml: string; firstWrittenRow: number; lastWrittenRow: number } {
  const maxExistingRow = opts.existingRows.reduce((max, r) => Math.max(max, r.rowNumber), 0)
  const firstWrittenRow =
    typeof opts.startRow === 'number' && Number.isInteger(opts.startRow) && opts.startRow >= 1
      ? opts.startRow
      : opts.mode === 'replace_rows'
        ? Math.min(maxExistingRow + 1, 2)
        : maxExistingRow + 1

  const insertedXml = newRows.map((cells, idx) => buildWorksheetRowXml(firstWrittenRow + idx, cells)).join('')
  const lastWrittenRow = firstWrittenRow + Math.max(0, newRows.length - 1)

  // Drop existing <row> tags at or after firstWrittenRow when replacing or overlapping
  let patched = sheetXml
  const sheetDataRegex = /<sheetData\b[^>]*>([\s\S]*?)<\/sheetData>|<sheetData\s*\/>/
  const match = sheetDataRegex.exec(patched)
  if (!match) {
    throw new Error('模板工作表 XML 缺少 <sheetData> 节点，无法写入。')
  }
  const existingBody = match[1] ?? ''
  const filteredBody = existingBody.replace(/<row\b([^>]*)>[\s\S]*?<\/row>|<row\b([^>]*)\/>/g, (full, a1, a2) => {
    const rAttr = parseXmlAttr(String(a1 ?? a2 ?? ''), 'r')
    const rNum = rAttr && /^\d+$/.test(rAttr) ? parseInt(rAttr, 10) : -1
    if (opts.mode === 'replace_rows' && rNum >= firstWrittenRow) return ''
    if (rNum >= firstWrittenRow && rNum <= lastWrittenRow) return ''
    return full
  })

  const replacement = `<sheetData>${filteredBody}${insertedXml}</sheetData>`
  patched = patched.slice(0, match.index) + replacement + patched.slice(match.index + match[0].length)
  // Remove stale <dimension .../> so strict readers (Excel / EasyExcel / POI) compute actual bounds dynamically
  patched = patched.replace(/<dimension\b[^>]*\/>/, '')
  return { xml: patched, firstWrittenRow, lastWrittenRow }
}

export interface SpreadsheetInspectResult {
  filePath: string
  format: 'xlsx' | 'csv'
  sheets: string[]
  activeSheet: string
  totalNonEmptyRows: number
  rows: ParsedSpreadsheetRow[]
  summaryText: string
}

/** Detect spreadsheet format from extension or magic bytes (handles extensionless cua-driver UUID download files). */
export function detectSpreadsheetFormat(filePath: string): 'xlsx' | 'csv' | null {
  const ext = extname(filePath).toLowerCase()
  if (ext === '.xlsx') return 'xlsx'
  if (ext === '.csv' || ext === '.tsv') return 'csv'
  try {
    const buf = readFileSync(filePath)
    if (
      buf.length >= 4
      && buf[0] === 0x50
      && buf[1] === 0x4b
      && buf[2] === 0x03
      && buf[3] === 0x04
    ) {
      const entries = readZipEntries(buf)
      if (entries.has('[Content_Types].xml') || entries.has('xl/workbook.xml')) {
        return 'xlsx'
      }
      return null
    }
    const sample = buf.subarray(0, Math.min(buf.length, 4096))
    if (sample.length > 0 && !sample.includes(0x00)) {
      return 'csv'
    }
  } catch {
    return null
  }
  return null
}

export function inspectSpreadsheetFile(
  filePath: string,
  opts?: { sheetName?: string; maxRows?: number },
): SpreadsheetInspectResult {
  const st = statSync(filePath)
  if (!st.isFile()) throw new Error(`目标不是常规文件：${basename(filePath)}`)
  if (st.size > MAX_INPUT_FILE_BYTES) {
    throw new Error(`表格文件过大（${st.size} bytes > ${MAX_INPUT_FILE_BYTES} bytes）。`)
  }
  const ext = extname(filePath).toLowerCase()
  const detectedFormat = detectSpreadsheetFormat(filePath)
  const maxRows = Math.min(100, Math.max(1, opts?.maxRows ?? 20))

  if (detectedFormat === 'csv') {
    const raw = readFileSync(filePath, 'utf8')
    const parsed = parseCsvRows(ext === '.tsv' ? raw.replace(/\t/g, ',') : raw)
    const rows: ParsedSpreadsheetRow[] = parsed.map((cells, idx) => ({ rowNumber: idx + 1, cells }))
    const shown = rows.slice(0, maxRows)
    const lines = [
      `File: ${basename(filePath)} (csv) | rows=${rows.length}`,
      ...shown.map(r => `Row ${r.rowNumber}: ${r.cells.map(c => c.replace(/\s+/g, ' ').trim()).join(' | ')}`),
    ]
    if (rows.length > shown.length) {
      lines.push(`... (仅展示前 ${shown.length} 行，共 ${rows.length} 行)`)
    }
    return {
      filePath,
      format: 'csv',
      sheets: ['CSV'],
      activeSheet: 'CSV',
      totalNonEmptyRows: rows.length,
      rows: shown,
      summaryText: lines.join('\n'),
    }
  }

  if (detectedFormat !== 'xlsx') {
    throw new Error(`暂不支持该表格格式（${ext || '无扩展名/未知二进制'}），仅支持 .xlsx 与 .csv。`)
  }

  const archive = readFileSync(filePath)
  const entries = readZipEntries(archive)
  const sheets = resolveWorkbookSheets(entries)
  if (sheets.length === 0) {
    throw new Error('XLSX 中未找到任何可读取的工作表。')
  }
  const targetSheet =
    (opts?.sheetName ? sheets.find(s => s.name === opts.sheetName) : undefined) ?? sheets[0]!
  const sharedStringsBuf = entries.get('xl/sharedStrings.xml')
  const sharedStrings = sharedStringsBuf ? parseSharedStrings(sharedStringsBuf.toString('utf8')) : []
  const sheetXml = entries.get(targetSheet.path)!.toString('utf8')
  const allRows = parseWorksheetRows(sheetXml, sharedStrings)
  const shown = allRows.slice(0, maxRows)
  const lines = [
    `File: ${basename(filePath)} (xlsx) | sheets=[${sheets.map(s => s.name).join(', ')}] | active="${targetSheet.name}" | rows=${allRows.length}`,
    ...shown.map(r => `Row ${r.rowNumber}: ${r.cells.map(c => c.replace(/\s+/g, ' ').trim()).join(' | ')}`),
  ]
  if (allRows.length > shown.length) {
    lines.push(`... (仅展示前 ${shown.length} 行，共 ${allRows.length} 行)`)
  }
  return {
    filePath,
    format: 'xlsx',
    sheets: sheets.map(s => s.name),
    activeSheet: targetSheet.name,
    totalNonEmptyRows: allRows.length,
    rows: shown,
    summaryText: lines.join('\n'),
  }
}

export interface SpreadsheetWriteRequest {
  outputDir: string
  outputName: string
  templatePath?: string
  sheetName?: string
  headers?: readonly string[]
  rowsCsv?: string
  startRow?: number
  mode?: 'append' | 'replace_rows'
}

export interface SpreadsheetWriteResult {
  outputPath: string
  format: 'xlsx' | 'csv'
  activeSheet: string
  writtenRows: number
  firstWrittenRow: number
  lastWrittenRow: number
  bytes: number
}

export function sanitizeSpreadsheetOutputName(rawName: string, fallbackExt: '.xlsx' | '.csv'): string {
  const base = basename(String(rawName ?? '').trim()).replace(/[^\w.\-\u4e00-\u9fff]+/g, '_')
  const stripped = base.replace(/^\.+/, '') || `fixture${fallbackExt}`
  const ext = extname(stripped).toLowerCase()
  if (ext === '.xlsx' || ext === '.csv') return stripped
  return `${stripped}${fallbackExt}`
}

export function writeSpreadsheetFixture(req: SpreadsheetWriteRequest): SpreadsheetWriteResult {
  const templateFormat = req.templatePath && existsSync(req.templatePath) ? detectSpreadsheetFormat(req.templatePath) : null
  const fallbackExt: '.xlsx' | '.csv' = templateFormat === 'csv' ? '.csv' : '.xlsx'
  const safeName = sanitizeSpreadsheetOutputName(req.outputName, fallbackExt)
  const outExt = extname(safeName).toLowerCase() as '.xlsx' | '.csv'

  const parsedRows = req.rowsCsv ? parseCsvRows(req.rowsCsv) : []
  if (parsedRows.length > MAX_WRITE_ROWS) {
    throw new Error(`单次写入行数过多（${parsedRows.length} > ${MAX_WRITE_ROWS}）。`)
  }

  mkdirSync(req.outputDir, { recursive: true, mode: 0o700 })
  const outputPath = join(req.outputDir, safeName)

  if (req.templatePath) {
    if (!existsSync(req.templatePath)) {
      throw new Error(`模板文件不存在：${req.templatePath}`)
    }
    if (!templateFormat) {
      throw new Error(`无法识别源模板表格格式：${basename(req.templatePath)}（仅支持 .xlsx 与 .csv）。`)
    }
    const mode = req.mode ?? 'append'
    if (templateFormat === 'csv' && outExt === '.csv') {
      const existing = parseCsvRows(readFileSync(req.templatePath, 'utf8'))
      const startIdx =
        typeof req.startRow === 'number' && Number.isInteger(req.startRow) && req.startRow >= 1
          ? req.startRow - 1
          : mode === 'replace_rows'
            ? Math.min(existing.length, 1)
            : existing.length
      const merged = [...existing.slice(0, startIdx), ...parsedRows]
      const content = serializeCsvRows(merged)
      writeFileSync(outputPath, content, { mode: 0o600 })
      const bytes = Buffer.byteLength(content, 'utf8')
      return {
        outputPath,
        format: 'csv',
        activeSheet: 'CSV',
        writtenRows: parsedRows.length,
        firstWrittenRow: startIdx + 1,
        lastWrittenRow: startIdx + parsedRows.length,
        bytes,
      }
    }

    if (templateFormat === 'xlsx' && outExt === '.xlsx') {
      const archive = readFileSync(req.templatePath)
      const entries = readZipEntries(archive)
      const sheets = resolveWorkbookSheets(entries)
      if (sheets.length === 0) throw new Error('模板 XLSX 中未找到可写入的工作表。')
      const targetSheet =
        (req.sheetName ? sheets.find(s => s.name === req.sheetName) : undefined) ?? sheets[0]!
      const sharedStringsBuf = entries.get('xl/sharedStrings.xml')
      const sharedStrings = sharedStringsBuf ? parseSharedStrings(sharedStringsBuf.toString('utf8')) : []
      const sheetXml = entries.get(targetSheet.path)!.toString('utf8')
      const existingRows = parseWorksheetRows(sheetXml, sharedStrings)
      const patched = patchTemplateWorksheetXml(sheetXml, parsedRows, {
        mode,
        startRow: req.startRow,
        existingRows,
      })
      entries.set(targetSheet.path, Buffer.from(patched.xml, 'utf8'))
      const outZip = buildZipArchive([...entries.entries()].map(([name, data]) => ({ name, data })))
      writeFileSync(outputPath, outZip, { mode: 0o600 })
      return {
        outputPath,
        format: 'xlsx',
        activeSheet: targetSheet.name,
        writtenRows: parsedRows.length,
        firstWrittenRow: patched.firstWrittenRow,
        lastWrittenRow: patched.lastWrittenRow,
        bytes: outZip.length,
      }
    }

    throw new Error(`模板格式（.${templateFormat}）与输出扩展名（${outExt}）不一致，请保持一致（.xlsx 对应 .xlsx，.csv 对应 .csv）。`)
  }

  // Create from scratch
  const allRows: string[][] = []
  if (req.headers && req.headers.length > 0) {
    allRows.push(req.headers.map(h => String(h ?? '')))
  }
  for (const r of parsedRows) allRows.push(r)
  if (allRows.length === 0) {
    throw new Error('未提供 template_path 时，必须提供 headers 或 rows_csv 至少一行内容。')
  }

  if (outExt === '.csv') {
    const content = serializeCsvRows(allRows)
    writeFileSync(outputPath, content, { mode: 0o600 })
    return {
      outputPath,
      format: 'csv',
      activeSheet: 'CSV',
      writtenRows: allRows.length,
      firstWrittenRow: 1,
      lastWrittenRow: allRows.length,
      bytes: Buffer.byteLength(content, 'utf8'),
    }
  }

  const sheetName = req.sheetName?.trim() || 'Sheet1'
  const outZip = buildMinimalXlsx(sheetName, allRows)
  writeFileSync(outputPath, outZip, { mode: 0o600 })
  return {
    outputPath,
    format: 'xlsx',
    activeSheet: sheetName,
    writtenRows: allRows.length,
    firstWrittenRow: 1,
    lastWrittenRow: allRows.length,
    bytes: outZip.length,
  }
}
