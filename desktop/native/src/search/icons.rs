//! The pictures the box draws that aren't icons of gpui's: Folio's mark, in the footer.

use std::sync::Arc;

use gpui::RenderImage;

/// Folio's mark, for the footer.
pub fn mark() -> Arc<RenderImage> {
    decode(include_bytes!("../../assets/folio.png"), 48).expect("the bundled mark is a PNG")
}

/// A PNG as gpui draws it: scaled to `side`, its pixels in BGRA order.
fn decode(png: &[u8], side: u32) -> anyhow::Result<Arc<RenderImage>> {
    let image = image::load_from_memory_with_format(png, image::ImageFormat::Png)?.into_rgba8();
    let image = image::imageops::resize(&image, side, side, image::imageops::FilterType::Lanczos3);
    let (w, h) = image.dimensions();
    let mut pixels = image.into_raw();
    for p in pixels.as_chunks_mut::<4>().0 {
        p.swap(0, 2);
    }
    let frame = image::RgbaImage::from_raw(w, h, pixels).ok_or_else(|| anyhow::anyhow!("icon size"))?;
    Ok(Arc::new(RenderImage::new(smallvec::smallvec![image::Frame::new(frame)])))
}
