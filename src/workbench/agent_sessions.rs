use std::{
    any::Any,
    collections::BTreeMap,
    sync::{Arc, Condvar, Mutex},
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

const IDLE_LIMIT: usize = 4;
const IDLE_TIMEOUT: Duration = Duration::from_secs(5 * 60);

type Runtime = Box<dyn Any + Send>;

struct Idle {
    deadline: Instant,
    runtime: Runtime,
}

#[derive(Default)]
struct State {
    closed: bool,
    sessions: BTreeMap<(super::agent::AgentHost, String), Idle>,
}

#[derive(Default)]
struct Shared {
    state: Mutex<State>,
    change: Condvar,
}

/// Active runtimes belong to the round worker. This cache only owns settled,
/// disconnected runtimes and shuts them down outside the scheduler/store locks.
pub(super) struct WarmSessions {
    shared: Arc<Shared>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl WarmSessions {
    pub(super) fn new() -> std::io::Result<Self> {
        let shared = Arc::new(Shared::default());
        let maintenance = shared.clone();
        let worker = thread::Builder::new()
            .name("workbench-agent-idle".into())
            .spawn(move || Self::reap(maintenance))?;
        Ok(Self {
            shared,
            worker: Mutex::new(Some(worker)),
        })
    }

    pub(super) fn take<T: Send + 'static>(
        &self,
        host: super::agent::AgentHost,
        id: &str,
    ) -> Option<T> {
        let idle = self
            .shared
            .state
            .lock()
            .ok()?
            .sessions
            .remove(&(host, id.to_owned()))?;
        self.shared.change.notify_one();
        if Instant::now() >= idle.deadline {
            return None;
        }
        idle.runtime.downcast::<T>().ok().map(|value| *value)
    }

    pub(super) fn keep<T: Send + 'static>(
        &self,
        host: super::agent::AgentHost,
        id: &str,
        runtime: T,
    ) {
        let (old, evicted) = {
            let Ok(mut state) = self.shared.state.lock() else {
                return;
            };
            if state.closed {
                return;
            }
            let old = state.sessions.insert(
                (host, id.to_owned()),
                Idle {
                    deadline: Instant::now() + IDLE_TIMEOUT,
                    runtime: Box::new(runtime),
                },
            );
            let evicted = if state.sessions.len() > IDLE_LIMIT {
                let oldest = state
                    .sessions
                    .iter()
                    .min_by_key(|(_, entry)| entry.deadline)
                    .map(|(key, _)| key.clone());
                oldest.and_then(|key| state.sessions.remove(&key))
            } else {
                None
            };
            self.shared.change.notify_one();
            (old, evicted)
        };
        drop((old, evicted));
    }

    pub(super) fn clear_host(&self, host: super::agent::AgentHost) {
        let sessions = self.shared.state.lock().ok().map(|mut state| {
            state
                .sessions
                .extract_if(.., |(key, _), _| *key == host)
                .collect::<Vec<_>>()
        });
        self.shared.change.notify_one();
        drop(sessions);
    }

    pub(super) fn discard(&self, host: super::agent::AgentHost, id: &str) {
        let idle = self
            .shared
            .state
            .lock()
            .ok()
            .and_then(|mut state| state.sessions.remove(&(host, id.to_owned())));
        self.shared.change.notify_one();
        drop(idle);
    }

    pub(super) fn shutdown(&self) {
        let sessions = {
            let mut state = self
                .shared
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            state.closed = true;
            std::mem::take(&mut state.sessions)
        };
        self.shared.change.notify_one();
        drop(sessions);
        if let Ok(mut worker) = self.worker.lock()
            && let Some(worker) = worker.take()
        {
            let _ = worker.join();
        }
    }

    fn reap(shared: Arc<Shared>) {
        let Ok(mut state) = shared.state.lock() else {
            return;
        };
        loop {
            if state.closed {
                return;
            }
            let Some((key, deadline)) = state
                .sessions
                .iter()
                .min_by_key(|(_, idle)| idle.deadline)
                .map(|(key, idle)| (key.clone(), idle.deadline))
            else {
                let Ok(next) = shared.change.wait(state) else {
                    return;
                };
                state = next;
                continue;
            };
            let delay = deadline.saturating_duration_since(Instant::now());
            if !delay.is_zero() {
                let Ok((next, _)) = shared.change.wait_timeout(state, delay) else {
                    return;
                };
                state = next;
                continue;
            }
            let expired = state.sessions.remove(&key);
            drop(state);
            drop(expired);
            let Ok(next) = shared.state.lock() else {
                return;
            };
            state = next;
        }
    }
}

impl Drop for WarmSessions {
    fn drop(&mut self) {
        self.shutdown();
    }
}
