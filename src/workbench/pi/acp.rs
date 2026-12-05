use super::{evidence::Evidence, not_ready, readiness, rpc::Session};
use crate::{
    cancel::Cancellation,
    error::{ErrorCode, Result, YssError},
    fs::{Root, unique_id},
    model::RelPath,
    workbench::{
        agent::acp::{callback_request, initialize_params, matches_reply, request},
        agent_protocol::PiRuntime,
        jobs::JobContext,
    },
};
use serde_json::{Value, json};
use std::{
    borrow::Cow,
    env, fs,
    io::{BufRead, BufReader, Read, Write},
    net::{Shutdown, TcpListener, TcpStream},
    path::{Path, PathBuf},
    process::Command,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError},
    },
    thread,
    time::{Duration, Instant},
};

const ADAPTER_VERSION: &str = "0.0.35";
const SETUP: Duration = Duration::from_secs(20);
const POLL: Duration = Duration::from_millis(20);
const FRAME_LIMIT: u64 = 8 * 1024 * 1024;

pub(super) struct Turn<'a> {
    pub runtime: &'a PiRuntime,
    pub directory: &'a Path,
    pub session: &'a Value,
    pub prompt: &'a str,
    pub context: &'a JobContext,
    pub evidence: &'a Evidence,
    pub handoff: Option<&'a str>,
    pub track_dispatch: bool,
}

impl Turn<'_> {
    pub fn wire_prompt(&self) -> Cow<'_, str> {
        // The registry adapter interprets leading slashes as local commands.
        // The broker still submits the exact prompt verified by Workbench.
        if self.prompt.trim_start().starts_with('/') {
            Cow::Owned(format!("本轮任务\n{}", self.prompt))
        } else {
            Cow::Borrowed(self.prompt)
        }
    }
}

fn error(message: &str) -> YssError {
    not_ready(message).context("piIssue", "acp")
}

fn adapter_entry(protected: &[PathBuf]) -> Result<PathBuf> {
    let safe = |path: &Path| !readiness::is_protected_path(path, protected);
    let path = env::var_os("PATH").unwrap_or_default();
    for directory in env::split_paths(&path).filter(|path| path.is_absolute()) {
        let candidates = [
            directory.join("pi-acp"),
            directory.join("node_modules/pi-acp/dist/index.js"),
        ];
        for candidate in candidates {
            let Ok(entry) = fs::canonicalize(candidate) else {
                continue;
            };
            if !entry.is_file() || !safe(&entry) {
                continue;
            }
            let Some(package) = entry.parent().and_then(Path::parent) else {
                continue;
            };
            let Ok(package_root) = Root::open(package) else {
                continue;
            };
            let Ok(metadata) =
                package_root.read_checked_single_link(&RelPath::new("package.json")?, 64 * 1024)
            else {
                continue;
            };
            if serde_json::from_slice::<Value>(&metadata.bytes).is_ok_and(|manifest| {
                manifest["name"] == "pi-acp"
                    && manifest["version"] == ADAPTER_VERSION
                    && manifest["bin"]["pi-acp"] == "dist/index.js"
                    && entry == package.join("dist/index.js")
            }) {
                return Ok(entry);
            }
        }
    }
    Err(error("请安装 Pi ACP 适配器：npm install -g pi-acp@0.0.35"))
}

pub(super) fn installation(
    executable: &Path,
    has_entry: bool,
    protected: &[PathBuf],
) -> Result<(PathBuf, PathBuf)> {
    let entry = adapter_entry(protected)?;
    #[cfg(unix)]
    let node_name = "node";
    #[cfg(windows)]
    let node_name = "node.exe";
    let node = if has_entry {
        executable.to_owned()
    } else {
        env::split_paths(&env::var_os("PATH").unwrap_or_default())
            .filter(|dir| dir.is_absolute())
            .filter_map(|dir| fs::canonicalize(dir.join(node_name)).ok())
            .find(|path| {
                readiness::is_executable(path) && !readiness::is_protected_path(path, protected)
            })
            .ok_or_else(|| error("Pi ACP 需要本机 Node.js"))?
    };
    Ok((node, entry))
}

fn launch(turn: &Turn<'_>, listener: &TcpListener, ticket: &str) -> Result<Command> {
    let protected = &turn.runtime.protected;
    let (node, entry) = installation(
        &turn.runtime.executable,
        turn.runtime.entry.is_some(),
        protected,
    )?;
    let relay = turn.directory.join("acp-relay.mjs");
    fs::write(&relay, include_bytes!("acp_relay.mjs"))?;
    #[cfg(unix)]
    let wrapper = {
        use std::os::unix::fs::PermissionsExt;
        let path = turn.directory.join("acp-pi");
        fs::write(
            &path,
            b"#!/bin/sh\nexec \"$YSS_PI_ACP_NODE\" \"$YSS_PI_ACP_RELAY\"\n",
        )?;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700))?;
        path
    };
    #[cfg(windows)]
    let wrapper = {
        let path = turn.directory.join("acp-pi.cmd");
        fs::write(
            &path,
            b"@echo off\r\nsetlocal DisableDelayedExpansion\r\n\"%YSS_PI_ACP_NODE%\" \"%YSS_PI_ACP_RELAY%\"\r\n",
        )?;
        path
    };
    fs::write(
        turn.directory.join("settings.json"),
        br#"{"quietStartup":true}"#,
    )?;
    let mut command = readiness::pi_command(&node, Some(&entry), protected)?;
    // The adapter sees only the per-turn directory. The already prepared Pi
    // process keeps the actual config, project scope and tools.
    command
        .env_clear()
        .current_dir(turn.directory)
        .env("HOME", turn.directory)
        .env("USERPROFILE", turn.directory)
        .env("PI_CODING_AGENT_DIR", turn.directory)
        .env("PI_ACP_PI_COMMAND", wrapper)
        .env("YSS_PI_ACP_NODE", node)
        .env("YSS_PI_ACP_RELAY", relay)
        .env("YSS_PI_ACP_PORT", listener.local_addr()?.port().to_string())
        .env("YSS_PI_ACP_TICKET", ticket)
        .env("npm_config_offline", "true");
    #[cfg(unix)]
    command.env("PATH", "/usr/bin:/bin");
    #[cfg(windows)]
    for variable in ["SystemRoot", "ComSpec"] {
        if let Some(value) = env::var_os(variable) {
            command.env(variable, value);
        }
    }
    Ok(command)
}

fn response(
    adapter: &mut Session,
    id: u64,
    cancel: &Cancellation,
    deadline: Option<Instant>,
) -> Result<Value> {
    loop {
        let frame = adapter.receive(cancel, deadline)?;
        if frame["jsonrpc"] != "2.0" {
            return Err(error("Pi ACP 返回的帧格式无效"));
        }
        if let Some((_, callback_id)) = callback_request(&frame) {
            adapter.send(
                json!({"jsonrpc":"2.0","id":callback_id,"error":{"code":-32601,"message":"Unavailable"}}),
                cancel,
                deadline.map_or(SETUP, |deadline| {
                    SETUP.min(deadline.saturating_duration_since(Instant::now()))
                }),
            )?;
        } else if matches_reply(&frame, id) {
            return frame
                .get("result")
                .cloned()
                .ok_or_else(|| error("Pi ACP 拒绝了本次作业请求"));
        }
    }
}

pub(super) struct Connection {
    adapter: Session,
    relay: Relay,
    session: String,
    request_id: u64,
}

enum RelaySource {
    New(TcpListener, String),
    Established(Relay),
}

fn initialize(adapter: &mut Session, turn: &Turn<'_>, cancel: &Cancellation) -> Result<String> {
    adapter.send(
        request(1, "initialize", initialize_params(false)),
        cancel,
        SETUP,
    )?;
    let initialized = response(adapter, 1, cancel, Some(Instant::now() + SETUP))?;
    if initialized["protocolVersion"] != 1 || initialized["agentInfo"]["name"] != "pi-acp" {
        return Err(error("Pi ACP 握手未通过"));
    }
    adapter.send(
        request(
            2,
            "session/new",
            json!({"cwd":turn.directory,"mcpServers":[]}),
        ),
        cancel,
        SETUP,
    )?;
    let created = response(adapter, 2, cancel, Some(Instant::now() + SETUP))?;
    turn.session["sessionId"]
        .as_str()
        .filter(|id| !id.is_empty() && created["sessionId"] == *id)
        .map(str::to_owned)
        .ok_or_else(|| error("Pi ACP 会话与工作台已核对的 Pi 会话不一致"))
}

fn prompt(
    adapter: &mut Session,
    turn: &Turn<'_>,
    session: &str,
    id: u64,
    cancel: &Cancellation,
    settled: &mut bool,
) -> Result<()> {
    adapter.send(
        request(
            id,
            "session/prompt",
            json!({"sessionId":session,"prompt":[{"type":"text","text":turn.wire_prompt()}]}),
        ),
        cancel,
        SETUP,
    )?;
    let result = response(adapter, id, cancel, None);
    if turn.context.cancel.is_cancelled()
        && result
            .as_ref()
            .is_err_and(|error| error.code == ErrorCode::Cancelled)
    {
        let cleanup = Cancellation::new();
        if adapter
            .send(
                json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":session}}),
                &cleanup,
                Duration::from_millis(250),
            )
            .is_ok()
        {
            *settled = response(
                adapter,
                id,
                &cleanup,
                Some(Instant::now() + Duration::from_secs(2)),
            )
            .is_ok_and(|reply| {
                matches!(reply["stopReason"].as_str(), Some("end_turn" | "cancelled"))
            });
        }
    }
    match result?["stopReason"].as_str() {
        Some("end_turn") => {
            *settled = true;
            Ok(())
        }
        Some("cancelled") => {
            *settled = true;
            Err(YssError::new(ErrorCode::Cancelled, "Pi ACP 本轮已停止"))
        }
        _ => Err(error("Pi ACP 未确认本轮完整结束")),
    }
}

pub(super) fn turn(
    pi: &mut Session,
    connection: &mut Option<Connection>,
    turn: Turn<'_>,
    before_prompt: impl FnOnce() -> Result<()>,
) -> Result<()> {
    let (mut adapter, source, mut session, request_id) = if let Some(Connection {
        adapter,
        relay,
        session,
        request_id,
    }) =
        connection.take().and_then(|mut connection| {
            (connection.session == turn.session["sessionId"]
                && connection.relay.alive()
                && connection.adapter.reusable())
            .then_some(connection)
        }) {
        turn.context.trace("piAcpReused");
        (
            adapter,
            RelaySource::Established(relay),
            Some(session),
            request_id + 1,
        )
    } else {
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))?;
        listener.set_nonblocking(true)?;
        let ticket = unique_id()?;
        let command = launch(&turn, &listener, &ticket)?;
        let adapter = Session::open(command, &turn.context.cancel).map_err(|cause| {
            if cause.code == ErrorCode::Cancelled {
                cause
            } else {
                error("无法启动本机 Pi ACP 适配器")
            }
        })?;
        turn.context.trace("piAcpStarted");
        (adapter, RelaySource::New(listener, ticket), None, 3)
    };
    let stop = Cancellation::new();
    let adapter_cancel = turn.context.cancel.child();
    let turn = &turn;
    thread::scope(|scope| {
        let worker_stop = &stop;
        let wake_adapter = adapter_cancel.cancel_on_drop();
        let worker = scope.spawn(move || {
            // A broken native side can leave the adapter waiting on a prompt.
            let _wake_adapter = wake_adapter;
            let mut relay = match source {
                RelaySource::New(listener, ticket) => {
                    Relay::connect(listener, &ticket, worker_stop)?
                }
                RelaySource::Established(relay) => relay,
            };
            let result = pi.serve_acp(&mut relay, turn, worker_stop);
            Ok::<_, YssError>((relay, result))
        });
        let mut rejected_before_dispatch = false;
        let mut settled = false;
        let result = (|| {
            if session.is_none() {
                session = Some(initialize(&mut adapter, turn, &adapter_cancel)?);
            }
            before_prompt().inspect_err(|_| rejected_before_dispatch = true)?;
            prompt(
                &mut adapter,
                turn,
                session.as_deref().expect("initialized ACP session"),
                request_id,
                &adapter_cancel,
                &mut settled,
            )
        })();
        stop.cancel();
        let native = worker.join();
        if rejected_before_dispatch {
            return result;
        }
        let native = native.map_err(|_| error("Pi ACP 作业连接异常"))?;
        let (relay, native) = match native {
            Ok((relay, native)) => (Some(relay), native),
            Err(error) => (None, Err(error)),
        };
        if settled
            && (native.is_ok()
                || native
                    .as_ref()
                    .is_err_and(|error| error.code == ErrorCode::Cancelled))
            && let (Some(relay), Some(session)) = (relay, session)
        {
            *connection = Some(Connection {
                adapter,
                relay,
                session,
                request_id,
            });
        }
        match (result, native) {
            (Ok(()), result) => result,
            (Err(aborted), native)
                if aborted.code == ErrorCode::Cancelled && !turn.context.cancel.is_cancelled() =>
            {
                native.and(Err(error("Pi ACP 本地连接意外结束")))
            }
            (Err(error), Err(native))
                if native.context.contains_key("piIssue") && error.code != ErrorCode::Cancelled =>
            {
                Err(native)
            }
            (Err(error), _) => Err(error),
        }
    })
}

pub(super) struct Relay {
    stream: TcpStream,
    commands: Receiver<Result<Value>>,
    alive: Arc<AtomicBool>,
}

impl Relay {
    pub fn connect(listener: TcpListener, ticket: &str, stop: &Cancellation) -> Result<Self> {
        let deadline = Instant::now() + SETUP;
        let stream = loop {
            stop.check()?;
            match listener.accept() {
                Ok((stream, _)) => break stream,
                Err(cause)
                    if cause.kind() == std::io::ErrorKind::WouldBlock
                        && Instant::now() < deadline =>
                {
                    thread::sleep(POLL)
                }
                Err(_) => return Err(error("Pi ACP 适配器未连接到本轮 Pi")),
            }
        };
        stream.set_nonblocking(false)?;
        stream.set_nodelay(true)?;
        stream.set_read_timeout(Some(Duration::from_secs(2)))?;
        stream.set_write_timeout(Some(Duration::from_secs(2)))?;
        let mut reader = BufReader::new(stream.try_clone()?);
        let mut auth = String::new();
        if reader.by_ref().take(34).read_line(&mut auth).is_err()
            || auth.strip_suffix('\n') != Some(ticket)
        {
            return Err(error("Pi ACP 本地连接校验失败"));
        }
        stream.set_read_timeout(None)?;
        let (send, commands) = mpsc::sync_channel(8);
        let alive = Arc::new(AtomicBool::new(true));
        let reader_alive = alive.clone();
        thread::spawn(move || {
            loop {
                let mut bytes = Vec::new();
                let frame = match reader
                    .by_ref()
                    .take(FRAME_LIMIT + 1)
                    .read_until(b'\n', &mut bytes)
                {
                    Ok(0) => break,
                    Ok(n) if n as u64 <= FRAME_LIMIT && bytes.ends_with(b"\n") => {
                        serde_json::from_slice(&bytes).map_err(|_| error("Pi ACP 本地请求格式无效"))
                    }
                    _ => Err(error("Pi ACP 本地请求不完整或超过 8 MiB")),
                };
                let is_error = frame.is_err();
                if send.send(frame).is_err() || is_error {
                    break;
                }
            }
            reader_alive.store(false, Ordering::Release);
        });
        Ok(Self {
            stream,
            commands,
            alive,
        })
    }

    fn alive(&self) -> bool {
        self.alive.load(Ordering::Acquire)
    }

    pub fn next(&self, wait: Duration) -> Result<Option<Value>> {
        match self.commands.recv_timeout(wait) {
            Ok(command) => command.map(Some),
            Err(RecvTimeoutError::Timeout) => Ok(None),
            Err(RecvTimeoutError::Disconnected) => Err(error("Pi ACP 本地连接已关闭")),
        }
    }

    pub fn send(&mut self, event: &Value) -> Result<()> {
        let mut bytes = serde_json::to_vec(event).map_err(|_| error("无法编码 Pi ACP 本地响应"))?;
        bytes.push(b'\n');
        self.stream.write_all(&bytes)?;
        Ok(())
    }
}

impl Drop for Relay {
    fn drop(&mut self) {
        let _ = self.stream.shutdown(Shutdown::Both);
    }
}
