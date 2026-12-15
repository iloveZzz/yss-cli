import { sha256, WorkbenchError } from '../../../protocol.js'
import type { ManagedArtifactKind } from '../domain/team-protocol.js'

type Connection = { origin: string, token: string }
const encode = encodeURIComponent

export async function onlineBinaryUpload(
  client: Connection,
  projectId: string,
  operationId: string,
  meta: { digest: string, kind: ManagedArtifactKind, name: string },
  bytes: Uint8Array,
): Promise<unknown> {
  const headers = {
    Authorization: 'Bearer ' + client.token,
    'Content-Type': 'application/octet-stream',
    'X-Team-Artifact-Kind': meta.kind,
    'X-Team-Artifact-Name': encodeURIComponent(meta.name),
    'X-Team-Artifact-Digest': meta.digest,
    'X-Team-Operation-Id': operationId,
  }
  try {
    const response = await fetch(client.origin + '/v1/team/projects/' + encode(projectId) + '/artifacts', {
      headers,
      method: 'POST',
      body: new Uint8Array(bytes),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    })
    const value = await response.json()
    if (!response.ok) {
      if ([400, 401, 403, 404, 409, 413].includes(response.status)) {
        throw new WorkbenchError(value.error?.code ?? 'FORBIDDEN', value.error?.message ?? '受控原件上传被拒绝。',
          response.status, value.error?.context)
      }
      throw new WorkbenchError('UNAVAILABLE', '团队服务当前无法受理受控原件上传。', 503)
    }
    return value
  } catch (error) {
    if (error instanceof WorkbenchError) throw error
    throw new WorkbenchError('UNAVAILABLE', '无法连接团队服务上传受控原件，请核对网络或服务。', 503)
  }
}

export async function onlineBinaryDownload(client: Connection, projectId: string, artifactDigest: string): Promise<{
  digest: string
  kind: string
  byteLength: number
  body: Buffer
}> {
  const headers = { Authorization: 'Bearer ' + client.token }
  try {
    const response = await fetch(
      client.origin + '/v1/team/projects/' + encode(projectId) + '/artifacts/' + encode(artifactDigest),
      { headers, method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15_000) },
    )
    if (!response.ok) {
      let value: { error?: { code?: string, message?: string, context?: Record<string, string> } } = {}
      try { value = await response.json() as typeof value } catch { /* ignore non-JSON error */ }
      if ([400, 401, 403, 404, 409].includes(response.status)) {
        throw new WorkbenchError(value.error?.code ?? 'FORBIDDEN', value.error?.message ?? '无法读取受控原件。',
          response.status, value.error?.context)
      }
      throw new WorkbenchError('UNAVAILABLE', '团队服务当前无法读取受控原件。', 503)
    }
    const body = Buffer.from(await response.arrayBuffer())
    if (sha256(body) !== artifactDigest) {
      throw new WorkbenchError('RECOVERY_REQUIRED', '下载的受控原件内容摘要与期望值不一致。', 409)
    }
    return {
      digest: artifactDigest,
      kind: response.headers.get('x-team-artifact-kind') ?? 'patch',
      byteLength: body.byteLength,
      body,
    }
  } catch (error) {
    if (error instanceof WorkbenchError) throw error
    throw new WorkbenchError('UNAVAILABLE', '无法连接团队服务读取受控原件，请核对网络或服务。', 503)
  }
}
