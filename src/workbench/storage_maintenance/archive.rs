use super::super::jobs::JobEvent;
use crate::{
    cancel::Cancellation,
    error::{ErrorCode, Result, YssError},
    fs::{self, FileIdentity, FileSnapshot, Root, platform},
    model::RelPath,
};
use cap_std::fs::{Dir, File as CapFile};
use flate2::{Compression, bufread::GzDecoder, write::GzEncoder};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{self, BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    time::SystemTime,
};
use time::{OffsetDateTime, UtcOffset, format_description::well_known::Rfc3339};

const FORMAT: &str = "yss-workbench-job-event-archive";
const STAGED_FILENAME: &str = "archive.jsonl.gz";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Header<'a> {
    format: &'static str,
    version: u32,
    before: String,
    events: u64,
    operation_id: &'a str,
}

pub(super) struct PublishedArchive {
    pub(super) path: PathBuf,
    pub(super) sha256: String,
    pub(super) bytes: u64,
    root: Root,
    name: RelPath,
    identity: FileIdentity,
    stamp: FileStamp,
    file: File,
}

impl PublishedArchive {
    pub(super) fn revalidate(&self) -> Result<()> {
        // Keep the verified inode alive so its identity cannot be reused after unlinking it.
        self.root.revalidate()?;
        if self.root.regular_file_identity(&self.name)? != self.identity
            || FileStamp::read(&self.file)? != self.stamp
        {
            return Err(changed().at(self.path.display()));
        }
        #[cfg(windows)]
        platform::verify_private_inherited_file(&self.file)?;
        Ok(())
    }
}

pub(super) fn write_archive(
    path: &str,
    operation_id: &str,
    before: &str,
    expected_events: u64,
    cancel: &Cancellation,
    mut load: impl FnMut(u64) -> Result<Vec<JobEvent>>,
) -> Result<PublishedArchive> {
    cancel.check()?;
    let path = Path::new(path);
    if !path.is_absolute() {
        return Err(invalid("作业日志归档须使用绝对路径"));
    }
    let path = fs::absolute(path)?;
    let directory = path.parent().ok_or_else(|| invalid("归档父目录无效"))?;
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| name.ends_with(".jsonl.gz"))
        .ok_or_else(|| invalid("归档文件名须以 .jsonl.gz 结尾"))?;
    let name = RelPath::new(name)?;
    let before = OffsetDateTime::parse(before, &Rfc3339)
        .map_err(|_| invalid("作业日志归档截点须为 RFC 3339 时间"))?
        .to_offset(UtcOffset::UTC)
        .format(&Rfc3339)
        .map_err(|_| invalid("作业日志归档截点无法表示为 UTC 时间"))?;
    let header = Header {
        format: FORMAT,
        version: 1,
        before,
        events: expected_events,
        operation_id,
    };

    let root = Root::open(directory)?;
    let path = root.path.join(name.as_str());
    check_missing(&root, &name)?;
    let mut staged = Staging::new(&root)?;
    let source = staged.name.join(STAGED_FILENAME)?;
    let mut expected = None;
    let identity = root.create_streamed(&source, |output| {
        staged.file_identity = Some(file_identity(output)?);
        staged.open_dir()?;
        #[cfg(windows)]
        platform::verify_private_inherited_file(output)?;
        let hashed = HashStream::new(output);
        let mut encoder = GzEncoder::new(hashed, Compression::default());
        write_json_line(&mut encoder, &header)?;
        let mut after = 0;
        let mut written = 0;
        loop {
            cancel.check()?;
            let events = load(after)?;
            if events.is_empty() {
                break;
            }
            for event in events {
                cancel.check()?;
                if event.id <= after || written == expected_events {
                    return Err(changed());
                }
                write_json_line(&mut encoder, &event)?;
                after = event.id;
                written += 1;
            }
        }
        if written != expected_events {
            return Err(changed());
        }
        expected = Some(encoder.finish()?.finish());
        Ok(())
    })?;
    let expected = expected.expect("streamed archive writer ran");
    let mut file = root.open_streamed(&source)?;
    let before_publish = FileStamp::read(&file)?;
    if file_identity(&file)? != identity || before_publish.bytes != expected.bytes {
        return Err(changed());
    }
    verify_archive(&mut file, &expected, expected_events, cancel)?;
    if FileStamp::read(&file)? != before_publish {
        return Err(changed());
    }
    check_missing(&root, &name)?;
    cancel.check()?;
    root.publish_streamed(&source, &name, &identity)?;
    let stamp = FileStamp::read(&file)?;
    if stamp.bytes != before_publish.bytes || stamp.modified != before_publish.modified {
        return Err(changed());
    }
    drop(staged);
    let archive = PublishedArchive {
        path,
        sha256: expected.sha256,
        bytes: expected.bytes,
        root,
        name,
        identity,
        stamp,
        file,
    };
    archive.revalidate()?;
    cancel.check()?;
    Ok(archive)
}

fn check_missing(root: &Root, name: &RelPath) -> Result<()> {
    if root.entry_metadata(name)?.is_some() {
        return Err(YssError::new(ErrorCode::Conflict, "作业日志归档目标已存在").at(name));
    }
    Ok(())
}

fn write_json_line(writer: &mut impl Write, value: &impl Serialize) -> Result<()> {
    serde_json::to_writer(&mut *writer, value).map_err(io::Error::from)?;
    writer.write_all(b"\n")?;
    Ok(())
}

fn verify_archive(
    file: &mut File,
    expected: &ArchiveDigest,
    expected_events: u64,
    cancel: &Cancellation,
) -> Result<()> {
    // The compressed digest authenticates the serialized header and events. Counting
    // line separators also verifies the record count without allocating a JSON line.
    let hashed = HashStream::new(file.take(expected.bytes));
    let mut decoder = GzDecoder::new(BufReader::new(hashed));
    let mut buffer = [0; 64 * 1024];
    let mut lines = 0_u64;
    let mut last = None;
    loop {
        cancel.check()?;
        let count = decoder.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        let chunk = &buffer[..count];
        lines += chunk.iter().filter(|&&byte| byte == b'\n').count() as u64;
        if lines.saturating_sub(1) > expected_events {
            return Err(digest_mismatch());
        }
        last = chunk.last().copied();
    }
    let mut input = decoder.into_inner();
    if last != Some(b'\n')
        || lines.checked_sub(1) != Some(expected_events)
        || !input.fill_buf()?.is_empty()
        || input.into_inner().finish() != *expected
    {
        return Err(digest_mismatch());
    }
    Ok(())
}

#[derive(PartialEq, Eq)]
struct ArchiveDigest {
    sha256: String,
    bytes: u64,
}

struct HashStream<T> {
    inner: T,
    hash: Sha256,
    bytes: u64,
}

impl<T> HashStream<T> {
    fn new(inner: T) -> Self {
        Self {
            inner,
            hash: Sha256::new(),
            bytes: 0,
        }
    }

    fn finish(self) -> ArchiveDigest {
        ArchiveDigest {
            sha256: format!("{:x}", self.hash.finalize()),
            bytes: self.bytes,
        }
    }

    fn record_bytes(&mut self, bytes: &[u8]) {
        self.hash.update(bytes);
        self.bytes += bytes.len() as u64;
    }
}

impl<T: Read> Read for HashStream<T> {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        let read = self.inner.read(bytes)?;
        self.record_bytes(&bytes[..read]);
        Ok(read)
    }
}

impl<T: Write> Write for HashStream<T> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let written = self.inner.write(bytes)?;
        self.record_bytes(&bytes[..written]);
        Ok(written)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

#[derive(PartialEq, Eq)]
struct FileStamp {
    bytes: u64,
    modified: SystemTime,
    #[cfg(unix)]
    change_time: (i64, i64),
}

impl FileStamp {
    fn read(file: &File) -> Result<Self> {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        let metadata = file.metadata()?;
        Ok(Self {
            bytes: metadata.len(),
            modified: metadata.modified()?,
            #[cfg(unix)]
            change_time: (metadata.ctime(), metadata.ctime_nsec()),
        })
    }
}

struct Staging<'a> {
    root: &'a Root,
    name: RelPath,
    identity: FileIdentity,
    file_identity: Option<FileIdentity>,
}

impl<'a> Staging<'a> {
    fn new(root: &'a Root) -> Result<Self> {
        let name = RelPath::new(format!(
            ".yss-job-event-archive-{}.partial",
            fs::unique_id()?
        ))?;
        let identity = root.create_private_dir(&name)?;
        Ok(Self {
            root,
            name,
            identity,
            file_identity: None,
        })
    }

    fn open_dir(&self) -> Result<Dir> {
        let dir = self.root.open_dir(&self.name)?;
        if platform::identity_dir(&dir)? != self.identity {
            return Err(changed().at(&self.name));
        }
        Ok(dir)
    }
}

impl Drop for Staging<'_> {
    fn drop(&mut self) {
        let Ok(dir) = self.open_dir() else {
            return;
        };
        // Remove only the file created by this operation, without buffering it.
        if let Some(identity) = &self.file_identity {
            let _ = remove_staged_file(&dir, identity);
        }
        drop(dir);
        let _ = self.root.remove(
            &self.name,
            &FileSnapshot::Directory {
                identity: self.identity.clone(),
            },
        );
    }
}

#[cfg(unix)]
fn remove_staged_file(dir: &Dir, identity: &FileIdentity) -> io::Result<()> {
    if platform::identity_at(dir, STAGED_FILENAME)? == *identity {
        dir.remove_file(STAGED_FILENAME)?;
    }
    Ok(())
}

#[cfg(windows)]
fn remove_staged_file(dir: &Dir, identity: &FileIdentity) -> io::Result<()> {
    let file = platform::open_verified_entry(dir, STAGED_FILENAME, false, true)?;
    platform::verify_cleanup_entry(&file, identity, false)?;
    platform::unlink_verified_entry(&file, false)
}

fn file_identity(file: &File) -> Result<FileIdentity> {
    Ok(platform::identity_file(&CapFile::from_std(
        file.try_clone()?,
    ))?)
}

fn invalid(message: &str) -> YssError {
    YssError::new(ErrorCode::InvalidInput, message)
}

fn changed() -> YssError {
    YssError::new(ErrorCode::ConcurrentChange, "作业日志或归档在操作期间改变")
}

fn digest_mismatch() -> YssError {
    YssError::new(
        ErrorCode::DigestMismatch,
        "作业日志归档的摘要或记录数不匹配",
    )
}
