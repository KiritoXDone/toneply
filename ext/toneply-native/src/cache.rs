//! Keep the host's normal image loader, leases and eviction policy. These
//! controls change only our process's in-memory limits, never shared files.
use nsh_core::element::module;
use nsh_core::image::{budget, loader::loader};

const MIB: usize = 1024 * 1024;

/// Applies the artwork budget at window boundaries, outside the audio path.
#[module]
pub struct ArtworkCache;

#[module]
impl ArtworkCache {
    /// Active leases (a visible mini cover, for example) survive eviction.
    pub fn set_browsing(browsing: bool) {
        if browsing {
            budget().set_limit(18 * MIB);
            loader().set_encoded_limit(2 * MIB);
        } else {
            loader().set_encoded_limit(0);
            budget().set_limit(0);
            budget().clear();
        }
    }

    /// Release unused images and ask NSH to return idle allocator pages.
    pub fn release_unused() {
        loader().clear();
        budget().clear();
    }
}
