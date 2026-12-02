import { computed, onScopeDispose, reactive, shallowRef, watch, type Ref } from 'vue'
import { getProjectGitRemotes, type ExternalLink, type ProjectGitRemotes } from '@/services/workbench-engineering'

type RemoteTarget = Pick<ExternalLink, 'provider' | 'host' | 'project'>
const publicHosts = { github: 'github.com', gitlab: 'gitlab.com' }
const defaultTarget: RemoteTarget = { provider: 'github', host: publicHosts.github, project: '' }

export function useExternalRemotes(
  projectId: Readonly<Ref<string | undefined>>,
  rootPath: Readonly<Ref<string | undefined>>,
  active: () => boolean
) {
  const target = reactive({ ...defaultTarget })
  const remotes = shallowRef<ProjectGitRemotes>()
  const loading = shallowRef(false)
  const failed = shallowRef(false)
  const edited = shallowRef(false)
  const waitingForTarget = computed(() => loading.value && !edited.value)
  let request: AbortController | undefined
  let knownRoot: string | undefined

  const candidates = computed(() => remotes.value?.candidates ?? [])
  const remoteOptions = computed(() => candidates.value.map(({ id, remote, host, project }) => ({
    value: id,
    label: remote + ' · ' + host + '/' + project
  })))
  const selected = computed(() => candidates.value.find(({ provider, host, project }) =>
    target.provider === provider && target.host === host && target.project === project
  ))
  const status = computed(() => {
    if (loading.value) return '正在读取当前工程的 Git 远端…'
    if (failed.value) return 'Git 远端读取失败，可手动填写或重新读取。'
    if (selected.value) return '已带入 Git 远端 ' + selected.value.remote + '。'
    if (remotes.value?.issue) return remotes.value.issue + '。也可手动填写。'
    if (remotes.value) return '可选择 Git 远端，也可手动填写。'
    return ''
  })

  function applyTarget({ provider, host, project }: RemoteTarget) {
    Object.assign(target, { provider, host, project })
  }
  function markEdited() {
    edited.value = true
  }
  function chooseRemote(id: string) {
    if (loading.value) return
    const remote = candidates.value.find((entry) => entry.id === id)
    if (!remote) return
    markEdited()
    applyTarget(remote)
  }
  function chooseProvider(provider: string) {
    if ((provider !== 'github' && provider !== 'gitlab') || target.provider === provider) return
    markEdited()
    if (Object.values(publicHosts).includes(target.host.replace(/^https:\/\//, '')))
      target.host = publicHosts[provider]
    target.provider = provider
  }
  function cancel() {
    request?.abort()
    request = undefined
    loading.value = false
  }
  async function readRemotes() {
    const id = projectId.value
    const root = rootPath.value
    if (!id || !active()) return
    cancel()
    const current = new AbortController()
    request = current
    loading.value = true
    failed.value = false
    const currentScope = () => request === current && active() && projectId.value === id && rootPath.value === root
    try {
      const result = await getProjectGitRemotes(id, current.signal)
      if (!currentScope()) return
      remotes.value = result
      if (!edited.value) applyTarget(result.candidates.find((remote) => remote.preferred) ?? defaultTarget)
    } catch {
      if (!currentScope()) return
      remotes.value = undefined
      failed.value = true
      if (!edited.value) applyTarget(defaultTarget)
    } finally {
      if (request === current) {
        request = undefined
        loading.value = false
      }
    }
  }

  watch([projectId, rootPath, active], ([id, root, visible], [previousId]) => {
    const newProject = id !== previousId
    if (newProject || (knownRoot && root && knownRoot !== root)) {
      remotes.value = undefined
      failed.value = false
      edited.value = false
      applyTarget(defaultTarget)
    }
    if (newProject || root) knownRoot = root
    if (visible && id) void readRemotes()
    else cancel()
  }, { immediate: true })
  onScopeDispose(cancel)

  return { target, remoteOptions, selected, status, loading, waitingForTarget, chooseRemote, chooseProvider, markEdited, readRemotes }
}
