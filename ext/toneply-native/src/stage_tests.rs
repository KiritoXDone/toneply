use super::*;
use std::{
    cell::Cell,
    fs as disk,
    os::unix::fs::{PermissionsExt, symlink},
};

struct Fixture(Request);
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().canonicalize().unwrap().join(format!(
            "toneply-stage-test-{:016x}",
            getrandom::u64().unwrap()
        ));
        disk::create_dir(&root).unwrap();
        let source = root.join("静音 #1.WAV");
        disk::write(&source, vec![0; 400_000]).unwrap();
        Self(Request {
            source,
            target: root.join(DIRECTORY),
            extension: "wav".into(),
        })
    }
    fn make(&self, clone: bool) -> Lease {
        let (source, size) = open_source(&self.0.source).unwrap();
        stage_with_clone(&self.0, source, size, || Ok(()), clone).unwrap()
    }
    fn count(&self) -> usize {
        disk::read_dir(&self.0.target).unwrap().count()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = disk::remove_dir_all(self.0.target.parent().unwrap());
    }
}

#[test]
fn private_copy_never_changes_original_and_old_token_cannot_remove_next() {
    let f = Fixture::new();
    disk::set_permissions(&f.0.source, disk::Permissions::from_mode(0o444)).unwrap();
    let lease = f.make(true);
    let staged = f.0.target.join(&lease.name);
    let source = f.0.source.metadata().unwrap();
    assert_ne!(source.ino(), staged.metadata().unwrap().ino());
    assert_eq!(source.mode() & 0o777, 0o444);
    assert_eq!(staged.metadata().unwrap().mode() & 0o777, 0o600);
    assert_eq!(f.0.target.metadata().unwrap().mode() & 0o777, 0o700);
    assert!(lease.info.url.starts_with("file:///"));
    assert_eq!(
        disk::read(&staged).unwrap(),
        disk::read(&f.0.source).unwrap()
    );
    let old = lease.info.token.clone();
    drop(lease);
    assert!(!staged.exists());
    let session = Session::default();
    let next = f.make(false);
    let token = next.info.token.clone();
    *session.0.active.lock().unwrap() = Some(next);
    session.0.release(&old);
    assert_eq!(f.count(), 1);
    session.0.release(&token);
    session.0.release(&token);
    assert_eq!(f.count(), 0);
    assert_eq!(disk::read(&f.0.source).unwrap(), vec![0; 400_000]);
}

#[test]
fn cancelling_a_request_preserves_the_delivered_lease() {
    let f = Fixture::new();
    let session = Session::default();
    let worker = &session.0;
    let lease = f.make(false);
    let token = lease.info.token.clone();
    let path = f.0.target.join(&lease.name);
    *worker.active.lock().unwrap() = Some(lease);
    let stale = worker.next();
    worker.next();
    let request = Request {
        source: f.0.source.clone(),
        target: f.0.target.clone(),
        extension: f.0.extension.clone(),
    };
    assert!(worker.prepare(request, stale).is_err());
    assert_eq!(f.count(), 1);
    assert!(path.exists());
    worker.release(&token);
    assert!(!path.exists());
}

#[test]
fn fallback_uses_open_descriptor_and_cleans_partial_files() {
    let f = Fixture::new();
    let (fd, size) = open_source(&f.0.source).unwrap();
    disk::rename(&f.0.source, f.0.source.with_extension("old")).unwrap();
    disk::write(&f.0.source, vec![1; size as usize]).unwrap();
    let lease = stage_with_clone(&f.0, fd, size, || Ok(()), false).unwrap();
    assert_eq!(
        disk::read(f.0.target.join(&lease.name)).unwrap(),
        vec![0; size as usize]
    );
    drop(lease);
    let (fd, size) = open_source(&f.0.source).unwrap();
    let calls = Cell::new(0);
    let interrupted = stage_with_clone(
        &f.0,
        fd,
        size,
        || {
            calls.set(calls.get() + 1);
            if calls.get() < 3 {
                Ok(())
            } else {
                Err(cancelled())
            }
        },
        false,
    );
    assert!(interrupted.is_err());
    assert_eq!(f.count(), 0);
}

#[test]
fn sweep_skips_live_lease_unknown_files_and_links() {
    let f = Fixture::new();
    let live = f.make(true);
    let name = |n| f.0.target.join(format!("clip-{n:032x}.wav"));
    let stale = name(1);
    let link = name(2);
    let hard = name(3);
    let uppercase = f.0.target.join("clip-ABCDEF0123456789ABCDEF0123456789.wav");
    disk::write(&uppercase, b"not generated").unwrap();
    disk::write(&stale, b"orphan").unwrap();
    disk::write(f.0.target.join("notes.txt"), b"other").unwrap();
    symlink(&f.0.source, &link).unwrap();
    disk::hard_link(&f.0.source, &hard).unwrap();
    let second = f.make(false);
    assert!(!stale.exists());
    assert_eq!(disk::read(&uppercase).unwrap(), b"not generated");
    assert!(link.is_symlink() && hard.exists() && f.0.target.join("notes.txt").exists());
    assert!(f.0.target.join(&live.name).exists());
    drop((live, second));
    assert_eq!(f.count(), 4);
}

#[test]
fn reject_links_empty_files_and_oversize_input() {
    let f = Fixture::new();
    symlink(f.0.target.parent().unwrap(), &f.0.target).unwrap();
    assert!(directory(&f.0.target).is_err());
    let alias = f.0.source.with_extension("alias");
    symlink(&f.0.source, &alias).unwrap();
    assert!(open_source(&alias).is_err());
    let file = File::create(&f.0.source).unwrap();
    assert!(open_source(&f.0.source).is_err());
    file.set_len(LIMIT).unwrap();
    assert_eq!(open_source(&f.0.source).unwrap().1, LIMIT);
    file.set_len(LIMIT + 1).unwrap();
    assert_eq!(
        open_source(&f.0.source).unwrap_err().code(),
        Some("ERR_AUDIO_TOO_LARGE")
    );
}

#[test]
fn reject_linked_ancestors_fifos_and_shared_staging_directories() {
    let f = Fixture::new();
    let root = f.0.target.parent().unwrap();
    let alias = root.join("alias");
    symlink(root, &alias).unwrap();
    assert!(open_source(&alias.join(f.0.source.file_name().unwrap())).is_err());
    assert!(directory(&alias.join(DIRECTORY)).is_err());
    assert!(!f.0.target.exists());

    // A named pipe masquerading as audio must not wait for a writer.
    let pipe = root.join("not-a-song.wav");
    fs::mkfifoat(fs::CWD, &pipe, Mode::RUSR | Mode::WUSR).unwrap();
    assert!(open_source(&pipe).is_err());
    disk::create_dir(&f.0.target).unwrap();
    disk::set_permissions(&f.0.target, disk::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(
        directory(&f.0.target).unwrap_err().kind(),
        io::ErrorKind::PermissionDenied
    );
}

#[test]
fn first_run_only_creates_the_missing_data_root_and_its_private_child() {
    let f = Fixture::new();
    let root = f.0.target.parent().unwrap();
    let target = root.join("new-app").join(DIRECTORY);
    directory(&target).unwrap();
    assert_eq!(target.metadata().unwrap().mode() & 0o777, 0o700);
    assert!(directory(&root.join("absent/extra").join(DIRECTORY)).is_err());
    assert!(!root.join("absent").exists());
    symlink(root, root.join("linked")).unwrap();
    assert!(directory(&root.join("linked/app").join(DIRECTORY)).is_err());
    assert!(!root.join("app").exists());
}
