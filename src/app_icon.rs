//! Embedded application icon (assets/linklink.ico), decoded for the window and tray.

#[cfg_attr(not(windows), allow(dead_code))]
const ICO: &[u8] = include_bytes!("../assets/linklink.ico");
#[cfg_attr(not(windows), allow(dead_code))]
const TRAY_ICO: &[u8] = include_bytes!("../assets/linklink-tray.ico");

/// Decode the icon entry whose size is closest to (and preferably >=) the wanted size.
/// Returns (rgba, width, height). Supports 32-bit BMP entries.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn icon_rgba(want: u32) -> Option<(Vec<u8>, u32, u32)> {
    decode_icon(ICO, want)
}

/// The tray always uses the simplified three-dot constellation.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn tray_icon_rgba(want: u32) -> Option<(Vec<u8>, u32, u32)> {
    decode_icon(TRAY_ICO, want)
}

#[cfg_attr(not(windows), allow(dead_code))]
fn decode_icon(ico: &[u8], want: u32) -> Option<(Vec<u8>, u32, u32)> {
    if ico.len() < 6 {
        return None;
    }
    let count = u16::from_le_bytes([ico[4], ico[5]]) as usize;
    let mut best: Option<(u32, usize, usize)> = None; // (size, offset, len)
    for i in 0..count {
        let e = 6 + i * 16;
        if e + 16 > ico.len() {
            break;
        }
        let size = if ico[e] == 0 { 256 } else { ico[e] as u32 };
        let len = u32::from_le_bytes([ico[e + 8], ico[e + 9], ico[e + 10], ico[e + 11]]) as usize;
        let off = u32::from_le_bytes([ico[e + 12], ico[e + 13], ico[e + 14], ico[e + 15]]) as usize;
        let score = |s: u32| if s >= want { s - want } else { (want - s) * 4 };
        let better = match best {
            None => true,
            Some((bs, _, _)) => score(size) < score(bs),
        };
        if better {
            best = Some((size, off, len));
        }
    }
    let (size, off, len) = best?;
    let data = ico.get(off..off + len)?;
    if data.starts_with(&[0x89, b'P', b'N', b'G']) || data.len() < 40 {
        return None;
    }
    let w = i32::from_le_bytes([data[4], data[5], data[6], data[7]]);
    let h = i32::from_le_bytes([data[8], data[9], data[10], data[11]]) / 2;
    let bpp = u16::from_le_bytes([data[14], data[15]]);
    if bpp != 32 || w <= 0 || h <= 0 || w as u32 != size {
        return None;
    }
    let (w, h) = (w as usize, h as usize);
    let pixels = data.get(40..40 + w * h * 4)?;
    let mut rgba = vec![0u8; w * h * 4];
    for y in 0..h {
        let src_row = (h - 1 - y) * w * 4;
        for x in 0..w {
            let s = src_row + x * 4;
            let d = (y * w + x) * 4;
            rgba[d] = pixels[s + 2];
            rgba[d + 1] = pixels[s + 1];
            rgba[d + 2] = pixels[s];
            rgba[d + 3] = pixels[s + 3];
        }
    }
    Some((rgba, w as u32, h as u32))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_icon_decodes_at_common_sizes() {
        for want in [16u32, 20, 24, 32, 40, 48, 64, 128] {
            let (rgba, w, h) = icon_rgba(want).expect("icon entry");
            assert_eq!((w, h), (want, want));
            assert_eq!(rgba.len(), (w * h * 4) as usize);
            let c = ((h / 2 * w + w / 2) * 4) as usize;
            assert_eq!(rgba[c + 3], 255);
        }
    }
    #[test]
    fn tray_uses_simplified_icon_at_every_size() {
        for want in [16u32, 20, 24] {
            assert_eq!(tray_icon_rgba(want), icon_rgba(want));
        }
        let tray = tray_icon_rgba(32).expect("simplified tray icon");
        assert_eq!((tray.1, tray.2), (32, 32));
        assert_ne!(Some(tray), icon_rgba(32));
    }
}
