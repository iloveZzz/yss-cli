use super::{callback_request, matches_reply, request};
use crate::{
    cancel::Cancellation,
    error::{ErrorCode, Result, YssError},
    workbench::{jobs::JobContext, process},
};
use serde_json::Value;
use std::{
    io::{BufRead, BufReader, Read, Write},
    os::fd::AsRawFd,
    process::{Child, ChildStdin, Command, Stdio},
    sync::mpsc::{self, Receiver, RecvTimeoutError},
    thread,
    time::{Duration, Instant},
};

const FRAME_LIMIT: u64 = 8 * 1024 * 1024;
const POLL: Duration = Duration::from_millis(20);
const SETUP_TIMEOUT: Duration = Duration::from_secs(12);

pub(in crate::workbench) struct Acp {
    child: Child,
    tree: process::ProcessTree,
    stdin: ChildStdin,
    frames: Receiver<Result<Value>>,
    next_request: u64,
    context: Option<JobContext>,
    idle: bool,
    stopped: bool,
    adapter: Adapter,
}

/// Setup callbacks and error reporting belong to the agent adapter.
#[derive(Clone, Copy)]
pub(in crate::workbench) struct Adapter {
    pub name: &'static str,
    pub protocol_error: fn(&str) -> YssError,
    pub spawn_error: fn() -> YssError,
    pub reply: fn(&Value) -> Result<Value>,
    pub callback: fn(&str, &Value) -> Value,
}

impl Acp {
    pub(in crate::workbench) fn open(
        mut command: Command,
        cancel: &Cancellation,
        context: Option<&JobContext>,
        adapter: Adapter,
    ) -> Result<Self> {
        let Adapter {
            name,
            protocol_error,
            spawn_error,
            ..
        } = adapter;
        cancel.check()?;
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let scope = process::isolate(&mut command)?;
        if let Some(context) = context {
            context.begin_grok_cleanup_guard(&scope)?;
        }
        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(_) => {
                if let Some(context) = context {
                    context.abandon_grok_cleanup_guard()?;
                }
                return Err(spawn_error());
            }
        };
        let mut tree = process::ProcessTree::attach(&mut child, scope)?;
        if let Some(context) = context {
            let identity = process::process_group_identity(child.id());
            if let Err(error) = context.record_grok_child(identity) {
                process::stop(&mut child, &mut tree);
                if let Some(identity) = identity {
                    context.clear_unregistered_grok_child(&identity)?;
                }
                return Err(error);
            }
        }
        let stdin = child.stdin.take().expect("piped ACP stdin");
        let fd = stdin.as_raw_fd();
        let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
        let output = child.stdout.take().expect("piped ACP stdout");
        let (send, frames) = mpsc::sync_channel(8);
        let mut acp = Self {
            child,
            tree,
            stdin,
            frames,
            next_request: 0,
            context: context.cloned(),
            idle: false,
            stopped: false,
            adapter,
        };
        if flags == -1 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } == -1
        {
            acp.stop()?;
            return Err(protocol_error(&format!("无法设置 {name} 请求的写入超时")));
        }
        thread::spawn(move || {
            let mut output = BufReader::new(output);
            loop {
                let mut line = Vec::new();
                let result = match (&mut output)
                    .take(FRAME_LIMIT + 1)
                    .read_until(b'\n', &mut line)
                {
                    Ok(0) => break,
                    Ok(size) if size as u64 <= FRAME_LIMIT && line.ends_with(b"\n") => {
                        serde_json::from_slice(&line).map_err(|_| {
                            protocol_error(&format!("{name} 返回的 ACP 消息不是 JSON"))
                        })
                    }
                    _ => Err(protocol_error(&format!(
                        "{name} 的 ACP 消息读取失败、不完整或超过 8 MiB"
                    ))),
                };
                let failed = result.is_err();
                if send.send(result).is_err() || failed {
                    break;
                }
            }
        });
        Ok(acp)
    }

    pub(in crate::workbench) fn stop(&mut self) -> Result<()> {
        if self.stopped {
            return Ok(());
        }
        process::stop(&mut self.child, &mut self.tree);
        self.child.wait().map_err(|_| {
            YssError::new(
                ErrorCode::RecoveryRequired,
                format!("无法确认 {} 进程已退出", self.adapter.name),
            )
        })?;
        if let Some(context) = self.context.as_ref() {
            // The process table can still be changing just after reaping the child.
            let deadline = Instant::now() + Duration::from_secs(1);
            loop {
                match context.clear_grok_cleanup_guard(self.idle) {
                    Err(error)
                        if error.code == ErrorCode::RecoveryRequired
                            && Instant::now() < deadline =>
                    {
                        thread::sleep(POLL);
                    }
                    result => {
                        result?;
                        break;
                    }
                }
            }
        }
        self.stopped = true;
        Ok(())
    }

    pub(in crate::workbench) fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    pub(in crate::workbench) fn park(&mut self) -> Result<()> {
        if let Some(context) = &self.context {
            context.park_acp_cleanup_guard()?;
        }
        self.idle = true;
        Ok(())
    }

    pub(in crate::workbench) fn attach_to_round(&mut self, context: &JobContext) -> Result<()> {
        let prior = self.context.as_ref().filter(|_| self.idle).ok_or_else(|| {
            YssError::new(ErrorCode::RecoveryRequired, "无法确认空闲 ACP 进程归属")
        })?;
        context.adopt_acp_cleanup_guard(prior)?;
        self.context = Some(context.clone());
        self.idle = false;
        Ok(())
    }

    pub(in crate::workbench) fn id(&mut self) -> u64 {
        self.next_request += 1;
        self.next_request
    }

    pub(in crate::workbench) fn send(&mut self, frame: Value, cancel: &Cancellation) -> Result<()> {
        self.send_with_timeout(frame, cancel, SETUP_TIMEOUT)
    }

    pub(in crate::workbench) fn send_with_timeout(
        &mut self,
        frame: Value,
        cancel: &Cancellation,
        timeout: Duration,
    ) -> Result<()> {
        self.send_prepared(&self.prepare_frame(&frame)?, cancel, timeout)
    }

    pub(in crate::workbench) fn prepare_frame(&self, frame: &Value) -> Result<Vec<u8>> {
        let mut line = serde_json::to_vec(frame)
            .map_err(|_| (self.adapter.protocol_error)("无法编码 ACP 请求"))?;
        line.push(b'\n');
        if line.len() as u64 > FRAME_LIMIT {
            return Err(YssError::new(ErrorCode::InvalidInput, "ACP 请求超过 8 MiB"));
        }
        Ok(line)
    }

    fn send_prepared(
        &mut self,
        mut rest: &[u8],
        cancel: &Cancellation,
        timeout: Duration,
    ) -> Result<()> {
        let deadline = Instant::now() + timeout;
        while !rest.is_empty() {
            cancel.check()?;
            if Instant::now() >= deadline {
                return Err((self.adapter.protocol_error)(&format!(
                    "{} 请求写入超时",
                    self.adapter.name
                )));
            }
            match self.stdin.write(rest) {
                Ok(n) if n > 0 => rest = &rest[n..],
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => thread::sleep(POLL),
                _ => {
                    return Err((self.adapter.protocol_error)(&format!(
                        "{} 请求写入失败",
                        self.adapter.name
                    )));
                }
            }
        }
        Ok(())
    }

    pub(in crate::workbench) fn receive(
        &mut self,
        cancel: &Cancellation,
        deadline: Instant,
    ) -> Result<Option<Value>> {
        loop {
            cancel.check()?;
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(None);
            }
            match self.frames.recv_timeout(POLL.min(left)) {
                Ok(result) => {
                    let frame = result?;
                    if frame["jsonrpc"] != "2.0" {
                        return Err((self.adapter.protocol_error)(&format!(
                            "{} 返回了无效的 ACP 消息",
                            self.adapter.name
                        )));
                    }
                    return Ok(Some(frame));
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => {
                    return Err((self.adapter.protocol_error)(&format!(
                        "{} ACP 进程已断开",
                        self.adapter.name
                    )));
                }
            }
        }
    }

    pub(in crate::workbench) fn block_agent_request(
        &mut self,
        frame: &Value,
        cancel: &Cancellation,
        timeout: Duration,
    ) -> Result<()> {
        let Some((method, id)) = callback_request(frame) else {
            return Ok(());
        };
        let response = (self.adapter.callback)(method, id);
        self.send_with_timeout(response, cancel, timeout)
    }

    pub(in crate::workbench) fn request(
        &mut self,
        method: &str,
        params: Value,
        cancel: &Cancellation,
    ) -> Result<Value> {
        self.request_with_timeout(method, params, cancel, SETUP_TIMEOUT)
    }

    pub(in crate::workbench) fn request_with_timeout(
        &mut self,
        method: &str,
        params: Value,
        cancel: &Cancellation,
        timeout: Duration,
    ) -> Result<Value> {
        let id = self.id();
        let deadline = Instant::now() + timeout;
        self.send_with_timeout(request(id, method, params), cancel, timeout)?;
        while let Some(frame) = self.receive(cancel, deadline)? {
            if frame.get("method").is_some() {
                self.block_agent_request(
                    &frame,
                    cancel,
                    deadline.saturating_duration_since(Instant::now()),
                )?;
            } else if matches_reply(&frame, id) {
                return (self.adapter.reply)(&frame);
            }
        }
        Err((self.adapter.protocol_error)(&format!(
            "{} ACP 请求超时",
            self.adapter.name
        )))
    }
}

impl Drop for Acp {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}
