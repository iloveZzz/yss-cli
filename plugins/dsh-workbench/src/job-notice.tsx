import { useEffect, useState } from 'react'

export interface NoticeTarget {
  jobId: string
  notificationId: string
}

interface JobEvent {
  id: number
  jobId: string
  title: string
  kind: 'inputRequested' | 'finished'
  status?: string | null
}

interface NoticePage {
  notificationId: string
  items: JobEvent[]
  nextAfter: number
  hasMore: boolean
  inactive?: boolean
}

interface Notice extends NoticeTarget {
  title: string
  label: string
}

export function JobNotice({ openJob }: { openJob: (target: NoticeTarget) => void }) {
  const [notices, setNotices] = useState<Notice[]>([])
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let notificationId = ''
    let after = 0

    async function poll() {
      let delay = 5000
      try {
        const params = new URLSearchParams({ op: 'notices' })
        if (notificationId) {
          params.set('notification', notificationId)
          params.set('after', String(after))
        }
        const response = await fetch('api/yss.workbench?' + params, { signal: controller.signal })
        if (!response.ok) return
        const page: NoticePage = await response.json()
        if (controller.signal.aborted) return
        if (page.inactive) {
          notificationId = ''
          after = 0
          setNotices([])
          return
        }
        if (page.notificationId !== notificationId) {
          notificationId = page.notificationId
          after = page.nextAfter
          setNotices([])
          return
        }
        const source = notificationId
        if (page.items.length) setNotices(current => {
          const pending = new Map(current.map(notice => [notice.jobId, notice]))
          for (const event of page.items) {
            const label = event.kind === 'inputRequested' ? '作业需要处理'
              : event.status === 'completed' ? '作业已完成'
              : event.status === 'failed' ? '作业失败，待查看' : ''
            if (label) pending.set(event.jobId, { title: event.title, jobId: event.jobId, notificationId: source, label })
            else pending.delete(event.jobId)
          }
          return [...pending.values()].slice(-200)
        })
        after = page.nextAfter
        delay = page.hasMore ? 0 : delay
      } catch {
        // The view connection can be reopened independently; retry against the same service boundary.
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void poll(), delay)
      }
    }

    void poll()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [])

  const current = notices[0]
  if (!current) return null
  const dismiss = () => setNotices(queue => queue.filter(notice => notice.jobId !== current.jobId))
  return <aside className="yss-job-notice" aria-label="YSS 作业通知">
    <style>{`
      .yss-job-notice{position:fixed;inset:auto 20px 20px auto;z-index:20;display:grid;gap:8px;
        max-width:min(320px,calc(100vw - 40px));padding:12px;border:1px solid #c6c9cf;border-radius:8px;
        background:#fff;color:#20242b;box-shadow:0 4px 20px #0002;pointer-events:auto}
      .yss-job-notice p{margin:0;overflow-wrap:anywhere}
      .yss-job-notice button{font:inherit;padding:4px 8px}
      .yss-job-notice-actions{display:flex;flex-wrap:wrap;gap:8px}
      @media(prefers-color-scheme:dark){.yss-job-notice{background:#27292d;color:#f5f5f5;border-color:#666;box-shadow:0 4px 20px #0006}}
    `}</style>
    <div role="status">
      <strong>{current.label}</strong>
      <p>{current.title}</p>
    </div>
    <div className="yss-job-notice-actions">
      <button type="button" onClick={() => {
        dismiss()
        openJob({ jobId: current.jobId, notificationId: current.notificationId })
      }}>打开原作业</button>
      <button type="button" onClick={dismiss}>关闭通知</button>
    </div>
  </aside>
}
