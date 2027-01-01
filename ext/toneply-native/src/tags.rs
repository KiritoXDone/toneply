//! Read only a bounded part of a granted file on a worker. Never return
//! embedded file paths, raw pictures, lyrics or arbitrary tag fields to JS.
use image::{ImageFormat, ImageReader, Limits, codecs::jpeg::JpegEncoder};
use lofty::{
    config::{GlobalOptions, ParseOptions, apply_global_options},
    file::{FileType, TaggedFileExt},
    picture::PictureType,
    probe::Probe,
    tag::Accessor,
};
use nsh_core::element::JsObject;
use std::io::{self, BufReader, Cursor, Read, Seek, SeekFrom};

const MIB: usize = 1024 * 1024;
const MAX_PICTURE: usize = 3 * MIB;
const MAX_OUTPUT: usize = 384 * 1024;

#[derive(Debug, Default, JsObject)]
pub struct TrackDetails {
    pub title: String,
    pub artist: String,
    pub album: String,
    /// Opaque JPEG thumbnail or an empty byte array.
    pub jpeg: Vec<u8>,
}

/// The budget spans seeks, including reads near the end of the file.
struct Budget<R> {
    inner: R,
    bytes: usize,
    seeks: usize,
}

impl<R: Read> Read for Budget<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.bytes == 0 && !buf.is_empty() {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let size = self.bytes.min(buf.len());
        let read = self.inner.read(&mut buf[..size])?;
        self.bytes -= read;
        Ok(read)
    }
}

impl<R: Seek> Seek for Budget<R> {
    fn seek(&mut self, from: SeekFrom) -> io::Result<u64> {
        self.seeks = self
            .seeks
            .checked_sub(1)
            .ok_or(io::ErrorKind::InvalidData)?;
        self.inner.seek(from)
    }
}

fn label(value: &str) -> String {
    value
        .chars()
        .filter(|c| {
            !c.is_control()
                && !matches!(c,
        '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        .take(130)
        .collect::<String>()
        .trim()
        .to_owned()
}

fn thumbnail(bytes: &[u8], side: u32) -> Option<Vec<u8>> {
    if bytes.is_empty() || bytes.len() > MAX_PICTURE || !matches!(side, 128 | 512) {
        return None;
    }
    let format = image::guess_format(bytes).ok()?;
    if !matches!(format, ImageFormat::Jpeg | ImageFormat::Png) {
        return None;
    }
    let reader = || {
        let mut raw = ImageReader::with_format(Cursor::new(bytes), format);
        let mut limits = Limits::default();
        limits.max_image_width = Some(4096);
        limits.max_image_height = Some(4096);
        limits.max_alloc = Some(32 * MIB as u64);
        raw.limits(limits);
        raw
    };
    let (w, h) = reader().into_dimensions().ok()?;
    if w == 0 || h == 0 || w > 4096 || h > 4096 || w.checked_mul(h)? > 6_250_000 {
        return None;
    }
    let decoded = reader().decode().ok()?;
    let small = if w.max(h) > side {
        decoded.thumbnail(side, side)
    } else {
        decoded
    };
    let mut out = Vec::new();
    JpegEncoder::new_with_quality(&mut out, 84)
        .encode_image(&small.to_rgb8())
        .ok()?;
    (out.len() <= MAX_OUTPUT).then_some(out)
}

pub fn read<R: Read + Seek>(reader: R, ext: &str, side: u32) -> Option<TrackDetails> {
    let kind = FileType::from_ext(ext)?;
    // Lofty's configuration is local to this worker thread.
    let mut options = GlobalOptions::new();
    options
        .use_custom_resolvers(false)
        .preserve_format_specific_items(false)
        .allocation_limit(4 * MIB);
    apply_global_options(options);
    let reader = BufReader::new(Budget {
        inner: reader,
        bytes: 6 * MIB,
        seeks: 1024,
    });
    let mut parse = ParseOptions::new();
    parse.read_properties(false).read_cover_art(side > 0);
    let tagged = Probe::with_file_type(reader, kind)
        .options(parse)
        .read()
        .ok()?;
    let mut result = TrackDetails::default();
    let primary = tagged.primary_tag();
    for tag in primary.into_iter().chain(
        tagged
            .tags()
            .iter()
            .filter(|t| !primary.is_some_and(|p| std::ptr::eq(*t, p))),
    ) {
        if result.title.is_empty() {
            result.title = label(tag.title().as_deref().unwrap_or_default());
        }
        if result.artist.is_empty() {
            result.artist = label(tag.artist().as_deref().unwrap_or_default());
        }
        if result.album.is_empty() {
            result.album = label(tag.album().as_deref().unwrap_or_default());
        }
        if side > 0 && result.jpeg.is_empty() {
            let pictures = tag.pictures();
            let preferred = pictures
                .iter()
                .filter(|p| p.pic_type() == PictureType::CoverFront);
            let other = pictures
                .iter()
                .filter(|p| p.pic_type() != PictureType::CoverFront);
            result.jpeg = preferred
                .chain(other)
                .take(3)
                .find_map(|p| thumbnail(p.data(), side))
                .unwrap_or_default();
        }
    }
    Some(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{DynamicImage, GenericImageView};

    #[test]
    fn side_limits_and_non_image_rejection() {
        let mut file = Cursor::new(Vec::new());
        DynamicImage::new_rgb8(900, 600)
            .write_to(&mut file, ImageFormat::Png)
            .unwrap();
        for (side, dimensions) in [(512, (512, 341)), (128, (128, 85))] {
            let small = thumbnail(file.get_ref(), side).unwrap();
            assert!(small.starts_with(&[0xff, 0xd8]));
            assert_eq!(
                image::load_from_memory(&small).unwrap().dimensions(),
                dimensions
            );
        }
        assert!(thumbnail(file.get_ref(), 513).is_none());
        assert!(thumbnail(&vec![0; MAX_PICTURE + 1], 128).is_none());
        assert!(thumbnail(b"not a photo", 512).is_none());
        assert!(thumbnail(&file.get_ref()[..20], 512).is_none());
    }

    #[test]
    fn oversize_raster_and_broken_tag_are_optional() {
        let mut file = Cursor::new(Vec::new());
        DynamicImage::new_rgb8(5000, 3)
            .write_to(&mut file, ImageFormat::Png)
            .unwrap();
        assert!(thumbnail(file.get_ref(), 512).is_none());
        assert!(
            read(Cursor::new(b"ID3\x03\x00\x00\x7f\x7f\x7f\x7f"), "mp3", 512)
                .is_none_or(|d| d.jpeg.is_empty())
        );
        assert!(read(Cursor::new(b"not an audio file"), "caf", 128).is_none());
        assert_eq!(label("  碟\u{202e}片\u{0}  "), "碟片");
        assert_eq!(label(&"海".repeat(200)).chars().count(), 130);
    }

    #[test]
    fn seeks_do_not_reset_the_read_limit() {
        let mut file = Budget {
            inner: Cursor::new([0; 16]),
            bytes: 6,
            seeks: 1,
        };
        let mut block = [0; 4];
        file.read_exact(&mut block).unwrap();
        file.rewind().unwrap();
        assert!(file.read_exact(&mut block).is_err());
        assert!(file.rewind().is_err());
    }
}
