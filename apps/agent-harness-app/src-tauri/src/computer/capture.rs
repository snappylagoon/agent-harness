//! Screenshot decisions that need no OS: the size fit, the downscale, a minimal PNG writer and the sha256 of the result.
//! The OS only gives raw pixels (`capture_win.rs`); everything else about a capture is decided here and tested here.
use super::engine::{EngineError, EngineResult, Frame};

/// Limits of one capture (`COMPUTER_CONTROLLER_LIMITS` on the TypeScript side).
pub(crate) const MAX_CAPTURE_BYTES: u64 = 16 * 1024 * 1024;
pub(crate) const MAX_CAPTURE_DIM: u32 = 8192;
pub(crate) const MAX_CAPTURE_PIXELS: u64 = 16_777_216;
/// The size of a stored (not compressed) deflate block is at most this many bytes.
const STORED_BLOCK: usize = 65_535;
/// The shrink steps `fit_size` tries before it gives up.
const MAX_FIT_STEPS: usize = 16;

/// A capture ready to leave the shell: the PNG, its size and the sha256 of the PNG bytes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct EncodedCapture {
    pub png: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub sha256: String,
}

/// The exact byte length of the PNG that `encode_png` writes for an RGB image of this size.
pub(crate) fn png_len(width: u32, height: u32) -> u64 {
    let raw = u64::from(height) * (1 + 3 * u64::from(width));
    let blocks = raw.div_ceil(STORED_BLOCK as u64).max(1);
    let zlib = 2 + raw + 5 * blocks + 4;
    8 + (12 + 13) + (12 + zlib) + 12
}

/// The largest size at most the given one that fits the dimension, pixel and byte ceilings, keeping the aspect ratio.
/// `None` for an empty image or one that cannot be made to fit.
pub(crate) fn fit_size(width: u32, height: u32, max_dim: u32, max_pixels: u64, max_bytes: u64) -> Option<(u32, u32)> {
    if width == 0 || height == 0 {
        return None;
    }
    let (mut w, mut h) = (width, height);
    for _ in 0..MAX_FIT_STEPS {
        let pixels = u64::from(w) * u64::from(h);
        let bytes = png_len(w, h);
        if w <= max_dim && h <= max_dim && pixels <= max_pixels && bytes <= max_bytes {
            return Some((w, h));
        }
        let mut factor: f64 = 1.0;
        factor = factor.min(f64::from(max_dim) / f64::from(w)).min(f64::from(max_dim) / f64::from(h));
        factor = factor.min((max_pixels as f64 / pixels as f64).sqrt()).min((max_bytes as f64 / bytes as f64).sqrt());
        factor = (factor * 0.98).min(0.98);
        w = ((f64::from(w) * factor) as u32).max(1);
        h = ((f64::from(h) * factor) as u32).max(1);
    }
    None
}

/// Nearest-neighbour downscale of an RGB image. The caller checked the buffer length.
pub(crate) fn scale_rgb(rgb: &[u8], width: u32, height: u32, new_width: u32, new_height: u32) -> Vec<u8> {
    let mut out = Vec::with_capacity(new_width as usize * new_height as usize * 3);
    for y in 0..new_height {
        let sy = (u64::from(y) * u64::from(height) / u64::from(new_height)) as usize;
        for x in 0..new_width {
            let sx = (u64::from(x) * u64::from(width) / u64::from(new_width)) as usize;
            let at = (sy * width as usize + sx) * 3;
            out.extend_from_slice(&rgb[at..at + 3]);
        }
    }
    out
}

/// BGRA rows (a GDI bitmap, alpha ignored) to RGB.
pub(crate) fn bgra_to_rgb(bgra: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(bgra.len() / 4 * 3);
    for px in bgra.chunks_exact(4) {
        out.extend_from_slice(&[px[2], px[1], px[0]]);
    }
    out
}

const fn crc_table() -> [u32; 256] {
    let mut table = [0u32; 256];
    let mut n = 0;
    while n < 256 {
        let mut c = n as u32;
        let mut k = 0;
        while k < 8 {
            c = if c & 1 == 1 { 0xEDB8_8320 ^ (c >> 1) } else { c >> 1 };
            k += 1;
        }
        table[n] = c;
        n += 1;
    }
    table
}
static CRC_TABLE: [u32; 256] = crc_table();

/// CRC-32 of a PNG chunk (type and data).
pub(crate) fn crc32(parts: &[&[u8]]) -> u32 {
    let mut c = 0xFFFF_FFFFu32;
    for part in parts {
        for b in *part {
            c = CRC_TABLE[((c ^ u32::from(*b)) & 0xFF) as usize] ^ (c >> 8);
        }
    }
    c ^ 0xFFFF_FFFF
}

/// Adler-32 of the raw (not compressed) image data.
pub(crate) fn adler32(data: &[u8]) -> u32 {
    let (mut a, mut b) = (1u32, 0u32);
    for chunk in data.chunks(5552) {
        for byte in chunk {
            a += u32::from(*byte);
            b += a;
        }
        a %= 65_521;
        b %= 65_521;
    }
    (b << 16) | a
}

fn chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    out.extend_from_slice(&crc32(&[kind, data]).to_be_bytes());
}

/// A valid PNG (8 bit RGB, no filter, stored deflate blocks): no compression, no dependency. The caller checked the buffer length.
pub(crate) fn encode_png(rgb: &[u8], width: u32, height: u32) -> Vec<u8> {
    let stride = 3 * width as usize;
    let mut raw = Vec::with_capacity(height as usize * (stride + 1));
    for row in rgb.chunks_exact(stride).take(height as usize) {
        raw.push(0);
        raw.extend_from_slice(row);
    }
    let mut zlib = vec![0x78, 0x01];
    let mut blocks = raw.chunks(STORED_BLOCK).peekable();
    if blocks.peek().is_none() {
        zlib.extend_from_slice(&[1, 0, 0, 0xFF, 0xFF]);
    }
    while let Some(block) = blocks.next() {
        let len = block.len() as u16;
        zlib.push(u8::from(blocks.peek().is_none()));
        zlib.extend_from_slice(&len.to_le_bytes());
        zlib.extend_from_slice(&(!len).to_le_bytes());
        zlib.extend_from_slice(block);
    }
    zlib.extend_from_slice(&adler32(&raw).to_be_bytes());
    let mut out = Vec::with_capacity(png_len(width, height) as usize);
    out.extend_from_slice(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]);
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.extend_from_slice(&[8, 2, 0, 0, 0]);
    chunk(&mut out, b"IHDR", &ihdr);
    chunk(&mut out, b"IDAT", &zlib);
    chunk(&mut out, b"IEND", &[]);
    out
}

const K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74,
    0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d,
    0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e,
    0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5,
    0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

/// SHA-256 as 64 lower-case hex characters. No hash crate is a dependency of this crate, so it is written here.
pub(crate) fn sha256_hex(data: &[u8]) -> String {
    let mut h: [u32; 8] = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    let mut padded = Vec::with_capacity(data.len() + 72);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while padded.len() % 64 != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&((data.len() as u64) * 8).to_be_bytes());
    for block in padded.chunks_exact(64) {
        let mut w = [0u32; 64];
        for (i, word) in block.chunks_exact(4).enumerate() {
            w[i] = u32::from_be_bytes([word[0], word[1], word[2], word[3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ (!e & g);
            let t1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        for (slot, add) in h.iter_mut().zip([a, b, c, d, e, f, g, hh]) {
            *slot = slot.wrapping_add(add);
        }
    }
    h.iter().map(|word| format!("{word:08x}")).collect()
}

/// The whole decision for a frame from the OS: check it, fit it to the limits, scale it, write the PNG, hash it.
/// A frame that does not match its size, or that cannot fit, is `CaptureUnavailable`.
pub(crate) fn encode_capture(frame: &Frame, max_dim: u32, max_pixels: u64, max_bytes: u64) -> EngineResult<EncodedCapture> {
    let expected = u64::from(frame.width) * u64::from(frame.height) * 3;
    if frame.width == 0 || frame.height == 0 || frame.rgb.len() as u64 != expected {
        return Err(EngineError::CaptureUnavailable);
    }
    let (width, height) = fit_size(frame.width, frame.height, max_dim, max_pixels, max_bytes).ok_or(EngineError::CaptureUnavailable)?;
    let png = if (width, height) == (frame.width, frame.height) {
        encode_png(&frame.rgb, width, height)
    } else {
        encode_png(&scale_rgb(&frame.rgb, frame.width, frame.height, width, height), width, height)
    };
    if png.len() as u64 > max_bytes {
        return Err(EngineError::CaptureUnavailable);
    }
    let sha256 = sha256_hex(&png);
    Ok(EncodedCapture { png, width, height, sha256 })
}

/// Overwrite then drop: the held pixels do not stay in freed memory.
pub(crate) fn zeroise(mut bytes: Vec<u8>) {
    bytes.iter_mut().for_each(|b| *b = 0);
    std::hint::black_box(&bytes);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(w: u32, h: u32) -> Frame {
        Frame { width: w, height: h, rgb: (0..w * h * 3).map(|n| (n % 251) as u8).collect() }
    }

    #[test]
    fn known_check_values() {
        assert_eq!(crc32(&[b"123456789"]), 0xCBF4_3926);
        assert_eq!(adler32(b"Wikipedia"), 0x11E6_0398);
        assert_eq!(sha256_hex(b""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
        assert_eq!(sha256_hex(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        let long = vec![b'a'; 1000];
        assert_eq!(sha256_hex(&long), "41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3");
    }

    #[test]
    fn png_length_is_exact() {
        for (w, h) in [(1, 1), (3, 2), (100, 50), (300, 300)] {
            let f = frame(w, h);
            assert_eq!(encode_png(&f.rgb, w, h).len() as u64, png_len(w, h), "{w}x{h}");
        }
    }

    #[test]
    fn png_has_signature_ihdr_and_valid_chunk_crcs() {
        let f = frame(300, 300);
        let png = encode_png(&f.rgb, 300, 300);
        assert_eq!(&png[..8], &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]);
        assert_eq!(&png[8..12], &13u32.to_be_bytes());
        assert_eq!(&png[12..16], b"IHDR");
        assert_eq!(&png[16..20], &300u32.to_be_bytes());
        assert_eq!(&png[20..24], &300u32.to_be_bytes());
        assert_eq!(&png[24..29], &[8, 2, 0, 0, 0]);
        let mut at = 8;
        let mut kinds = Vec::new();
        while at < png.len() {
            let len = u32::from_be_bytes(png[at..at + 4].try_into().unwrap()) as usize;
            let kind = &png[at + 4..at + 8];
            let data = &png[at + 8..at + 8 + len];
            let crc = u32::from_be_bytes(png[at + 8 + len..at + 12 + len].try_into().unwrap());
            assert_eq!(crc, crc32(&[kind, data]));
            kinds.push(String::from_utf8_lossy(kind).to_string());
            at += 12 + len;
        }
        assert_eq!(kinds, ["IHDR", "IDAT", "IEND"]);
    }

    #[test]
    fn idat_stored_blocks_carry_the_rows_and_a_matching_adler() {
        let f = frame(40, 30);
        let png = encode_png(&f.rgb, 40, 30);
        let len = u32::from_be_bytes(png[33..37].try_into().unwrap()) as usize;
        let z = &png[41..41 + len];
        assert_eq!(&z[..2], &[0x78, 0x01]);
        let (mut at, mut raw) = (2, Vec::new());
        loop {
            let last = z[at] == 1;
            let n = u16::from_le_bytes([z[at + 1], z[at + 2]]) as usize;
            assert_eq!(u16::from_le_bytes([z[at + 3], z[at + 4]]), !(n as u16));
            raw.extend_from_slice(&z[at + 5..at + 5 + n]);
            at += 5 + n;
            if last {
                break;
            }
        }
        assert_eq!(&z[at..], &adler32(&raw).to_be_bytes());
        let want: Vec<u8> = f.rgb.chunks(120).flat_map(|row| std::iter::once(0).chain(row.iter().copied())).collect();
        assert_eq!(raw, want);
    }

    #[test]
    fn fit_keeps_a_small_image_and_shrinks_a_large_one() {
        let table = [
            ((100, 80), Some((100, 80))),
            ((0, 10), None),
            ((10, 0), None),
        ];
        for ((w, h), want) in table {
            assert_eq!(fit_size(w, h, MAX_CAPTURE_DIM, MAX_CAPTURE_PIXELS, MAX_CAPTURE_BYTES), want);
        }
        let (w, h) = fit_size(20_000, 10_000, MAX_CAPTURE_DIM, MAX_CAPTURE_PIXELS, MAX_CAPTURE_BYTES).unwrap();
        assert!(w <= MAX_CAPTURE_DIM && h <= MAX_CAPTURE_DIM && png_len(w, h) <= MAX_CAPTURE_BYTES);
        assert!((w as f64 / h as f64 - 2.0).abs() < 0.05);
    }

    #[test]
    fn fit_respects_the_byte_ceiling_alone() {
        let (w, h) = fit_size(4000, 3000, MAX_CAPTURE_DIM, MAX_CAPTURE_PIXELS, 1_000_000).unwrap();
        assert!(png_len(w, h) <= 1_000_000 && w < 4000);
    }

    #[test]
    fn fit_gives_up_when_nothing_fits() {
        assert_eq!(fit_size(10, 10, 8192, 1_000, 10), None);
    }

    #[test]
    fn scale_picks_source_pixels() {
        let f = Frame { width: 2, height: 2, rgb: vec![1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4] };
        assert_eq!(scale_rgb(&f.rgb, 2, 2, 1, 1), vec![1, 1, 1]);
        assert_eq!(scale_rgb(&f.rgb, 2, 2, 2, 2), f.rgb);
    }

    #[test]
    fn bgra_becomes_rgb() {
        assert_eq!(bgra_to_rgb(&[1, 2, 3, 255, 4, 5, 6, 0]), vec![3, 2, 1, 6, 5, 4]);
    }

    #[test]
    fn encode_capture_hashes_the_png_it_returns() {
        let c = encode_capture(&frame(8, 4), MAX_CAPTURE_DIM, MAX_CAPTURE_PIXELS, MAX_CAPTURE_BYTES).unwrap();
        assert_eq!((c.width, c.height), (8, 4));
        assert_eq!(c.sha256, sha256_hex(&c.png));
        assert_eq!(c.png.len() as u64, png_len(8, 4));
    }

    #[test]
    fn encode_capture_scales_down_when_over_the_limit() {
        let c = encode_capture(&frame(64, 64), 16, MAX_CAPTURE_PIXELS, MAX_CAPTURE_BYTES).unwrap();
        assert!(c.width <= 16 && c.height <= 16);
        assert_eq!(&c.png[16..20], &c.width.to_be_bytes());
    }

    #[test]
    fn encode_capture_refuses_a_bad_frame() {
        let mut bad = frame(4, 4);
        bad.rgb.pop();
        let table = [bad, Frame { width: 0, height: 0, rgb: vec![] }];
        for f in table {
            assert_eq!(encode_capture(&f, 8192, MAX_CAPTURE_PIXELS, MAX_CAPTURE_BYTES), Err(EngineError::CaptureUnavailable));
        }
        assert_eq!(encode_capture(&frame(4, 4), 8192, MAX_CAPTURE_PIXELS, 10), Err(EngineError::CaptureUnavailable));
    }

    #[test]
    fn zeroise_does_not_panic_on_empty() {
        zeroise(Vec::new());
        zeroise(vec![1, 2, 3]);
    }
}
