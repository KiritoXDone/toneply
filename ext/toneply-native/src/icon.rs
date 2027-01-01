//! Change this process's Dock icon without touching Launch Services or the
//! signed application. No path, arbitrary data or selector crosses the bridge.
use nsh_core::element::module;

/// Updates only the current application’s Dock icon on macOS.
#[module]
pub struct DockIcon;

#[module]
impl DockIcon {
    /// Apply a bundled icon on the AppKit thread without blocking the JS engine.
    pub async fn apply(name: String) -> bool {
        #[cfg(target_os = "macos")]
        {
            mac::apply(&name).await
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = name;
            false
        }
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use dispatch2::DispatchQueue;
    use objc2::{AnyThread, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::NSData;
    use tokio::sync::oneshot;

    fn source(name: &str) -> Option<&'static [u8]> {
        match name {
            "ink" => Some(include_bytes!("../icons/Ink.icns")),
            "ivory" => Some(include_bytes!("../icons/Ivory.icns")),
            "vermilion" => Some(include_bytes!("../icons/Vermilion.icns")),
            _ => None,
        }
    }

    pub(super) async fn apply(name: &str) -> bool {
        let Some(bytes) = source(name) else {
            return false;
        };
        let (send, read) = oneshot::channel();
        DispatchQueue::main().exec_async(move || {
            let _ = send.send(update(bytes));
        });
        read.await.unwrap_or(false)
    }

    fn update(bytes: &[u8]) -> bool {
        let Some(main) = MainThreadMarker::new() else {
            return false;
        };
        let data = NSData::with_bytes(bytes);
        let Some(image) = NSImage::initWithData(NSImage::alloc(), &data) else {
            return false;
        };
        if !image.isValid() {
            return false;
        }
        let app = NSApplication::sharedApplication(main);
        // SAFETY: objc2 marks this setter unsafe because it might not accept
        // nil. Pass a validated, retained NSImage on the main queue, never nil.
        #[allow(unsafe_code)]
        unsafe {
            app.setApplicationIconImage(Some(&image))
        };
        app.applicationIconImage().is_some()
    }

    #[cfg(test)]
    mod tests {
        use super::source;

        #[test]
        fn accepts_only_the_three_bundled_icons() {
            for key in ["ink", "ivory", "vermilion"] {
                let bytes = source(key).unwrap();
                assert_eq!(&bytes[..4], b"icns");
                let size = u32::from_be_bytes(bytes[4..8].try_into().unwrap());
                assert_eq!(size as usize, bytes.len());
            }
            for key in [
                "",
                "blue",
                "Ink",
                "../icons/Ink.icns",
                "file:///tmp/other.icns",
            ] {
                assert!(source(key).is_none());
            }
        }
    }
}
