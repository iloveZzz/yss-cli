//! Optional, thread-scoped observations for a synchronous file operation.
//! Neither delivery nor failure to deliver changes the transaction outcome.
use std::{
    cell::Cell,
    time::{Duration, Instant},
};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Phase {
    Prepare,
    Write,
    Verify,
    Cleanup,
    Rollback,
}

type Observer = fn(Phase, usize, usize);

thread_local! {
    static OBSERVER: Cell<Option<(Observer, Phase, Instant)>> = const { Cell::new(None) };
}

pub(crate) fn observe<R>(send: Observer, work: impl FnOnce() -> R) -> R {
    struct Restore(Option<(Observer, Phase, Instant)>);
    impl Drop for Restore {
        fn drop(&mut self) {
            OBSERVER.set(self.0);
        }
    }
    let _scope = Restore(OBSERVER.replace(Some((send, Phase::Prepare, Instant::now()))));
    report(Phase::Prepare, 0, 0);
    work()
}

pub(crate) fn report(phase: Phase, done: usize, total: usize) {
    let Some((send, last_phase, last)) = OBSERVER.get() else {
        return;
    };
    if phase != last_phase
        || done == 0
        || done == total
        || last.elapsed() >= Duration::from_millis(500)
    {
        OBSERVER.set(Some((send, phase, Instant::now())));
        send(phase, done, total);
    }
}
