use super::*;
use std::path::PathBuf;

fn project() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .unwrap()
}

fn check(frame: &VisualSample) {
    assert_eq!(frame.waveform.len(), 64);
    assert_eq!(frame.spectrum.len(), 24);
    assert!(frame.waveform.iter().all(|v| (-1.0..=1.0).contains(v)));
    assert!(frame.spectrum.iter().all(|v| (0.0..=1.0).contains(v)));
    assert!(frame.spectrum.iter().any(|&v| v > 0.1));
    assert!(frame.waveform.iter().any(|&v| v.abs() > 0.001));
    assert!((0.001..=1.0).contains(&frame.rms));
}

#[test]
fn demo_follows_the_clock_and_stale_tokens_cannot_read_or_stop_it() {
    let sys = System::default().with_asset_base(Some(AssetBase::Directory(project())));
    tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap()
        .block_on(async {
            let old = AudioVisualizer::begin(String::new(), sys.clone());
            let token = AudioVisualizer::begin(String::new(), sys.clone());
            assert_ne!(token, 0);
            AudioVisualizer::end(old, sys.clone());
            assert!(
                AudioVisualizer::sample(old, 1.0, sys.clone())
                    .await
                    .is_none()
            );
            assert!(
                AudioVisualizer::sample(token, f64::NAN, sys.clone())
                    .await
                    .is_none()
            );
            let mut previous = Vec::new();
            for position in [0.25, 0.292, 0.334, 0.376, 45.0, 12.0, 12.042] {
                let sample = AudioVisualizer::sample(token, position, sys.clone())
                    .await
                    .unwrap_or_else(|| panic!("no demo sample at {position}"));
                check(&sample);
                assert_ne!(sample.waveform, previous);
                previous = sample.waveform;
            }
            AudioVisualizer::end(token, sys.clone());
            assert!(
                AudioVisualizer::sample(token, 1.0, sys.clone())
                    .await
                    .is_none()
            );
        });
}

#[test]
fn only_a_grant_or_the_bundled_demo_can_open() {
    let mut sys = System::default().with_asset_base(Some(AssetBase::Directory(project())));
    for path in [
        "https://example.org/song.mp3",
        "asset:/other.wav",
        "data:audio/wav,",
        "relative.flac",
    ] {
        assert_eq!(AudioVisualizer::begin(path.into(), sys.clone()), 0);
    }
    let local = project().join("assets/FirstPlay/tide.mp3");
    assert_eq!(
        AudioVisualizer::begin(local.to_str().unwrap().to_owned(), sys.clone()),
        0
    );
    Arc::make_mut(&mut sys.access).declared.audio = false;
    assert_eq!(AudioVisualizer::begin(String::new(), sys), 0);
}

#[test]
fn frequency_bands_and_levels_are_measured_even_for_silence() {
    for rate in [8000, 44100, 48000, 96000, 192000] {
        let mut analysis = Analysis::new(rate);
        let length = analysis.window.len();
        let silent = analysis.measure(&vec![0.0; length]);
        assert_eq!(silent.rms, 0.0);
        assert!(
            silent
                .waveform
                .iter()
                .chain(&silent.spectrum)
                .all(|&v| v == 0.0)
        );
        for (hz, band) in [(440.0, 8), (1800.0, 14)] {
            let values: Vec<f32> = (0..length)
                .map(|i| 0.5 * (std::f32::consts::TAU * hz * i as f32 / rate as f32).sin())
                .collect();
            let frame = analysis.measure(&values);
            assert!((frame.rms - 0.5 / 2f64.sqrt()).abs() < 0.01);
            assert!(frame.spectrum.iter().all(|&v| v <= frame.spectrum[band]));
            assert!(frame.spectrum[band] > 0.84);
        }
    }
}

#[test]
fn reads_are_bounded_and_cancellation_survives_buffered_audio() {
    let mut source = Source {
        file: File::open(project().join("assets/FirstPlay/tide.mp3")).unwrap(),
        remaining: Arc::new(AtomicUsize::new(32)),
    };
    assert_eq!(source.read(&mut [0; 128]).unwrap(), 32);
    assert!(source.read(&mut [0; 1]).is_err());
    let remaining = source.remaining;
    remaining.store(READ_LIMIT, Ordering::Release);
    source.file.rewind().unwrap();
    let mut decoder = Decoder::open(source.file, remaining.clone()).unwrap();
    check(&decoder.sample(1.0, &remaining).unwrap());
    remaining.store(0, Ordering::Release);
    assert!(decoder.sample(1.0, &remaining).is_none());
}

#[test]
fn pcm_wave_and_flac_measure_the_same_signal() {
    // One 4096-frame mono FLAC block at 44.1 kHz with every sample set to
    // 4096 (signed 16-bit PCM). No external encoder needed in the test.
    let flac = [
        0x66, 0x4c, 0x61, 0x43, 0x00, 0x00, 0x00, 0x22, 0x10, 0x00, 0x10, 0x00, 0x00, 0x00, 0x0b,
        0x00, 0x00, 0x0b, 0x0a, 0xc4, 0x40, 0xf0, 0x00, 0x00, 0x10, 0x00, 0xd3, 0x16, 0x0f, 0xe9,
        0x05, 0x9a, 0x5e, 0x93, 0x71, 0x9f, 0xc4, 0xa4, 0x6c, 0x99, 0x37, 0x94, 0x84, 0x00, 0x00,
        0x0e, 0x06, 0x00, 0x00, 0x00, 0x66, 0x66, 0x6d, 0x70, 0x65, 0x67, 0x00, 0x00, 0x00, 0x00,
        0xff, 0xf8, 0xc9, 0x08, 0x00, 0x95, 0x01, 0x00, 0x11, 0xa1, 0xcc,
    ];
    let mut wav = b"RIFF\x24\x20\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x44\xac\0\0\x88\x58\x01\0\x02\0\x10\0data\0\x20\0\0".to_vec();
    wav.extend([0, 16].repeat(4096));
    for file in [wav, flac.to_vec()] {
        let remaining = Arc::new(AtomicUsize::new(READ_LIMIT));
        let mut decoder = Decoder::open(io::Cursor::new(file), remaining.clone()).unwrap();
        let sample = decoder.sample(0.03, &remaining).unwrap();
        assert_eq!(sample.rms, 0.125);
        assert_eq!(sample.waveform, vec![0.125; 64]);
        assert_eq!(sample.spectrum, vec![0.0; 24]);
        assert_eq!(decoder.sample(0.09, &remaining).unwrap().rms, 0.125);
        assert!(decoder.sample(0.2, &remaining).is_none());
    }
}
