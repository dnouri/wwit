import { mkdir, readFile } from 'node:fs/promises'
import { launchBrowser } from './lib.mjs'

// Renders every raster brand asset from the vector marks in public/brand. Rerun after editing an SVG:
//   node scripts/render-brand.mjs
// The SVGs stay the source of truth; the PNGs are what browsers, install prompts, and link previews fetch.
const INK = '#050505'
const PAPER = '#f0f0f0'
const out = new URL('../public/', import.meta.url)
const read = (name) => readFile(new URL(`brand/${name}`, out), 'utf8')

const icon = await read('icon.svg')
const logo = await read('logo.svg')

/** The SVG alone, filling a transparent square of `size` CSS pixels. */
const bare = (svg, size) => `<!doctype html><html><head><style>
  html, body { margin: 0; width: ${size}px; height: ${size}px; background: transparent; }
  svg { display: block; width: ${size}px; height: ${size}px; }
</style></head><body>${svg}</body></html>`

/** The SVG centred on a field, inside a square of `size` pixels. `inset` is the field kept clear around it. */
const onField = (svg, size, inset, { fill = INK, radius = 0, tile = false } = {}) => {
  const inner = size - inset * 2
  const tileStyle = tile ? `background: ${fill}; border-radius: ${radius}px;` : ''
  return `<!doctype html><html><head><style>
    html, body { margin: 0; width: ${size}px; height: ${size}px; background: ${tileStyle ? 'transparent' : fill}; }
    ${tileStyle ? `.tile { width: ${size}px; height: ${size}px; ${tileStyle} display: grid; place-items: center; }` : ''}
    svg { display: block; width: ${inner}px; height: ${inner}px; }
    ${tileStyle ? '' : `body { display: grid; place-items: center; }`}
  </style></head><body>${tileStyle ? `<div class="tile">${svg}</div>` : svg}</body></html>`
}

/** The lockup over its name, for link previews. The name is live text in a font the app already ships. */
const social = (width, height) => `<!doctype html><html><head><style>
  @font-face { font-family: 'IBM Plex Mono'; src: url('${new URL('fonts/ibm-plex-mono-semibold.ttf', out).href}') format('truetype'); font-weight: 600; }
  html, body { margin: 0; width: ${width}px; height: ${height}px; background: ${INK}; }
  body { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 34px; color: ${PAPER}; }
  img { display: block; width: 780px; height: 130px; }
  p { margin: 0; font: 600 26px 'IBM Plex Mono', monospace; letter-spacing: .42em; text-indent: .42em; }
</style></head><body><img alt="WWIT" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(logo)}"><p>WHOSE WORLD IS THIS?</p></body></html>`

await mkdir(new URL('icons/', out), { recursive: true })
const browser = await launchBrowser()
const page = await browser.newPage()
const render = async (name, width, height, html, { transparent = false } = {}) => {
  await page.setViewportSize({ width, height })
  await page.setContent(html, { waitUntil: 'load' })
  await page.evaluate(() => document.fonts.ready)
  const file = new URL(name, out)
  await page.screenshot({ path: file.pathname, clip: { x: 0, y: 0, width, height }, omitBackground: transparent })
  console.log(`${name} ${width}x${height}`)
}

// Install icons. The mark is a true hole, so these stay transparent: the W takes the colour of whatever is behind it.
await render('icons/icon-192.png', 192, 192, bare(icon, 192), { transparent: true })
await render('icons/icon-512.png', 512, 512, bare(icon, 512), { transparent: true })
// A maskable icon loses its outer tenth to the launcher's shape, so the mark sits inside the 80 percent safe zone.
await render('icons/icon-maskable-512.png', 512, 512, onField(icon, 512, 51))
// Favicons sit on a dark rounded tile, so the carved W stays dark on light and dark tab strips alike.
await render('icons/favicon-32.png', 32, 32, onField(icon, 32, 2, { radius: 7, tile: true }), { transparent: true })
await render('icons/favicon-16.png', 16, 16, onField(icon, 16, 1, { radius: 3.5, tile: true }), { transparent: true })
// iOS applies its own mask and ignores transparency, so this is a full square.
await render('icons/apple-touch-icon.png', 180, 180, onField(icon, 180, 18))
await render('og.png', 1200, 630, social(1200, 630))
await browser.close()
