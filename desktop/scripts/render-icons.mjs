// Renders the desktop app's icons from Folio's mark (frontend/folio.svg, the favicon's drawing):
// - desktop/shell/build/: the window's (icon.png, icon.ico for Windows, icon.icns for macOS);
// - desktop/native/assets/: the native part's: folio.ico (folio.exe), folio.icns (Folio.app),
//   folio.png (Windows notifications), tray.png and tray-unread.png (the Windows tray, with the
//   unread dot), and the macOS menu bar's template images, black with alpha, 16 px and @2x 32 px:
//   tray-template.png and tray-template-unread.png.
// The outputs are committed; run this after changing the mark: `node desktop/scripts/render-icons.mjs`.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const mark = await readFile(join(root, 'frontend/folio.svg'), 'utf8')

// The mark: a blue rounded tile on a 28-unit grid with a white page on it, folded at its top right.
const VIEWBOX = 'viewBox="0 0 28 28"'
const TILE = '<rect width="28" height="28" rx="7" fill="#0675eb"/>'
const PAGE = '<path d="M8 7h8l5 5v9H8z" fill="white"/>'
const LINES = '<path d="M16 7v5h5M11 15h6M11 18h4"'
for (const part of [VIEWBOX, TILE, PAGE, LINES]) {
  if (!mark.includes(part)) throw new Error(`frontend/folio.svg: expected ${part}; update desktop/scripts/render-icons.mjs to the new mark`)
}

const svg = body => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28">${body}</svg>`

/** The mark with an unread dot: red in a white ring, top right. */
const unread = mark.replace('</svg>', '<circle cx="22.6" cy="5.4" r="4.6" fill="#ff3b30" stroke="#fff" stroke-width="1.6"/></svg>')

/**
 * macOS app icons sit inside Apple's grid: the tile is 824 of 1024 units, centred, with a soft
 * shadow under it, so Folio lines up with the other apps in the Dock and Finder.
 */
const macIcon = svg(
  '<defs><filter id="s" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="0.28" stdDeviation="0.35" flood-opacity="0.3"/></filter></defs>'
  + `<g transform="translate(2.73 2.73) scale(0.805)"><g filter="url(#s)">${TILE}</g>${PAGE}<path d="M16 7v5h5M11 15h6M11 18h4" fill="none" stroke="#0675eb" stroke-width="1.5"/></g>`,
)

/**
 * The menu bar's template image: the page alone, black, its fold and lines cut out, as macOS draws
 * menu bar icons in the bar's own colour. The unread one has a dot at its top right, cut free of
 * the page by a clear ring.
 */
const pageGlyph = (extra = '') => svg(
  '<defs><mask id="m"><rect width="28" height="28" fill="white"/>'
  + '<path d="M16.2 3v6.8H23" fill="none" stroke="black" stroke-width="2"/>'
  + '<path d="M9.5 15h8M9.5 19.5h5.5" fill="none" stroke="black" stroke-width="2.2" stroke-linecap="round"/>'
  + `${extra ? '<circle cx="22" cy="6" r="6.6" fill="black"/>' : ''}</mask></defs>`
  + '<path d="M5 2.5h11.5L23.5 9.5v16H5z" fill="black" stroke="black" stroke-width="1" stroke-linejoin="round" mask="url(#m)"/>'
  + extra,
)
const template = pageGlyph()
const templateUnread = pageGlyph('<circle cx="22" cy="6" r="4.4" fill="black"/>')

const png = (drawing, size) => sharp(Buffer.from(drawing), { density: Math.max(72, (72 * size) / 28) * 2 })
  .resize(size, size)
  .png({ compressionLevel: 9 })
  .toBuffer()

/** An .ico of PNG images (Windows Vista and later read them at every size). */
async function ico(drawing, sizes) {
  const images = await Promise.all(sizes.map(size => png(drawing, size)))
  const header = Buffer.alloc(6 + 16 * images.length)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(images.length, 4)
  let offset = header.length
  images.forEach((image, i) => {
    const entry = 6 + 16 * i
    header.writeUInt8(sizes[i] >= 256 ? 0 : sizes[i], entry)
    header.writeUInt8(sizes[i] >= 256 ? 0 : sizes[i], entry + 1)
    header.writeUInt16LE(1, entry + 4)
    header.writeUInt16LE(32, entry + 6)
    header.writeUInt32LE(image.length, entry + 8)
    header.writeUInt32LE(offset, entry + 12)
    offset += image.length
  })
  return Buffer.concat([header, ...images])
}

/** An .icns of PNG images: each type code with its pixel size (@2x codes hold the doubled size). */
const ICNS_TYPES = [['icp4', 16], ['icp5', 32], ['ic11', 32], ['ic12', 64], ['ic07', 128], ['ic13', 256], ['ic08', 256], ['ic14', 512], ['ic09', 512], ['ic10', 1024]]

async function icns(drawing) {
  const entries = await Promise.all(ICNS_TYPES.map(async ([type, size]) => {
    const image = await png(drawing, size)
    const head = Buffer.alloc(8)
    head.write(type, 0, 'ascii')
    head.writeUInt32BE(image.length + 8, 4)
    return Buffer.concat([head, image])
  }))
  const head = Buffer.alloc(8)
  head.write('icns', 0, 'ascii')
  head.writeUInt32BE(8 + entries.reduce((total, entry) => total + entry.length, 0), 4)
  return Buffer.concat([head, ...entries])
}

const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256]

const outputs = {
  'desktop/shell/build/icon.png': () => png(mark, 512),
  'desktop/shell/build/icon.ico': () => ico(mark, ICO_SIZES),
  'desktop/shell/build/icon.icns': () => icns(macIcon),
  'desktop/native/assets/folio.ico': () => ico(mark, ICO_SIZES),
  'desktop/native/assets/folio.icns': () => icns(macIcon),
  'desktop/native/assets/folio.png': () => png(mark, 256),
  'desktop/native/assets/tray.png': () => png(mark, 32),
  'desktop/native/assets/tray-unread.png': () => png(unread, 32),
  'desktop/native/assets/tray-template.png': () => png(template, 16),
  'desktop/native/assets/tray-template@2x.png': () => png(template, 32),
  'desktop/native/assets/tray-template-unread.png': () => png(templateUnread, 16),
  'desktop/native/assets/tray-template-unread@2x.png': () => png(templateUnread, 32),
}

for (const [path, render] of Object.entries(outputs)) {
  const file = join(root, path)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, await render())
  console.log(path)
}
