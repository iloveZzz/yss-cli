import { basename, dirname } from 'node:path'
import { z } from 'zod'
import type {
  PreparationInput,
  PreparationTarget,
} from '../../../../protocol/contracts/bot-project-preparation.js'
import { directoryPin, directoryState, rejectHome } from './channel-home-files.js'
import type { ProjectEngine } from './project-inspection.js'

const productText = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .refine(
    (value) => !/[\x00-\x1f\x7f]|__YSS_|(?:^|\s)(?:\/|[a-z]:\\)|:\/\/[^/]*@/i.test(value),
    '产品资料不能包含控制字符、私人路径或凭据',
  )
export const productFields = {
  projectKey: z
    .string()
    .trim()
    .regex(/^[\p{L}\p{N}_.-]{1,96}$/u)
    .optional(),
  businessDomain: productText.optional(),
  teamSize: productText.optional(),
  productScope: productText.optional(),
  projectVersion: z
    .string()
    .trim()
    .regex(/^[\w][\w.-]{0,79}$/)
    .optional(),
  verify: z.enum(['build', 'start']).optional(),
  fillMissing: z.boolean().optional(),
  localBinding: z.boolean().optional(),
}
const recipeSchema = z.object({
  defaultRecipeId: z.string(),
  platforms: z.array(
    z.object({
      id: z.string(),
      springBootVersion: z.string(),
      javaVersion: z.number(),
      recipes: z.array(
        z.object({
          id: z.string(),
          parent: z.object({ group_id: z.string(), artifact_id: z.string(), version: z.string() }),
          bom: z.object({ version: z.string() }),
        }),
      ),
    }),
  ),
})

export async function generationRequest(
  input: PreparationInput,
  target: PreparationTarget,
  root: string,
  engine: ProjectEngine,
  signal: AbortSignal,
) {
  const { role, kind } = target
  if (kind === 'reuse') return { operation: 'attach' as const, root, profile: role, installation: 'skills' }
  const home =
    input.scenarioId === 'channel-rnd-delivery' &&
    input.targets.find((t) => t.role === 'spec' && t.kind !== 'git')
  const product = home && input.projectKey
  if (
    (role === 'backend' && input.backend && input.backend !== 'none') ||
    (role === 'frontend' && input.frontendVue)
  ) {
    const catalog = (await engine.catalog(signal)).scaffold as Record<string, unknown>
    if (
      role === 'backend' &&
      input.backend === 'ddd7' &&
      !(Array.isArray(catalog?.architectures) && catalog.architectures.includes('ddd7'))
    )
      rejectHome('当前 CLI 不支持七模块 DDD，请升级，或明确选择六模块 DDD 或 MVC 后重新预览。')
    const intoEmpty = !!directoryPin(root)
    if (intoEmpty && !catalog?.intoEmpty)
      rejectHome('当前 CLI 不支持原地生成。请升级、改用不存在的新目录或仅安装工程资源。')
    const output = {
      root: dirname(root),
      ...(home && catalog.productHome ? { variables: { projectName: input.name, homeId: home.entryId,
        ...(input.layout === 'product' && dirname(home.root) === dirname(root) ? { siblingHome: 'true' } : {}) } } : {}),
      ...(intoEmpty ? { intoEmpty } : {}),
    }
    if (role === 'frontend')
      return { ...output, operation: 'scaffoldFrontend' as const, projectName: basename(root) }
    const { platforms, defaultRecipeId } = recipeSchema.parse(catalog)
    const recipe = platforms
      .flatMap((p) => p.recipes.map((r) => ({ p, r })))
      .find((v) => v.r.id === (input.recipeId || defaultRecipeId))
    if (!recipe) rejectHome('Java 配方已变化，请重新选择。')
    const { p, r } = recipe
    return {
      ...output,
      operation:
        input.backend === 'ddd7'
          ? ('scaffoldDdd7' as const)
          : input.backend === 'ddd'
            ? ('scaffoldDdd' as const)
            : ('scaffoldMvc' as const),
      backend: {
        projectName: basename(root),
        basePackage: input.basePackage,
        groupId: input.groupId,
        projectVersion: input.projectVersion ?? '1.0.0-SNAPSHOT',
        platformProfile: p.id,
        springBootVersion: p.springBootVersion,
        javaVersion: p.javaVersion,
        parentGroupId: r.parent.group_id,
        parentArtifactId: r.parent.artifact_id,
        parentVersion: r.parent.version,
        yssComponentsVersion: r.bom.version,
      },
    }
  }
  const state = directoryState(root)
  const variables: Record<string, string> = {}
  if (product && role === 'spec') {
    const catalog = (await engine.catalog(signal)).scaffold as Record<string, unknown>
    if (!catalog.productHome) rejectHome('当前 CLI 缺少产品身份与 Wiki 初始化能力，请升级 CLI 后重新预览。')
    if (input.layout === 'product') variables.productLayout = 'true'
    variables.projectKey = product
    variables.projectName = input.name
    for (const key of ['businessDomain', 'teamSize', 'productScope'] as const) {
      if (input[key]) variables[key] = input[key]
    }
  }
  if (home && input.layout === 'product' && (role === 'backend' || role === 'frontend')) {
    variables.productName = input.name
    variables.homeId = home.entryId
    if (dirname(home.root) === dirname(root)) variables.siblingHome = 'true'
  }
  return {
    variables,
    operation:
      state.hasGit || state.directory === 'metadata' || state.directory === 'populated'
        ? ('attach' as const)
        : ('init' as const),
    root,
    profile: role,
    installation: 'project',
  }
}
