// Injected only into the disposable extension by icon-smoke.sh. Compare the
// current AppKit image with the supplied ICNS in the same color space. An
// untagged bitmap may convert differently than CSS colors from the SVG.
fn read_back(app: &NSApplication, bytes: &[u8]) -> Option<&'static str> {
    use objc2_app_kit::{NSBitmapImageRep, NSColorSpace};

    fn samples(image: &NSImage) -> Option<[[u8; 4]; 3]> {
        let tiff = image.TIFFRepresentation()?;
        let rep = NSBitmapImageRep::initWithData(NSBitmapImageRep::alloc(), &tiff)?;
        let (w, h) = (rep.pixelsWide(), rep.pixelsHigh());
        if w < 128 || w != h {
            return None;
        }
        let at = |x: isize, y: isize| {
            let c = rep.colorAtX_y(x * w / 100, y * h / 100)?;
            let rgb = c.colorUsingColorSpace(&NSColorSpace::sRGBColorSpace())?;
            Some(
                [
                    rgb.redComponent(),
                    rgb.greenComponent(),
                    rgb.blueComponent(),
                    rgb.alphaComponent(),
                ]
                .map(|v| (v * 255.0).round() as u8),
            )
        };
        Some([at(20, 19)?, at(31, 50)?, at(0, 0)?])
    }

    let name = ["ivory", "vermilion", "ink"]
        .into_iter()
        .find(|key| source(key) == Some(bytes))?;
    let reference = NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(bytes))?;
    let shown = app.applicationIconImage()?;
    let pixels = samples(&shown)?;
    let [base, note, corner] = pixels;
    eprintln!("Dock pixels {name} {pixels:?}");
    // AppKit color-manages the running Dock image on this machine. Require
    // identical alpha, the intended palette, and RGB within 5% per channel.
    let expected = samples(&reference)?;
    let matches = pixels.iter().zip(expected).all(|(actual, original)| {
        actual[3] == original[3]
            && actual[..3]
                .iter()
                .zip(&original[..3])
                .all(|(a, b)| a.abs_diff(*b) <= 12)
    });
    if !matches || corner[3] != 0 || base[3] != 255 || note[3] != 255 {
        return None;
    }
    let dark = |c: [u8; 4]| c[..3].iter().all(|v| *v < 60);
    let light = |c: [u8; 4]| c[..3].iter().all(|v| *v > 200);
    let valid = match name {
        "ivory" => light(base) && dark(note),
        "ink" => dark(base) && light(note),
        _ => base[0] > 180 && base[1] < 128 && base[2] < 100 && light(note),
    };
    if !valid {
        return None;
    }
    eprintln!("Verified Dock {name}");
    Some(name)
}
