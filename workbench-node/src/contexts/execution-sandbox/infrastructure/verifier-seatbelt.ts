import { homedir } from 'node:os'
import { join } from 'node:path'
import { canonicalExistingPath } from './verifier-paths.js'

/** Build a macOS deny-default Seatbelt SBPL policy with dual credential isolation and zero outbound network. */
export function buildVerifierSeatbeltPolicy(params: {
  managedTrial?: boolean
  worktreeReal: string
  candidateProjectReal?: string
  ephemeralHomeReal: string
  ephemeralTmpReal: string
  mainCheckoutReal: string
  commonGitDirReal: string
  readOnlyCacheDirs: readonly string[]
  runtimeToolDirs: readonly string[]
}): { policy: string, defines: string[] } {
  const homeReal = canonicalExistingPath(homedir())
  const writableRoot = params.candidateProjectReal ?? params.worktreeReal
  const defines: string[] = [
    '-D', `WORKTREE=${writableRoot}`,
    '-D', `WORKTREE_GIT_POINTER=${join(params.worktreeReal, '.git')}`,
    '-D', `EPHEMERAL_HOME=${params.ephemeralHomeReal}`,
    '-D', `EPHEMERAL_TMP=${params.ephemeralTmpReal}`,
    '-D', `MAIN_CHECKOUT=${params.mainCheckoutReal}`,
    '-D', `COMMON_GIT_DIR=${params.commonGitDirReal}`,
    '-D', `HOST_SSH=${join(homeReal, '.ssh')}`,
    '-D', `HOST_KEYCHAINS=${join(homeReal, 'Library', 'Keychains')}`,
    '-D', `HOST_APP_SUPPORT=${join(homeReal, 'Library', 'Application Support')}`,
    '-D', `HOST_AWS=${join(homeReal, '.aws')}`,
    '-D', `HOST_GNUPG=${join(homeReal, '.gnupg')}`,
    '-D', `HOST_CONFIG=${join(homeReal, '.config')}`,
    '-D', `HOST_DOCKER=${join(homeReal, '.docker')}`,
    '-D', `HOST_KUBE=${join(homeReal, '.kube')}`,
    '-D', `HOST_PI=${join(homeReal, '.pi')}`,
    '-D', `HOST_NPMRC=${join(homeReal, '.npmrc')}`,
    '-D', `HOST_PYPIRC=${join(homeReal, '.pypirc')}`,
    '-D', `HOST_NETRC=${join(homeReal, '.netrc')}`,
    '-D', `HOST_GITCONFIG=${join(homeReal, '.gitconfig')}`,
    '-D', `HOST_GIT_CREDENTIALS=${join(homeReal, '.git-credentials')}`,
    '-D', `HOST_M2_SETTINGS=${join(homeReal, '.m2', 'settings.xml')}`,
    '-D', `HOST_M2_SECURITY=${join(homeReal, '.m2', 'settings-security.xml')}`,
    '-D', `HOST_GRADLE_PROPS=${join(homeReal, '.gradle', 'gradle.properties')}`,
    '-D', `HOST_CARGO_CREDS=${join(homeReal, '.cargo', 'credentials.toml')}`,
    '-D', `HOST_CARGO_CREDS_LEGACY=${join(homeReal, '.cargo', 'credentials')}`,
  ]

  const extraReadRules: string[] = []
  const extraExecRules: string[] = []
  params.runtimeToolDirs.forEach((dir, idx) => {
    const key = `TOOL_${idx}`
    defines.push('-D', `${key}=${dir}`)
    extraReadRules.push(`  (subpath (param "${key}"))`)
    extraExecRules.push(`  (subpath (param "${key}"))`)
  })
  params.readOnlyCacheDirs.forEach((dir, idx) => {
    const key = `CACHE_${idx}`
    defines.push('-D', `${key}=${dir}`)
    extraReadRules.push(`  (subpath (param "${key}"))`)
  })

  const policy = [
    '(version 1)',
    '(deny default)',
    '(import "system.sb")',
    '(allow process-fork process-exec*)',
    '(allow signal (target same-sandbox))',
    '(allow sysctl-read)',
    '(allow file-read-metadata)',
    '(allow mach-lookup)',
    '(deny mach-lookup',
    '  (global-name "com.apple.SecurityServer")',
    '  (global-name "com.apple.securityd.xpc")',
    '  (global-name "com.apple.security.agent")',
    '  (global-name "com.apple.secd")',
    '  (global-name "com.apple.ocspd")',
    '  (global-name-prefix "com.apple.security."))',
    '(deny network*)',
    '(allow file-read*',
    '  (subpath "/usr")',
    '  (subpath "/bin")',
    '  (subpath "/System")',
    '  (subpath "/Library/Apple")',
    '  (subpath "/Library/Frameworks")',
    '  (subpath "/opt/homebrew")',
    '  (subpath "/usr/local")',
    '  (subpath "/private/var/db")',
    '  (literal "/dev/null")',
    '  (literal "/dev/urandom")',
    '  (literal "/dev/random")',
    '  (literal "/dev/tty")',
    ...extraReadRules,
    ')',
    '(allow file-read* file-write* (subpath (param "WORKTREE")))',
    '(allow file-read* file-write* (subpath (param "EPHEMERAL_HOME")))',
    '(allow file-read* file-write* (subpath (param "EPHEMERAL_TMP")))',
    '(allow file-write-data (literal "/dev/null"))',
    '(deny file-link)',
    '(allow file-link file-map-executable (subpath (param "EPHEMERAL_TMP")))',
    '(allow file-map-executable',
    '  (subpath "/usr")',
    '  (subpath "/bin")',
    '  (subpath "/System")',
    '  (subpath "/opt/homebrew")',
    '  (subpath "/usr/local")',
    '  (subpath (param "WORKTREE"))',
    ...extraExecRules,
    ')',
    // Explicit hard denies placed last so they win over any broader subpath allow.
    '(deny file-read* file-write*',
    '  (literal (param "WORKTREE_GIT_POINTER"))',
    '  (subpath (param "WORKTREE_GIT_POINTER"))',
    '  (subpath (param "MAIN_CHECKOUT"))',
    '  (subpath (param "COMMON_GIT_DIR"))',
    '  (subpath (param "HOST_SSH"))',
    '  (subpath (param "HOST_KEYCHAINS"))',
    // A desktop trial may itself live in Application Support. Only its already
    // authorized project subtree is exempt. The Git pointer and main checkout
    // remain separate hard denies, as do all other application data.
    params.managedTrial
      ? '  (require-all (subpath (param "HOST_APP_SUPPORT")) (require-not (subpath (param "WORKTREE"))))'
      : '  (subpath (param "HOST_APP_SUPPORT"))',
    '  (subpath "/Library/Keychains")',
    '  (subpath (param "HOST_AWS"))',
    '  (subpath (param "HOST_GNUPG"))',
    '  (subpath (param "HOST_CONFIG"))',
    '  (subpath (param "HOST_DOCKER"))',
    '  (subpath (param "HOST_KUBE"))',
    '  (subpath (param "HOST_PI"))',
    '  (literal (param "HOST_NPMRC"))',
    '  (literal (param "HOST_PYPIRC"))',
    '  (literal (param "HOST_NETRC"))',
    '  (literal (param "HOST_GITCONFIG"))',
    '  (literal (param "HOST_GIT_CREDENTIALS"))',
    '  (literal (param "HOST_M2_SETTINGS"))',
    '  (literal (param "HOST_M2_SECURITY"))',
    '  (literal (param "HOST_GRADLE_PROPS"))',
    '  (literal (param "HOST_CARGO_CREDS"))',
    '  (literal (param "HOST_CARGO_CREDS_LEGACY"))',
    '  (regex #".*/\\.env($|\\..*)$")',
    '  (regex #".*/\\.npmrc$")',
    '  (regex #".*/\\.pypirc$")',
    '  (regex #".*/\\.netrc$")',
    '  (regex #".*/settings\\.xml$")',
    '  (regex #".*/settings-security\\.xml$")',
    '  (regex #".*/gradle\\.properties$")',
    '  (regex #".*/credentials\\.toml$")',
    '  (regex #".*/\\.cargo/credentials$")',
    '  (regex #".*/\\.git-credentials$")',
    ')',
  ].join('\n')

  return { policy, defines }
}
