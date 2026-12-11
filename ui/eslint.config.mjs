import pluginVue from 'eslint-plugin-vue'
import { withVueTs, vueTsConfigs } from '@vue/eslint-config-typescript'

const testFileIgnores = [
  '**/*.{test,spec}.{ts,tsx,js,mjs}',
  'src/**/__tests__/**',
  'src/tests/**',
]

const nonViewImportRestrictions = [
  {
    // Block alias imports (@/views/**) and relative imports traversing into views/
    // (including ./views/..., ../views/..., ./../views/..., and ../../src/views/...).
    regex: '^(?:@/views(?:/|$)|(?:\\.\\.?/)+(?:src/)?views(?:/|$))',
    message:
      '禁止非路由/测试入口导入 views/（页面内私有引用请使用相对路径；跨页复用请下沉至共享层或 Tier 2 的 features/、domains/）。',
  },
]

const crossViewRootRestrictions = [
  {
    // View root files: block 1-level and 2-level cross-view relative imports into another page's
    // private dirs or entry, excluding "."/".." segments so nested intra-page imports remain allowed.
    regex:
      '^(?:\\./)*\\.\\./(?:\\.\\./)?[^./][^/]*/(?:(?:components|hooks|schemas)(?:/|$)|index\\.vue(?:[?#]|$))',
    message:
      '禁止跨视图直接导入另一页面的私有目录或入口；请提取到共享层或按 Tier 2 规范下沉至 src/features/、src/domains/。',
  },
]

const crossViewPrivateSubdirRestrictions = [
  {
    // Inside a page's components/hooks/schemas directories, 1-level "../" stays within the same page;
    // block 2-level "../../<OtherPage>/..." cross-view escapes.
    regex:
      '^(?:\\./)*\\.\\./\\.\\./[^./][^/]*/(?:(?:components|hooks|schemas)(?:/|$)|index\\.vue(?:[?#]|$))',
    message:
      '禁止跨视图直接导入另一页面的私有目录或入口；请提取到共享层或按 Tier 2 规范下沉至 src/features/、src/domains/。',
  },
]

const publicApiDeepImportRestrictions = [
  {
    // Enforce Tier 2 Public API: external callers must import via @/domains/<name> or @/features/<name>.
    regex: '^@/(?:domains|features)/[^/]+/.+',
    message:
      '禁止绕过 Public API 深导 domains/ 或 features/ 内部文件；请通过 @/domains/<name> 或 @/features/<name> 根入口导入。',
  },
]

export default withVueTs(
  { ignores: ['dist/**', 'dist-terminal/**', 'node_modules/**', '.agents/**', '.claude/**', '.workbuddy/**'] },
  pluginVue.configs['flat/essential'],
  vueTsConfigs.recommended,
  {
    // Keep page entry filenames and vendored component names.
    files: ['src/views/**/index.vue', 'src/components/ui/**/*.vue'],
    rules: { 'vue/multi-word-component-names': 'off' },
  },
  {
    // Level 1 zero-dependency boundary guard + Tier 2 Public API enforcement (static imports & re-exports).
    // Known blind spots: 3+ level cross-group relative escapes, deeply nested intra-page subdirs,
    // intermediate ".././" or URL-encoded specifiers, dynamic imports (including literal import('...'),
    // variable imports, and import.meta.glob), and symlinks.
    files: ['src/**/*.{ts,tsx,js,mjs,vue}'],
    ignores: ['src/App.vue', 'src/router/**', 'src/router.{ts,js,mjs}', ...testFileIgnores],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [...nonViewImportRestrictions, ...publicApiDeepImportRestrictions] },
      ],
    },
  },
  {
    // View root files: enforce alias/views bans, Public API, and 1-2 level cross-view relative bans.
    files: ['src/views/**/*.{ts,tsx,js,mjs,vue}'],
    ignores: ['src/views/**/{components,hooks,schemas}/**', ...testFileIgnores],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            ...nonViewImportRestrictions,
            ...publicApiDeepImportRestrictions,
            ...crossViewRootRestrictions,
          ],
        },
      ],
    },
  },
  {
    // Page private subdirs (components/hooks/schemas): allow 1-level intra-page sibling dirs
    // while blocking alias/views bans, Public API bypasses, and 2-level cross-view escapes.
    files: ['src/views/**/{components,hooks,schemas}/**/*.{ts,tsx,js,mjs,vue}'],
    ignores: testFileIgnores,
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            ...nonViewImportRestrictions,
            ...publicApiDeepImportRestrictions,
            ...crossViewPrivateSubdirRestrictions,
          ],
        },
      ],
    },
  },
  {
    // Domains layer must remain pure TypeScript with zero Vue UI/features/stores dependencies.
    files: ['src/domains/**/*.{ts,tsx,js,mjs}'],
    ignores: testFileIgnores,
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            ...nonViewImportRestrictions,
            ...publicApiDeepImportRestrictions,
            {
              regex: '^@/(?:features|stores)(?:/|$)',
              message: 'domains/ 核心业务域层严禁反向依赖 features/ 或 stores/。',
            },
          ],
        },
      ],
    },
  },
)
