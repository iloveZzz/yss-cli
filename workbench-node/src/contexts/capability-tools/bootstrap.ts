import { z } from 'zod'
import { ArtifactStore } from './application/artifact-store.js'
import {
  inspectSpreadsheetFile,
  inspectWordDocument,
  writeSpreadsheetFixture,
  writeWordDocument,
} from './application/document-tools.js'
import { ToolRegistry } from './application/tool-registry.js'

export interface CapabilityToolsContextDeps {
  readonly dataDir: string
}

const wordInspectArgsSchema = z.object({
  filePath: z.string().min(1),
  maxChars: z.number().int().positive().optional(),
  includeHeadersFooters: z.boolean().optional(),
  includeComments: z.boolean().optional(),
})

const wordWriteArgsSchema = z.object({
  outputPath: z.string().min(1),
  templatePath: z.string().min(1).optional(),
  replacements: z.record(z.string(), z.string()).optional(),
  contentMarkdown: z.string().optional(),
  appendMarkdown: z.string().optional(),
  title: z.string().optional(),
})

const spreadsheetInspectArgsSchema = z.object({
  filePath: z.string().min(1),
  sheetName: z.string().optional(),
  maxRows: z.number().int().positive().optional(),
})

const spreadsheetWriteArgsSchema = z.object({
  outputDir: z.string().min(1),
  outputName: z.string().min(1),
  templatePath: z.string().min(1).optional(),
  sheetName: z.string().optional(),
  headers: z.array(z.string()).optional(),
  rowsCsv: z.string().optional(),
  startRow: z.number().int().positive().optional(),
  mode: z.enum(['append', 'replace_rows']).optional(),
})

function registerBuiltInDocumentTools(toolRegistry: ToolRegistry): void {
  toolRegistry.register({
    name: 'word_inspect',
    namespace: 'document',
    description: 'Inspect an OOXML Word (.docx) document as Markdown.',
    riskTier: 'readonly',
    inputSchema: wordInspectArgsSchema,
    extractTargetPaths: args => [args.filePath],
    execute: args => inspectWordDocument(args.filePath, {
      maxChars: args.maxChars,
      includeHeadersFooters: args.includeHeadersFooters,
      includeComments: args.includeComments,
    }),
  })

  toolRegistry.register({
    name: 'word_write',
    namespace: 'document',
    description: 'Create or update an OOXML Word (.docx) document from Markdown or template.',
    riskTier: 'document_io',
    inputSchema: wordWriteArgsSchema,
    extractTargetPaths: args => [args.outputPath, ...(args.templatePath ? [args.templatePath] : [])],
    execute: args => writeWordDocument(args),
  })

  toolRegistry.register({
    name: 'spreadsheet_inspect',
    namespace: 'document',
    description: 'Inspect an Excel (.xlsx) or CSV/TSV spreadsheet.',
    riskTier: 'readonly',
    inputSchema: spreadsheetInspectArgsSchema,
    extractTargetPaths: args => [args.filePath],
    execute: args => inspectSpreadsheetFile(args.filePath, {
      sheetName: args.sheetName,
      maxRows: args.maxRows,
    }),
  })

  toolRegistry.register({
    name: 'spreadsheet_write',
    namespace: 'document',
    description: 'Generate or append rows to an Excel (.xlsx) or CSV fixture.',
    riskTier: 'document_io',
    inputSchema: spreadsheetWriteArgsSchema,
    extractTargetPaths: args => [args.outputDir, ...(args.templatePath ? [args.templatePath] : [])],
    execute: args => writeSpreadsheetFixture(args),
  })
}

export function createCapabilityToolsContext(deps: CapabilityToolsContextDeps) {
  const artifactStore = new ArtifactStore(deps.dataDir)
  const toolRegistry = new ToolRegistry()
  registerBuiltInDocumentTools(toolRegistry)
  return {
    artifactStore,
    chatMedia: artifactStore.chatMedia,
    guiMedia: artifactStore.guiMedia,
    toolRegistry,
  }
}
