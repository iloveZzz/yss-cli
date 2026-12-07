use std::{
    ffi::OsString,
    io::{self, BufRead, Read},
};
use yss::{
    cancel::{self, Cancellation},
    error::{ErrorCode, YssError},
    model::BuildInfo,
    output::{self, OutputEnvelope},
};
#[derive(rust_embed::RustEmbed)]
#[folder = "ui/dist/"]
struct WorkbenchAssets;
fn workbench_asset(path: &str) -> Option<std::borrow::Cow<'static, [u8]>> {
    WorkbenchAssets::get(path).map(|file| file.data)
}
const BUNDLE: &[u8] = include_bytes!("../../assets/bundle.tar.gz");
#[used]
#[cfg_attr(target_os = "macos", unsafe(link_section = "__DATA,__yssbuild"))]
#[cfg_attr(target_os = "linux", unsafe(link_section = ".yssbuild"))]
#[cfg_attr(target_os = "windows", unsafe(link_section = ".yssmeta"))]
static BUILD_RECORD: [u8; include_bytes!(concat!(env!("OUT_DIR"), "/build-record.bin")).len()] =
    *include_bytes!(concat!(env!("OUT_DIR"), "/build-record.bin"));

fn engineering_worker(cancel: &Cancellation) -> i32 {
    const COMMAND: &str = "workbench.engineering-worker";
    let result = (|| {
        let mut request = Vec::new();
        io::stdin()
            .lock()
            .take(yss::model::MAX_MANIFEST + 1)
            .read_until(b'\n', &mut request)?;
        if !request.ends_with(b"\n") || request.len() as u64 > yss::model::MAX_MANIFEST {
            return Err(YssError::new(ErrorCode::InvalidInput, "工程操作输入无效"));
        }
        let parent = cancel.clone();
        std::thread::spawn(move || {
            // The caller keeps the pipe open until it stops the operation or exits.
            let _ = io::stdin().read(&mut [0]);
            parent.cancel();
        });
        yss::workbench::engineering::worker(BUNDLE, &request, cancel)
    })();
    let mut stdout = io::stdout().lock();
    match result {
        Ok(value) => {
            i32::from(output::write(&mut stdout, &OutputEnvelope::ok(COMMAND, value)).is_err())
        }
        Err(error) => {
            let _ = output::write(&mut stdout, &OutputEnvelope::<()>::error(COMMAND, &error));
            error.exit_code()
        }
    }
}

fn main() {
    std::hint::black_box(&BUILD_RECORD);
    let args: Vec<OsString> = std::env::args_os().skip(1).collect();
    let cancel = Cancellation::new();
    if let Err(error) = cancel::install_signal_handler(cancel.clone()) {
        let json = args
            .iter()
            .take_while(|s| *s != "--")
            .fold(false, |value, arg| {
                if arg == "--json" || arg == "--json=true" {
                    true
                } else if arg == "--json=false" {
                    false
                } else {
                    value
                }
            });
        if json {
            let _ = output::write(
                &mut io::stdout(),
                &OutputEnvelope::<()>::error("startup", &error),
            );
        } else {
            eprintln!("{error}");
        }
        std::process::exit(error.exit_code());
    }
    if args.len() == 1 && args[0] == "--workbench-engineering-worker" {
        std::process::exit(engineering_worker(&cancel));
    }
    std::process::exit(yss::cli::run(
        args,
        BUNDLE,
        &BuildInfo::current(),
        &cancel,
        &mut io::stdout(),
        &mut io::stderr(),
        workbench_asset,
    ));
}
