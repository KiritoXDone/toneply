#![deny(unsafe_code)]

use nsh_core::prelude::*;
#[forbid(unsafe_code)]
mod cache;
#[cfg(windows)]
mod copy_marker;
mod icon;
mod stage;
#[forbid(unsafe_code)]
mod tags;
#[forbid(unsafe_code)]
mod theme_vm;
#[forbid(unsafe_code)]
mod visualizer;

#[native_module("toneply-native")]
fn native(registry: &mut Registry) {
    registry.module::<stage::StagedAudio>();
    registry.module::<cache::ArtworkCache>();
    registry.module::<icon::DockIcon>();
    registry.module::<theme_vm::ThemeVm>();
    registry.module::<visualizer::AudioVisualizer>();
}
