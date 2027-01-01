//! Keep the selected file read-only. Windows Media Foundation receives a
//! separate, bounded copy under the application's authorized data root.
use super::*;
use crate::copy_marker::{self, FLAGS as COPY_ATTRIBUTES};
use std::{
    collections::VecDeque,
    fs::{self, OpenOptions},
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsHandle,
    },
};
use windows_sys::Win32::{
    Foundation::ERROR_SHARING_VIOLATION, Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT,
};
use winx::{
    file::{AccessMode as Access, Flags, ShareMode as Share, get_file_path, reopen_file},
    winapi_util::file::{information, typ},
};

// Only a canonical path supplied by NSH or the OS may have a verbatim
// prefix. A mapped share resolved to \\?\UNC\... still fails windows_path.
pub(super) fn normalized(path: &Path) -> Option<String> {
    let raw = path.to_str()?;
    let text = raw.strip_prefix(r"\\?\").unwrap_or(raw);
    windows_path(text).then(|| text.replace('/', "\\").to_ascii_lowercase())
}

pub(super) fn same_path(a: &Path, b: &Path) -> bool {
    matches!((normalized(a), normalized(b)), (Some(a), Some(b)) if a == b)
}

pub(super) fn selected_path(input: &Path, real: &Path, target: &Path) -> Result<PathBuf, JsError> {
    let selected = normalized(input).ok_or_else(refused)?;
    let directory = normalized(target).ok_or_else(refused)?;
    if !same_path(input, real) || selected.starts_with(&(directory + "\\")) {
        return Err(refused());
    }
    // Keep the original spelling so an alias cannot hide a reparse point.
    Ok(input.to_path_buf())
}

fn checked(file: &File, path: &Path, dir: bool) -> io::Result<()> {
    let meta = file.metadata()?;
    if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || (dir && !meta.is_dir())
        || (!dir && !meta.is_file())
        || !typ(file)?.is_disk()
        || !same_path(path, &get_file_path(file)?)
    {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

// Pin each directory while opening its child. No directory listing access
// is requested here. Denying delete sharing prevents renames during use.
fn pin(directory: &Path, create_private: bool) -> io::Result<Vec<File>> {
    let mut options = OpenOptions::new();
    options
        .access_mode((Access::FILE_READ_ATTRIBUTES | Access::FILE_TRAVERSE).bits())
        .share_mode((Share::FILE_SHARE_READ | Share::FILE_SHARE_WRITE).bits())
        .custom_flags(
            (Flags::FILE_FLAG_BACKUP_SEMANTICS | Flags::FILE_FLAG_OPEN_REPARSE_POINT).bits(),
        );
    let mut held = Vec::new();
    let parts: Vec<_> = directory
        .ancestors()
        .filter(|p| p.parent().is_some())
        .collect();
    for path in parts.into_iter().rev() {
        let file = match options.open(path) {
            Err(e)
                if e.kind() == io::ErrorKind::NotFound
                    && create_private
                    && (path == directory || Some(path) == directory.parent()) =>
            {
                match fs::create_dir(path) {
                    Ok(()) => {}
                    Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
                    Err(e) => return Err(e),
                }
                options.open(path)?
            }
            result => result?,
        };
        checked(&file, path, true)?;
        held.push(file);
    }
    Ok(held)
}

pub(super) fn open_readonly(path: &Path) -> io::Result<File> {
    let _parents = pin(path.parent().ok_or(io::ErrorKind::InvalidInput)?, false)?;
    let file = OpenOptions::new()
        .read(true)
        .share_mode(Share::FILE_SHARE_READ.bits())
        .custom_flags(Flags::FILE_FLAG_OPEN_REPARSE_POINT.bits())
        .open(path)?;
    checked(&file, path, false)?;
    Ok(file)
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Identity {
    volume: u64,
    index: u64,
    created: Option<u64>,
}

fn identity(file: &File, path: &Path) -> io::Result<Identity> {
    checked(file, path, false)?;
    let info = information(file)?;
    if info.number_of_links() != 1 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(Identity {
        volume: info.volume_serial_number(),
        index: info.file_index(),
        created: info.creation_time(),
    })
}

// The first open fails while another instance owns the copy or a player
// still reads it. Reopen the validated handle for delete-on-close, never
// issue a separate pathname deletion that might target a replacement.
fn reclaim(path: &Path, expected: Option<Identity>) -> io::Result<()> {
    let file = OpenOptions::new()
        .access_mode((Access::FILE_READ_ATTRIBUTES | Access::DELETE).bits())
        .share_mode(Share::FILE_SHARE_DELETE.bits())
        .custom_flags(Flags::FILE_FLAG_OPEN_REPARSE_POINT.bits())
        .open(path)?;
    let id = identity(&file, path)?;
    // A live lease has a stronger identity than attributes. Always release
    // our own file, even if its volume did not preserve indexing hints.
    let ours = match expected {
        Some(old) => old == id,
        None => file.metadata()?.file_attributes() & COPY_ATTRIBUTES == COPY_ATTRIBUTES,
    };
    if !ours {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    reopen_file(
        file.as_handle(),
        Access::DELETE,
        Share::FILE_SHARE_DELETE,
        Flags::FILE_FLAG_DELETE_ON_CLOSE,
    )?;
    Ok(())
}

// An asynchronous decoder may still have the last track open. Record only
// identities and private paths, never the decoder or a file handle. The
// journal belongs to this VM and never authorizes deletion after a restart.
#[derive(Clone, Default)]
pub(super) struct DelayedCopies(Arc<Mutex<VecDeque<(PathBuf, Identity)>>>);

impl DelayedCopies {
    fn reclaim(&self, path: &Path, id: Identity) {
        let Err(error) = reclaim(path, Some(id)) else {
            return;
        };
        if error.raw_os_error() == Some(ERROR_SHARING_VIOLATION as i32)
            && let Ok(mut pending) = self.0.lock()
        {
            if pending.len() >= 32 {
                pending.pop_front();
            }
            pending.push_back((path.to_owned(), id));
        }
    }

    fn take(&self, path: &Path) -> Option<Identity> {
        let mut pending = self.0.lock().ok()?;
        let index = pending.iter().position(|(old, _)| same_path(old, path))?;
        pending.remove(index).map(|(_, id)| id)
    }
}

fn sweep(directory: &Path, delayed: &DelayedCopies) -> io::Result<()> {
    for row in fs::read_dir(directory)? {
        let row = row?;
        if row.file_name().to_str().is_some_and(staged_name) {
            let path = row.path();
            if let Some(id) = delayed.take(&path) {
                delayed.reclaim(&path, id);
            } else {
                let _ = reclaim(&path, None);
            }
        }
    }
    Ok(())
}

pub(super) struct Lease {
    pub(super) info: PreparedAudio,
    path: PathBuf,
    id: Identity,
    file: Option<File>,
    delayed: DelayedCopies,
    _parents: Vec<File>,
}

impl Drop for Lease {
    fn drop(&mut self) {
        drop(self.file.take());
        // A decoder may close asynchronously. On the next prepare, sweep
        // also handles this case and files left by an interrupted process.
        self.delayed.reclaim(&self.path, self.id);
    }
}

pub(super) fn stage(
    request: &Request,
    mut source: File,
    size: u64,
    delayed: &DelayedCopies,
    current: impl Fn() -> Result<(), JsError>,
) -> Result<Lease, JsError> {
    let (name, info) = ticket(request)?;
    let path = request.target.join(name);
    let parents = pin(&request.target, true).map_err(|_| failure())?;
    sweep(&request.target, delayed).map_err(|_| failure())?;
    current()?;
    let writer = OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .attributes(COPY_ATTRIBUTES)
        .share_mode(Share::FILE_SHARE_READ.bits())
        .custom_flags(Flags::FILE_FLAG_OPEN_REPARSE_POINT.bits())
        .open(&path)
        .map_err(|_| failure())?;
    let id = identity(&writer, &path).map_err(|_| failure())?;
    let mut lease = Lease {
        info,
        path,
        id,
        file: Some(writer),
        delayed: delayed.clone(),
        _parents: parents,
    };
    let writer = lease.file.as_mut().ok_or_else(failure)?;
    // A volume that lacks indexing flags must still support normal playback.
    // Unmarked files never qualify for a later attribute-only sweep.
    let _ = copy_marker::apply(writer);
    copy_contents(&mut source, writer, size, current)?;
    if source.metadata().map_err(|_| failure())?.len() != size
        || writer.metadata().map_err(|_| failure())?.len() != size
        || identity(writer, &lease.path).map_err(|_| failure())? != id
    {
        return Err(failure());
    }

    // Hand the write handle off to a read-only guard before returning the
    // URL. Keep delete sharing disabled throughout, including the handoff.
    let reader = reopen_file(
        writer.as_handle(),
        Access::GENERIC_READ,
        Share::FILE_SHARE_READ | Share::FILE_SHARE_WRITE,
        Flags::empty(),
    )
    .map_err(|_| failure())?;
    lease.file = Some(reader);
    let reader = reopen_file(
        lease.file.as_ref().ok_or_else(failure)?.as_handle(),
        Access::GENERIC_READ,
        Share::FILE_SHARE_READ,
        Flags::empty(),
    )
    .map_err(|_| failure())?;
    lease.file = Some(reader);
    Ok(lease)
}

#[cfg(test)]
#[path = "stage_windows_tests.rs"]
mod tests;
