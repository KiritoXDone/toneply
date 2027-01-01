//! APFS clone when available, otherwise stream from the same descriptor.
use super::*;
use rustix::fs::{self, AtFlags, CloneFlags, Dir, Mode, OFlags};
use std::os::unix::fs::MetadataExt;

pub(super) fn open_readonly(path: &Path) -> io::Result<File> {
    let flags = OFlags::RDONLY | OFlags::NOFOLLOW_ANY | OFlags::NONBLOCK | OFlags::CLOEXEC;
    Ok(File::from(fs::open(path, flags, Mode::empty())?))
}

fn directory(target: &Path) -> io::Result<File> {
    let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW_ANY | OFlags::CLOEXEC;
    let base = target.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let make = |parent: &std::os::fd::OwnedFd, name: &std::ffi::OsStr| match fs::mkdirat(
        parent,
        name,
        Mode::RWXU,
    ) {
        Ok(()) | Err(rustix::io::Errno::EXIST) => Ok(()),
        Err(e) => Err(e),
    };
    let parent = match fs::open(base, flags, Mode::empty()) {
        Err(rustix::io::Errno::NOENT) => {
            // Search-only access to the host's existing parent, never list
            // it or create anything other than the approved data root.
            let search = OFlags::from_bits_retain(libc::O_SEARCH as _)
                | OFlags::NOFOLLOW_ANY
                | OFlags::CLOEXEC;
            let host = fs::open(
                base.parent().ok_or(io::ErrorKind::InvalidInput)?,
                search,
                Mode::empty(),
            )?;
            let name = base.file_name().ok_or(io::ErrorKind::InvalidInput)?;
            make(&host, name)?;
            fs::openat(&host, name, flags, Mode::empty())?
        }
        opened => opened?,
    };
    make(&parent, DIRECTORY.as_ref())?;
    let dir = File::from(fs::openat(&parent, DIRECTORY, flags, Mode::empty())?);
    let meta = dir.metadata()?;
    if meta.uid() != rustix::process::geteuid().as_raw() || meta.mode() & 0o777 != 0o700 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(dir)
}

pub(super) struct Lease {
    pub(super) info: PreparedAudio,
    dir: File,
    file: File,
    name: String,
}

impl Drop for Lease {
    fn drop(&mut self) {
        unlink_own(&self.dir, &self.name, &self.file);
    }
}

fn owned_regular(entry: &fs::Stat) -> bool {
    entry.st_uid == rustix::process::geteuid().as_raw()
        && entry.st_nlink == 1
        && fs::FileType::from_raw_mode(entry.st_mode).is_file()
}

fn same_copy(dir: &File, name: &str, file: &File) -> bool {
    matches!((fs::statat(dir, name, AtFlags::SYMLINK_NOFOLLOW), fs::fstat(file)),
        (Ok(entry), Ok(held)) if owned_regular(&held)
            && entry.st_dev == held.st_dev && entry.st_ino == held.st_ino)
}

fn unlink_own(dir: &File, name: &str, file: &File) {
    if same_copy(dir, name, file) {
        let _ = fs::unlinkat(dir, name, AtFlags::empty());
    }
}

fn open_copy(dir: &File, name: &str) -> io::Result<File> {
    let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC;
    Ok(File::from(fs::openat(dir, name, flags, Mode::empty())?))
}

// A crash releases the lease's flock. A separate directory lock covers
// the short interval between creating each file and locking it.
fn sweep(dir: &File) -> io::Result<()> {
    for row in Dir::read_from(dir)? {
        let row = row?;
        let Some(name) = row.file_name().to_str().ok() else {
            continue;
        };
        if staged_name(name)
            && fs::statat(dir, name, AtFlags::SYMLINK_NOFOLLOW).is_ok_and(|m| owned_regular(&m))
            && let Ok(file) = open_copy(dir, name)
            && file.try_lock().is_ok()
        {
            unlink_own(dir, name, &file);
        }
    }
    Ok(())
}

pub(super) fn stage(
    request: &Request,
    source: File,
    size: u64,
    current: impl Fn() -> Result<(), JsError>,
) -> Result<Lease, JsError> {
    stage_with_clone(request, source, size, current, true)
}

fn stage_with_clone(
    request: &Request,
    mut source: File,
    size: u64,
    current: impl Fn() -> Result<(), JsError>,
    try_clone: bool,
) -> Result<Lease, JsError> {
    let (name, info) = ticket(request)?;
    let dir = directory(&request.target).map_err(|_| failure())?;
    dir.lock().map_err(|_| failure())?;
    sweep(&dir).map_err(|_| failure())?;
    current()?;

    let cloned = try_clone
        && fs::fclonefileat(&source, &dir, name.as_str(), CloneFlags::NOOWNERCOPY).is_ok();
    let file = if cloned {
        open_copy(&dir, &name).map_err(|_| failure())?
    } else {
        let flags =
            OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC;
        File::from(
            fs::openat(&dir, name.as_str(), flags, Mode::RUSR | Mode::WUSR)
                .map_err(|_| failure())?,
        )
    };
    // Cloning creates a pathname, then we open it. Never adjust permissions
    // on a link, another user's file, or the source itself.
    let input = fs::fstat(&source).map_err(|_| failure())?;
    let output = fs::fstat(&file).map_err(|_| failure())?;
    if (input.st_dev, input.st_ino) == (output.st_dev, output.st_ino) {
        return Err(refused());
    }
    if !same_copy(&dir, &name, &file) {
        return Err(refused());
    }
    file.try_lock().map_err(|_| failure())?;
    let mut lease = Lease {
        info,
        dir,
        file,
        name,
    };
    lease.dir.unlock().map_err(|_| failure())?;
    fs::fchmod(&lease.file, Mode::RUSR | Mode::WUSR).map_err(|_| failure())?;
    if !cloned {
        copy_contents(&mut source, &mut lease.file, size, current)?;
    }
    if !same_copy(&lease.dir, &lease.name, &lease.file)
        || source.metadata().map_err(|_| failure())?.len() != size
        || lease.file.metadata().map_err(|_| failure())?.len() != size
    {
        return Err(failure());
    }
    Ok(lease)
}

#[cfg(test)]
#[path = "stage_tests.rs"]
mod tests;
