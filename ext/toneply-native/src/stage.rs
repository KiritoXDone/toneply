//! Native playback of explicitly selected files. The JS AudioPlayer checks
//! static roots, so it receives a private, short-lived file in the app's data
//! directory. No caller chooses an output path or receives the audio bytes.
#![forbid(unsafe_code)]

use crate::tags::{self, TrackDetails};
use nsh_core::{
    element::{JsError, JsObject, Local, System, blocking, module},
    platform::clipboard::file_url,
};
use std::{
    fs::File,
    io::{self, Read, Write},
    path::{Component, Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[path = "stage_unix.rs"]
mod platform;
#[cfg(windows)]
#[path = "stage_windows.rs"]
mod platform;
use platform::Lease;

const DIRECTORY: &str = "toneply-audio-v1";
const FORMATS: &[&str] = &["mp3", "m4a", "aac", "wav", "flac", "aif", "aiff", "caf"];
const LIMIT: u64 = 1 << 30;

/// An opaque lease on one private, playable copy.
#[derive(Clone, Debug, JsObject)]
pub struct PreparedAudio {
    /// A file URL under the app's own read root.
    pub url: String,
    /// For release only. A stale token never releases another track.
    pub token: String,
}

/// Stages at most one local track per application VM.
#[module]
pub struct StagedAudio;

#[module]
impl StagedAudio {
    /// Consumes an absolute path granted by a user selection or drop.
    pub async fn prepare(path: String, sys: System) -> Result<PreparedAudio, JsError> {
        let request = Request::authorize(&path, &sys)?;
        let worker = sys.locals.get::<Session>().0.clone();
        let revision = worker.next();
        blocking(move || worker.prepare(request, revision))
            .await
            .map_err(|_| failure())?
    }

    /// Stop a queued or in-progress copy. The current decoder's lease stays valid.
    pub fn cancel_pending(sys: System) {
        sys.locals.get::<Session>().0.next();
    }

    /// Only inspects an existing selection. The audio lease remains independent.
    pub async fn details(path: String, side: u32, sys: System) -> Result<TrackDetails, JsError> {
        let request = Request::authorize(&path, &sys)?;
        if !matches!(side, 0 | 128 | 512) {
            return Err(refused());
        }
        blocking(move || {
            let (file, _) = open_source(&request.source)?;
            Ok(tags::read(file, &request.extension, side).unwrap_or_default())
        })
        .await
        .map_err(|_| failure())?
    }

    /// Releases exactly this lease. Repeating a release is harmless.
    pub fn release(token: String, sys: System) {
        sys.locals.get::<Session>().0.release(&token);
    }
}

fn refused() -> JsError {
    JsError::Error("Select a local audio file first".into()).with_code("ERR_ACCESS_DENIED")
}
fn failure() -> JsError {
    JsError::Error("Cannot prepare the selected audio file".into()).with_code("ERR_AUDIO_STAGE")
}
fn cancelled() -> JsError {
    JsError::Error("A newer selection replaced this request".into())
        .with_code("ERR_AUDIO_CANCELLED")
}

struct Request {
    source: PathBuf,
    target: PathBuf,
    extension: String,
}

impl Request {
    fn authorize(path: &str, sys: &System) -> Result<Self, JsError> {
        let input = Path::new(path);
        if !sys.access.allows_audio()
            || !input.is_absolute()
            || path.starts_with("//")
            || path.contains(['\0', '\r', '\n'])
            || input
                .components()
                .any(|c| matches!(c, Component::ParentDir))
        {
            return Err(refused());
        }
        #[cfg(windows)]
        if !windows_path(path) {
            return Err(refused());
        }
        let extension = input
            .extension()
            .and_then(|s| s.to_str())
            .ok_or_else(refused)?
            .to_ascii_lowercase();
        if !FORMATS.contains(&extension.as_str()) {
            return Err(refused());
        }

        // Narrow a clone, preserving VM-local user grants and any host
        // restrictions. A manifest read root alone must never select a song.
        let mut selection = sys.clone();
        Arc::make_mut(&mut selection.access)
            .declared
            .fs
            .read
            .clear();
        let source = selection.readable_file(path).map_err(|_| refused())?;
        let target = destination(sys)?;
        #[cfg(windows)]
        let source = platform::selected_path(input, &source, &target)?;
        if source.starts_with(&target) {
            return Err(refused());
        }
        Ok(Self {
            source,
            target,
            extension,
        })
    }
}

fn destination(sys: &System) -> Result<PathBuf, JsError> {
    let data = sys.data_dir.as_deref().ok_or_else(refused)?;
    #[cfg(windows)]
    if platform::normalized(data).is_none() {
        return Err(refused());
    }
    let approve = |path: &Path, write| {
        sys.access
            .authorize_file_with_paths(path, data, &sys.paths, write)
            .map_err(|_| refused())
    };
    // NSH creates its app data root on first write. Resolve and authorize
    // that host-provided root even on a first run before storage has written.
    let base = approve(data, true)?;
    if std::fs::symlink_metadata(data).is_ok_and(|m| m.is_symlink()) {
        return Err(refused());
    }
    #[cfg(windows)]
    if !platform::same_path(data, &base) {
        return Err(refused());
    }
    let target = base.join(DIRECTORY);
    if approve(&target, false)? != target || approve(&target, true)? != target {
        return Err(refused());
    }
    Ok(target)
}

#[derive(Default)]
struct Session(Arc<Worker>);
impl Local for Session {
    fn close(&self) {
        self.0.next();
        drop(self.0.active.lock().unwrap().take());
    }
}

#[derive(Default)]
struct Worker {
    revision: AtomicU64,
    serial: Mutex<()>,
    active: Mutex<Option<Lease>>,
    #[cfg(windows)]
    delayed: platform::DelayedCopies,
}

impl Worker {
    fn next(&self) -> u64 {
        self.revision.fetch_add(1, Ordering::AcqRel) + 1
    }

    fn release(&self, token: &str) {
        let old = self
            .active
            .lock()
            .unwrap()
            .take_if(|lease| lease.info.token == token);
        drop(old);
    }

    fn prepare(&self, request: Request, revision: u64) -> Result<PreparedAudio, JsError> {
        let current = || {
            if self.revision.load(Ordering::Acquire) == revision {
                Ok(())
            } else {
                Err(cancelled())
            }
        };
        // Serialize only on blocking workers. A skip interrupts copying at
        // the next chunk, without waiting on the VM or holding its state.
        let _serial = self.serial.lock().map_err(|_| failure())?;
        current()?;
        let (source, size) = open_source(&request.source)?;
        current()?;
        let lease = platform::stage(
            &request,
            source,
            size,
            #[cfg(windows)]
            &self.delayed,
            current,
        )?;
        let mut active = self.active.lock().unwrap();
        current()?;
        let info = lease.info.clone();
        let previous = active.replace(lease);
        drop(active);
        drop(previous);
        Ok(info)
    }
}

pub(crate) const DEMO_ASSET: &str = "asset:/assets/FirstPlay/tide.mp3";

/// Check the VM's grant once. The worker opens the descriptor using the
/// same no-follow and size checks as playback, without touching its lease.
pub(crate) fn analysis_source(
    path: &str,
    sys: &System,
) -> Option<Box<dyn FnOnce() -> Option<File> + Send>> {
    if path.is_empty() && sys.access.allows_audio() {
        let base = sys.asset_base.clone()?;
        return Some(Box::new(move || {
            let path = base.asset_file(DEMO_ASSET)?;
            Some(open_source(&path).ok()?.0)
        }));
    }
    let request = Request::authorize(path, sys).ok()?;
    Some(Box::new(move || Some(open_source(&request.source).ok()?.0)))
}

fn open_source(path: &Path) -> Result<(File, u64), JsError> {
    let file = platform::open_readonly(path).map_err(|_| refused())?;
    let meta = file.metadata().map_err(|_| failure())?;
    if !meta.is_file() || meta.len() == 0 {
        return Err(refused());
    }
    if meta.len() > LIMIT {
        return Err(
            JsError::Range("Maximum audio size is 1 GiB".into()).with_code("ERR_AUDIO_TOO_LARGE")
        );
    }
    Ok((file, meta.len()))
}

fn ticket(request: &Request) -> Result<(String, PreparedAudio), JsError> {
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).map_err(|_| failure())?;
    let token = format!("{:032x}", u128::from_le_bytes(random));
    let name = format!("clip-{token}.{}", request.extension);
    let path = request.target.join(&name);
    let url = file_url(path.to_str().ok_or_else(failure)?);
    Ok((name, PreparedAudio { url, token }))
}

fn staged_name(name: &str) -> bool {
    let Some((id, ext)) = name.strip_prefix("clip-").and_then(|s| s.split_once('.')) else {
        return false;
    };
    // ticket() emits lowercase only. Leave lookalike files alone.
    id.len() == 32
        && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        && FORMATS.contains(&ext)
}

fn copy_contents(
    source: &mut File,
    dest: &mut File,
    size: u64,
    current: impl Fn() -> Result<(), JsError>,
) -> Result<(), JsError> {
    let mut remaining = size;
    let mut buffer = vec![0; 128 * 1024];
    while remaining > 0 {
        current()?;
        let n = remaining.min(buffer.len() as u64) as usize;
        source.read_exact(&mut buffer[..n]).map_err(|_| failure())?;
        dest.write_all(&buffer[..n]).map_err(|_| failure())?;
        remaining -= n as u64;
    }
    Ok(())
}

// Validate the original text, before Path::components can discard "." or
// duplicate separators. Only ordinary drive-letter paths may cross the API.
#[cfg(any(windows, test))]
fn windows_path(path: &str) -> bool {
    let [drive, b':', b'\\' | b'/', ..] = path.as_bytes() else {
        return false;
    };
    drive.is_ascii_alphabetic()
        && path[3..].split(['\\', '/']).all(|part| {
            if part.is_empty()
                || part.ends_with(['.', ' '])
                || part.contains(['<', '>', ':', '"', '|', '?', '*'])
                || part.bytes().any(|byte| byte < 32)
            {
                return false;
            }
            let stem = part
                .split('.')
                .next()
                .unwrap_or_default()
                .trim_end()
                .to_ascii_uppercase();
            !matches!(
                stem.as_str(),
                "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$" | "CLOCK$"
            ) && !stem
                .strip_prefix("COM")
                .or_else(|| stem.strip_prefix("LPT"))
                .is_some_and(|s| {
                    matches!(
                        s,
                        "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                    )
                })
        })
}

#[test]
fn windows_accepts_only_plain_local_names() {
    for path in [
        r"D:\静音 #1.WAV",
        "c:/audio/COM10.flac",
        r"E:\Users\AUXiliary\音频.mp3",
    ] {
        assert!(windows_path(path), "{path}");
    }
    for path in [
        "",
        "X:track.mp3",
        "1:/test.wav",
        "file:///C:/test.wav",
        "/C:/test.wav",
        r"\\server\share\track.mp3",
        r"\\.\C:\track.mp3",
        r"\\?\C:\track.mp3",
        r"\\?\UNC\server\track.wav",
        r"C:\audio\track.wav:other.flac",
        "C:/a::DATA.mp3",
        "C:/../x.wav",
        "C:/a/./x.wav",
        "C://a.mp3",
        "C:/a. /x.mp3",
        "C:/a.mp3.",
        "C:/Nul.wav",
        "C:/AUX .mp3",
        "C:/pRn/x.mp3",
        "C:/CoN.mp3",
        "C:/CONOUT$.wav",
        "C:/coM1.mp3",
        "C:/Com¹.wav",
        "C:/LPT²/play.mp3",
        "C:/LPT9 .wav",
        "C:/name?.wav",
        "C:/a\u{1f}.wav",
        "C:/nul\0.wav",
        "文:/a.wav",
    ] {
        assert!(!windows_path(path), "{path}");
    }
}
