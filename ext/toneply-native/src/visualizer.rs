//! Short-window analysis of the selected file at the playback clock. NSH
//! supplies no PCM tap. Streaming sources never enter this decoder.
use nsh_core::{
    element::{JsObject, Local, System, blocking, fetch, module},
    image::AssetBase,
};
use std::{
    cell::{Cell, RefCell},
    fs::File,
    io::{self, Read, Seek, SeekFrom},
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
};
use symphonia::{
    core::{
        codecs::audio::AudioDecoder,
        common::Limit,
        dsp::{complex::Complex, fft::Fft},
        formats::{FormatReader, SeekMode, SeekTo, TrackType, probe::Hint},
        io::{MediaSource, MediaSourceStream},
        meta::MetadataOptions,
        units::{TimeBase, Timestamp},
    },
    default::{get_codecs, get_probe},
};

#[derive(JsObject)]
pub struct VisualSample {
    pub waveform: Vec<f64>,
    pub spectrum: Vec<f64>,
    pub rms: f64,
}

/// Measures one local track for the host's visible audio subscribers.
#[module]
pub struct AudioVisualizer;

#[derive(Default)]
struct Session {
    serial: Cell<u32>,
    active: RefCell<Option<Run>>,
}

impl Local for Session {
    fn close(&self) {
        self.active.take();
    }
}

struct Run {
    token: u32,
    remaining: Arc<AtomicUsize>,
    input: Option<Input>,
}

enum Input {
    New(Box<dyn FnOnce() -> Option<File> + Send>),
    Demo,
    Ready(Box<Decoder>),
}

impl Drop for Run {
    fn drop(&mut self) {
        self.remaining.store(0, Ordering::Release);
    }
}

#[module]
impl AudioVisualizer {
    /// Start one decoder for a granted file or the bundled demo (empty path).
    pub fn begin(path: String, sys: System) -> u32 {
        let input = if path.is_empty()
            && sys.access.allows_audio()
            && matches!(sys.asset_base, None | Some(AssetBase::Http(_)))
        {
            Input::Demo
        } else if let Some(open) = crate::stage::analysis_source(&path, &sys) {
            Input::New(open)
        } else {
            return 0;
        };
        let session = sys.locals.get::<Session>();
        let token = session.serial.get().wrapping_add(1).max(1);
        session.serial.set(token);
        session.active.replace(Some(Run {
            token,
            remaining: Arc::default(),
            input: Some(input),
        }));
        token
    }

    /// Obtain only the waveform envelope, spectrum and level near this position.
    pub async fn sample(token: u32, position: f64, sys: System) -> Option<VisualSample> {
        if !sys.access.allows_audio() || !(0.0..=86400.0).contains(&position) {
            return None;
        }
        let session = sys.locals.get::<Session>();
        // Move the decoder to the worker. Concurrent pulls cannot queue up,
        // and cancellation never waits for a file read or a decoder lock.
        let (input, remaining) = {
            let mut active = session.active.borrow_mut();
            let run = active.as_mut().filter(|run| run.token == token)?;
            let input = run.input.take()?;
            run.remaining.store(READ_LIMIT, Ordering::Release);
            (input, run.remaining.clone())
        };
        // Development and headless hosts expose the demo via their asset
        // reader only. This URL is constant and never comes from a caller.
        let demo = if matches!(input, Input::Demo) {
            let response = fetch(crate::stage::DEMO_ASSET).await.ok()?;
            if !response.ok() || response.body.len() > 2 * 1024 * 1024 {
                return None;
            }
            Some(response.body)
        } else {
            None
        };
        let (decoder, sample) = blocking(move || {
            if remaining.load(Ordering::Acquire) == 0 {
                return None;
            }
            let mut decoder = match input {
                Input::New(open) => Box::new(Decoder::open(open()?, remaining.clone())?),
                Input::Demo => Box::new(Decoder::open(io::Cursor::new(demo?), remaining.clone())?),
                Input::Ready(decoder) => decoder,
            };
            let sample = decoder.sample(position, &remaining)?;
            Some((decoder, sample))
        })
        .await
        .ok()??;
        let mut active = session.active.borrow_mut();
        let run = active.as_mut().filter(|run| run.token == token)?;
        run.input = Some(Input::Ready(decoder));
        Some(sample)
    }

    /// Cancel this decoder without affecting the current player or a newer decoder.
    pub fn end(token: u32, sys: System) {
        sys.locals
            .get::<Session>()
            .active
            .borrow_mut()
            .take_if(|run| run.token == token);
    }
}

// Bound probing and seeks even when a corrupt file omits frame boundaries.
// The same counter can be zeroed on the VM thread during a blocking pull.
const READ_LIMIT: usize = 8 * 1024 * 1024;
const MAX_PACKET_FRAMES: usize = 65_536;

struct Source<F> {
    file: F,
    remaining: Arc<AtomicUsize>,
}

impl<F: Read> Read for Source<F> {
    fn read(&mut self, dst: &mut [u8]) -> io::Result<usize> {
        let limit = self.remaining.load(Ordering::Acquire);
        if limit == 0 {
            return Err(io::Error::other("analysis stopped"));
        }
        let len = dst.len().min(limit);
        let n = self.file.read(&mut dst[..len])?;
        self.remaining.fetch_min(limit - n, Ordering::AcqRel);
        Ok(n)
    }
}

impl<F: Seek> Seek for Source<F> {
    fn seek(&mut self, pos: SeekFrom) -> io::Result<u64> {
        if self.remaining.load(Ordering::Acquire) == 0 {
            return Err(io::Error::other("analysis stopped"));
        }
        self.file.seek(pos)
    }
}

impl<F: MediaSource> MediaSource for Source<F> {
    fn is_seekable(&self) -> bool {
        true
    }
    fn byte_len(&self) -> Option<u64> {
        self.file.byte_len()
    }
}

struct Decoder {
    format: Box<dyn FormatReader>,
    decoder: Box<dyn AudioDecoder>,
    track_id: u32,
    rate: u32,
    seek_mode: SeekMode,
    first: i64,
    mono: Vec<f32>,
    interleaved: Vec<f32>,
    analysis: Analysis,
}

impl Decoder {
    fn open(file: impl MediaSource + 'static, remaining: Arc<AtomicUsize>) -> Option<Self> {
        // Accurate seeks on MP3 can scan every packet header from the start.
        let seek_mode = if file.byte_len()? <= (READ_LIMIT / 2) as u64 {
            SeekMode::Accurate
        } else {
            SeekMode::Coarse
        };
        let source =
            MediaSourceStream::new(Box::new(Source { file, remaining }), Default::default());
        let metadata = MetadataOptions::default()
            .limit_tag_bytes(Limit::Maximum(4096))
            .limit_visual_bytes(Limit::Maximum(0));
        let format = get_probe()
            .probe(&Hint::new(), source, Default::default(), metadata)
            .ok()?;
        let track = format.default_track(TrackType::Audio)?;
        let params = track.codec_params.as_ref()?.audio()?;
        let rate = params.sample_rate?;
        if !(8000..=192000).contains(&rate)
            || track.time_base != TimeBase::try_from_recip(rate)
            || !(1..=8).contains(&params.channels.as_ref()?.count())
            || params
                .max_frames_per_packet
                .is_some_and(|n| n > MAX_PACKET_FRAMES as u64)
        {
            return None;
        }
        let decoder = get_codecs()
            .make_audio_decoder(params, &Default::default())
            .ok()?;
        Some(Self {
            track_id: track.id,
            rate,
            format,
            decoder,
            seek_mode,
            first: 0,
            mono: Vec::new(),
            interleaved: Vec::new(),
            analysis: Analysis::new(rate),
        })
    }

    fn sample(&mut self, position: f64, remaining: &AtomicUsize) -> Option<VisualSample> {
        let size = self.analysis.window.len();
        let center = (position * f64::from(self.rate)).round() as i64;
        let mut start = (center - size as i64 / 2).max(0);
        let buffered_end = self.first + self.mono.len() as i64;
        let gap_limit = i64::from(self.rate / 4);
        if start < self.first || start > buffered_end + gap_limit {
            // Decode a little lead-in for MP3's bit reservoir and synthesis filters.
            let ts = Timestamp::new((start - i64::from(self.rate / 10)).max(0));
            let mode = if ts.is_zero() {
                SeekMode::Accurate
            } else {
                self.seek_mode
            };
            self.format
                .seek(
                    mode,
                    SeekTo::Timestamp {
                        ts,
                        track_id: self.track_id,
                    },
                )
                .ok()?;
            self.decoder.reset();
            self.mono.clear();
            self.first = ts.get();
        } else {
            // Keep overlap for the next frame and small playback clock corrections.
            let discard = (start - self.first - size as i64).max(0) as usize;
            let discard = discard.min(self.mono.len());
            self.mono.drain(..discard);
            self.first += discard as i64;
        }
        // Even at 192 kHz and 16 frames per FLAC packet this covers the
        // maximum forward gap plus a window. Never loop on corrupt packets.
        for _ in 0..4096 {
            if remaining.load(Ordering::Acquire) == 0 {
                return None;
            }
            if self.first + self.mono.len() as i64 >= start + size as i64 {
                break;
            }
            let Some(packet) = self.format.next_packet().ok()? else {
                // Center the window where possible. At the end, align it
                // with the final decoded sample instead of padding silence.
                let last = self.first + self.mono.len() as i64;
                if center > last {
                    return None;
                }
                start = last - size as i64;
                break;
            };
            if packet.track_id != self.track_id {
                continue;
            }
            let audio = self.decoder.decode(&packet).ok()?;
            let channels = audio.spec().channels().count();
            if audio.spec().rate() != self.rate
                || !(1..=8).contains(&channels)
                || audio.frames() > MAX_PACKET_FRAMES
            {
                return None;
            }
            let at = packet.pts.get().max(0);
            // A failed seek must never turn into a scan of the whole track.
            if at < start - gap_limit - MAX_PACKET_FRAMES as i64 {
                return None;
            }
            if self.mono.is_empty() {
                self.first = at;
            }
            if at > start + size as i64 || at != self.first + self.mono.len() as i64 {
                return None;
            }
            self.interleaved.resize(audio.samples_interleaved(), 0.0);
            audio.copy_to_slice_interleaved(&mut self.interleaved);
            for frame in self.interleaved.chunks_exact(channels) {
                let value = frame.iter().sum::<f32>() / channels as f32;
                if !value.is_finite() {
                    return None;
                }
                self.mono.push(value.clamp(-1.0, 1.0));
            }
        }
        let offset = usize::try_from(start - self.first).ok()?;
        let window = self.mono.get(offset..offset + size)?;
        Some(self.analysis.measure(window))
    }
}

// Upper cutoffs in Hz, from bass to treble. Unreachable bands above the
// source Nyquist frequency stay zero, preserving the same axis for themes.
const CUTOFFS: [u32; 24] = [
    80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000,
    5000, 6300, 8000, 10000, 12500, 20000,
];

struct Analysis {
    fft: Fft,
    bins: Vec<Complex<f32>>,
    window: Vec<f32>,
    ends: [usize; 24],
}

impl Analysis {
    fn new(rate: u32) -> Self {
        let size = (rate as usize / 32).next_power_of_two();
        let window = (0..size)
            .map(|i| 0.5 - 0.5 * (std::f32::consts::TAU * i as f32 / size as f32).cos())
            .collect();
        let ends = CUTOFFS.map(|hz| (hz as usize * size / rate as usize + 1).min(size / 2));
        Self {
            fft: Fft::new(size),
            bins: vec![Complex::default(); size],
            window,
            ends,
        }
    }

    fn measure(&mut self, mono: &[f32]) -> VisualSample {
        let size = mono.len();
        let mut squares = 0.0;
        let bias = mono.iter().sum::<f32>() / size as f32;
        for ((&value, &weight), bin) in mono.iter().zip(&self.window).zip(&mut self.bins) {
            *bin = Complex::new((value - bias) * weight, 0.0);
            squares += f64::from(value).powi(2);
        }
        self.fft.fft_inplace(&mut self.bins);
        // One-sided power, corrected for the Hann window's mean square (3/8).
        // Map -72..0 dBFS onto the display range. Ignore the DC component.
        let scale = 2.0 / (0.375 * (size as f64).powi(2));
        let mut first = 1;
        let spectrum = self
            .ends
            .iter()
            .map(|&end| {
                let power = self.bins[first..end]
                    .iter()
                    .map(|bin| f64::from(bin.norm_sqr()))
                    .sum::<f64>();
                first = end;
                (1.0 + 10.0 * (power * scale).log10() / 72.0).clamp(0.0, 1.0)
            })
            .collect();
        let waveform = mono
            .chunks_exact(size / 64)
            .map(|chunk| chunk.iter().copied().map(f64::from).sum::<f64>() / chunk.len() as f64)
            .collect();
        VisualSample {
            waveform,
            spectrum,
            rms: (squares / size as f64).sqrt(),
        }
    }
}

#[cfg(test)]
#[path = "visualizer_tests.rs"]
mod tests;
