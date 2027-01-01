use super::*;
use std::cell::Cell;

struct Fixture {
    root: PathBuf,
    source: PathBuf,
    target: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let root = nsh_core::access::canonicalize(&std::env::temp_dir())
            .unwrap()
            .join(format!(
                "toneply-windows-{:016x}",
                getrandom::u64().unwrap()
            ));
        fs::create_dir(&root).unwrap();
        let source = root.join("静音 #1.WAV");
        fs::write(&source, vec![3; 400_000]).unwrap();
        let target = root.join("new-app").join(DIRECTORY);
        Self {
            root,
            source,
            target,
        }
    }

    fn request(&self) -> Request {
        Request {
            source: self.source.clone(),
            target: self.target.clone(),
            extension: "wav".into(),
        }
    }

    fn prepare(&self, session: &Session) -> (String, PathBuf) {
        let audio = session.0.prepare(self.request(), session.0.next()).unwrap();
        assert!(audio.url.starts_with("file:///"));
        let path = nsh_core::access::file_url_path(&audio.url).unwrap();
        assert_eq!(path.parent(), Some(self.target.as_path()));
        (audio.token, path)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn local_drive_identity_and_private_root_exclusion() {
    let input = Path::new(r"C:\Music\one.wav");
    let target = Path::new(r"C:\App\toneply-audio-v1");
    assert!(selected_path(input, Path::new(r"\\?\C:\Music\one.wav"), target).is_ok());
    for real in [
        r"D:\Music\one.wav",
        r"\\?\UNC\share\one.wav",
        r"C:\Music\other.wav",
    ] {
        assert!(selected_path(input, Path::new(real), target).is_err());
    }
    let private = Path::new(r"c:/APP/Toneply-Audio-v1/file.wav");
    assert!(selected_path(private, private, target).is_err());
}

#[test]
fn first_run_creates_only_approved_directories_and_keeps_the_source_read_only() {
    let f = Fixture::new();
    let (read, _) = open_source(&f.source).unwrap();
    assert!(OpenOptions::new().write(true).open(&f.source).is_err());
    drop(read);
    let session = Session::default();
    let (token, copy) = f.prepare(&session);
    assert_ne!(copy, f.source);
    assert_eq!(fs::read(&copy).unwrap(), vec![3; 400_000]);
    assert!(OpenOptions::new().write(true).open(&copy).is_err());
    session.0.release("wrong");
    assert!(copy.exists());
    session.0.release(&token);
    session.0.release(&token);
    assert!(!copy.exists());
    assert_eq!(fs::read(&f.source).unwrap(), vec![3; 400_000]);
    let missing = f.root.join("absent/extra").join(DIRECTORY);
    assert!(pin(&missing, true).is_err());
    assert!(!f.root.join("absent").exists());
}

#[test]
fn sweep_never_interrupts_another_instance_or_a_decoder_closing_late() {
    let f = Fixture::new();
    let first = Session::default();
    let second = Session::default();
    let (token, copy) = f.prepare(&first);
    let (_, other) = f.prepare(&second);
    assert!(copy.exists() && other.exists());
    let mut player = OpenOptions::new()
        .read(true)
        .share_mode(Share::FILE_SHARE_READ.bits())
        .open(&copy)
        .unwrap();
    first.0.release(&token);
    let (new_token, next) = f.prepare(&first);
    first.0.release(&token);
    let mut bytes = [0; 16];
    player.read_exact(&mut bytes).unwrap();
    assert_eq!(bytes, [3; 16]);
    assert!(copy.exists() && other.exists() && next.exists());
    drop(player);
    first.0.release(&new_token);
    assert!(!next.exists());
    let (_, last) = f.prepare(&first);
    assert!(!copy.exists() && other.exists() && last.exists());
    first.close();
    second.close();
    assert!(!last.exists() && !other.exists());
}

#[test]
fn a_marked_orphan_can_be_swept_without_deleting_a_hidden_neighbor() {
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_HIDDEN;
    let f = Fixture::new();
    let (source, size) = open_source(&f.source).unwrap();
    let mut lease = stage(
        &f.request(),
        source,
        size,
        &DelayedCopies::default(),
        || Ok(()),
    )
    .unwrap();
    let path = lease.path.clone();
    let neighbor = f.target.join(format!("clip-{:032x}.wav", 42));
    let mut note = OpenOptions::new()
        .write(true)
        .create_new(true)
        .attributes(FILE_ATTRIBUTE_HIDDEN)
        .open(&neighbor)
        .unwrap();
    note.write_all(b"unrelated").unwrap();
    let flags = note.metadata().unwrap().file_attributes();
    drop(note);
    // A live decoder still owns the real copy. A plain hidden file never
    // qualifies solely on the basis of its name and hidden attribute.
    sweep(&f.target, &DelayedCopies::default()).unwrap();
    assert!(path.exists());
    if flags & COPY_ATTRIBUTES != COPY_ATTRIBUTES {
        assert_eq!(fs::read(&neighbor).unwrap(), b"unrelated");
    }
    let marked =
        fs::metadata(&path).unwrap().file_attributes() & COPY_ATTRIBUTES == COPY_ATTRIBUTES;
    drop(lease.file.take());
    sweep(&f.target, &DelayedCopies::default()).unwrap();
    assert_eq!(path.exists(), !marked);
    drop(lease);
    assert!(!path.exists());
}

#[test]
fn delayed_reclaim_checks_identity_and_never_relies_on_indexing_hints() {
    let f = Fixture::new();
    fs::create_dir_all(&f.target).unwrap();
    let pending = DelayedCopies::default();
    let path = f.target.join(format!("clip-{:032x}.wav", 9));
    let hold_open = || {
        let file = OpenOptions::new()
            .read(true)
            .share_mode(Share::FILE_SHARE_READ.bits())
            .open(&path)
            .unwrap();
        let id = identity(&file, &path).unwrap();
        pending.reclaim(&path, id);
        assert_eq!(pending.0.lock().unwrap().len(), 1);
        file
    };
    fs::write(&path, b"unmarked").unwrap();
    let held = hold_open();
    sweep(&f.target, &pending).unwrap();
    assert!(path.exists());
    drop(held);
    sweep(&f.target, &DelayedCopies::default()).unwrap();
    assert!(path.exists());
    sweep(&f.target, &pending).unwrap();
    assert!(!path.exists());
    assert!(pending.0.lock().unwrap().is_empty());

    fs::write(&path, b"second copy").unwrap();
    drop(hold_open());
    fs::rename(&path, f.target.join("moved.wav")).unwrap();
    fs::write(&path, b"different file").unwrap();
    sweep(&f.target, &pending).unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"different file");
    assert!(pending.0.lock().unwrap().is_empty());
}

#[test]
fn cancelled_copy_does_not_leave_a_partial_file() {
    let f = Fixture::new();
    let (file, size) = open_source(&f.source).unwrap();
    let calls = Cell::new(0);
    let result = stage(&f.request(), file, size, &DelayedCopies::default(), || {
        calls.set(calls.get() + 1);
        if calls.get() == 3 {
            Err(cancelled())
        } else {
            Ok(())
        }
    });
    assert_eq!(result.err().unwrap().code(), Some("ERR_AUDIO_CANCELLED"));
    assert_eq!(fs::read_dir(&f.target).unwrap().count(), 0);
}

#[test]
fn reclaim_refuses_replacements_hard_links_and_unrelated_files() {
    let f = Fixture::new();
    let (file, size) = open_source(&f.source).unwrap();
    let mut lease = stage(&f.request(), file, size, &DelayedCopies::default(), || {
        Ok(())
    })
    .unwrap();
    let path = lease.path.clone();
    // Simulate replacement between releasing a read handle and reclamation.
    drop(lease.file.take());
    fs::rename(&path, f.target.join("moved.wav")).unwrap();
    let mut replacement = OpenOptions::new()
        .write(true)
        .create_new(true)
        .attributes(windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_NORMAL)
        .open(&path)
        .unwrap();
    replacement.write_all(b"replacement").unwrap();
    drop(replacement);
    drop(lease);
    assert_eq!(fs::read(&path).unwrap(), b"replacement");
    let link = f.target.join(format!("clip-{:032x}.wav", 7));
    fs::hard_link(&f.source, &link).unwrap();
    let note = f.target.join("clip-other.wav");
    fs::write(&note, b"keep").unwrap();
    let session = Session::default();
    let _ = f.prepare(&session);
    assert!(link.exists() && note.exists() && f.source.exists());
    assert_eq!(fs::read(&path).unwrap(), b"replacement");
}

#[test]
fn reject_reparse_points_when_the_host_permits_link_creation() {
    let f = Fixture::new();
    let link = f.root.join("linked");
    match std::os::windows::fs::symlink_dir(&f.root, &link) {
        Ok(()) => {}
        // Creating a symbolic link can require Developer Mode.
        Err(e) if e.raw_os_error() == Some(1314) => return,
        Err(e) => panic!("{e}"),
    }
    assert!(pin(&link.join("app").join(DIRECTORY), true).is_err());
    assert!(!f.root.join("app").exists());
    assert!(open_source(&link.join(f.source.file_name().unwrap())).is_err());
}

#[test]
fn trusted_verbatim_data_dir_does_not_authorize_an_unselected_song() {
    use nsh_core::access::{Access as Grants, Capabilities};

    let f = Fixture::new();
    let data = f.root.canonicalize().unwrap();
    let mut caps = Capabilities::default();
    caps.audio = true;
    caps.fs.read.push("${dataDir}".into());
    caps.fs.write.push("${dataDir}".into());
    let system = System::new(
        Arc::new(Grants {
            declared: caps,
            granted: None,
        }),
        Some(data),
        Default::default(),
        Default::default(),
    );
    assert!(same_path(
        &destination(&system).unwrap(),
        &f.root.join(DIRECTORY)
    ));
    let result = Request::authorize(f.source.to_str().unwrap(), &system);
    assert_eq!(result.err().unwrap().code(), Some("ERR_ACCESS_DENIED"));
}
