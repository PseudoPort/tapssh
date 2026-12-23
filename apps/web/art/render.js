// Paints the pictures of the app into src/art, at three times their size on screen.
//
//   node apps/web/art/render.js            all of them
//   node apps/web/art/render.js paper key  only those whose name starts like that

import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import * as harbour from './harbour.js'
import { pieces } from './pieces.js'
import { PAD } from './shapes.js'

/** Pixels in a file for each pixel on the screen. */
const DENSITY = 3
/** Small pieces are painted larger than that, and then made smaller. */
const PAINTED_AT = 4
const QUALITY = 0.82
const OUT = fileURLToPath(new URL('../src/art/', import.meta.url))

const only = process.argv.slice(2)
const wanted = (name) => only.length === 0 || only.some((start) => name.startsWith(start))

mkdirSync(OUT, { recursive: true })
const browser = await chromium.launch()
const page = await browser.newPage()
page.on('pageerror', (err) => {
  throw err
})
await page.addScriptTag({ path: fileURLToPath(new URL('./paint.js', import.meta.url)) })

function save(name, base64) {
  const file = Buffer.from(base64, 'base64')
  writeFileSync(OUT + name, file)
  console.log(name.padEnd(26), `${(file.length / 1024).toFixed(1)} KB`)
}

if (wanted('harbour')) save('harbour.webp', await page.evaluate(paintHarbour, harbourOptions()))
for (const [name, piece] of Object.entries(pieces)) {
  if (!wanted(name)) continue
  const seed = name.length * 7 + piece.w
  const webp = await page.evaluate(paintPiece, { piece, seed, ...sizes() })
  save(`${name}.webp`, webp)
  // The home screen of an iPhone wants its icon like this.
  if (name === 'app') save('app-180.png', await page.evaluate(toPng, { webp, size: 180 }))
}
await browser.close()

function sizes() {
  return { pad: PAD, density: DENSITY, paintedAt: PAINTED_AT, quality: QUALITY }
}

function harbourOptions() {
  return { layers: harbour.layers(), w: harbour.W, h: harbour.H, sea: harbour.SEA, ...sizes() }
}

// ───────── In the browser ─────────

async function toPng({ webp, size }) {
  const picture = new Image()
  picture.src = `data:image/webp;base64,${webp}`
  await picture.decode()
  const canvas = window.painter.newCanvas(size, size)
  const g = canvas.getContext('2d')
  g.imageSmoothingQuality = 'high'
  g.drawImage(picture, 0, 0, size, size)
  return canvas.toDataURL('image/png').split(',')[1]
}

async function paintPiece({ piece, seed, pad, density, paintedAt, quality }) {
  const { rasterize, paint, seamless, shine, toWebp, newCanvas, context } = window.painter
  const { w, h, small, wide, tile, glow = [] } = piece
  const k = paintedAt
  const webp = (canvas) => toWebp(canvas, w * density, h * density, quality)

  if (tile) {
    const source = await rasterize(piece.base, w * 1.25, h * 1.25, k)
    const painted = paint(source, {
      scale: k,
      seed,
      bristle: 0.012,
      warm: 3,
      brushes: [
        { size: 15, long: 7, gap: 0.55, jitter: 0.018 },
        { size: 7, long: 7, fill: 0.16, jitter: 0.018 },
      ],
      flow: (x, y, random) => Math.sin(x / 50 + y / 70) * 0.18 + (random() - 0.5) * 0.3,
    })
    return webp(seamless(painted, w * k))
  }

  const [base, ink] = await Promise.all(
    [piece.base, piece.ink].map((code) => rasterize(code, w + 2 * pad, h + 2 * pad, k)),
  )
  const flat = !small && !wide
  const painted = paint(base, {
    scale: k,
    seed,
    bristle: flat ? 0.02 : 0.06,
    warm: flat ? 3 : 5,
    brushes: small
      ? [
          { size: 4, long: 3, gap: 0.6 },
          { size: 2.2, long: 4, when: 20, fill: 0.3 },
          { size: 1.2, long: 3, when: 34, fill: 0.02 },
        ]
      : wide
        ? [
            { size: 16, long: 7, gap: 0.5 },
            { size: 8, long: 7, when: 20, fill: 0.35 },
          ]
        : [
            { size: 11, long: 6, gap: 0.55, jitter: 0.022 },
            { size: 5, long: 6, when: 22, fill: 0.2, jitter: 0.025 },
            { size: 2.4, long: 5, when: 30, fill: 0.02 },
          ],
    flow: (x, y, random) =>
      (small ? 1.2 : Math.sin(x / 40) * 0.12) + (random() - 0.5) * (small ? 0.8 : 0.25),
  })
  const out = newCanvas(w * k, h * k)
  const g = context(out)
  const put = (canvas) => g.drawImage(canvas, -pad * k, -pad * k)
  put(painted)
  put(ink)
  if (glow.length > 0) {
    shine(g, glow, k)
    // Light stays on the building, and the ink on top of it.
    g.globalCompositeOperation = 'destination-in'
    put(base)
    g.globalCompositeOperation = 'source-over'
    put(ink)
  }
  return webp(out)
}

async function paintHarbour({ layers, w, h, sea, pad, density: k, quality }) {
  const { rasterize, paint, shine, toWebp, newCanvas, context } = window.painter
  const image = {}
  for (const [name, code] of Object.entries(layers)) {
    image[name] = await rasterize(code, w + 2 * pad, h + 2 * pad, k)
  }
  const out = newCanvas(w * k, h * k)
  const g = context(out)
  const put = (canvas) => g.drawImage(canvas, -pad * k, -pad * k)
  const layer = (name, options) =>
    put(paint(image[name], { scale: k, bristle: 0.07, jitter: 0.05, warm: 5, ...options }))
  const about = (angle, spread) => (x, y, random) => angle + (random() - 0.5) * spread
  const solid = [
    { size: 7, long: 4, gap: 0.6 },
    { size: 3.5, long: 4, when: 22, fill: 0.3 },
    { size: 1.8, long: 4, when: 34, fill: 0.02 },
  ]

  layer('sky', {
    seed: 3,
    bristle: 0.1,
    warm: 6,
    brushes: [
      { size: 22, long: 6, gap: 0.5, jitter: 0.06 },
      { size: 12, long: 7, when: 20, fill: 0.35 },
      { size: 6, long: 7, when: 26, fill: 0.1 },
    ],
    flow: (x, y, random) =>
      (y < sea + pad ? Math.sin(x / 70 + y / 40) * 0.35 - 0.12 : Math.sin(x / 34 + y / 9) * 0.16) +
      (random() - 0.5) * 0.25,
  })
  layer('waves', { seed: 4, bristle: 0.06, brushes: [{ size: 3, long: 6, gap: 0.7 }] })
  layer('clouds', {
    seed: 5,
    brushes: [
      { size: 8, long: 4, gap: 0.6 },
      { size: 4.5, long: 4, fill: 0.3 },
    ],
    flow: (x, y, random) => Math.sin(x / 9) * 0.9 + (random() - 0.5),
  })
  layer('hills', {
    seed: 6,
    brushes: [
      { size: 6, long: 4, gap: 0.6 },
      { size: 3, long: 4, fill: 0.2 },
    ],
    flow: about(0.5, 0.6),
  })

  // The beam of the lighthouse, behind it.
  g.save()
  g.globalCompositeOperation = 'screen'
  g.filter = `blur(${3 * k}px)`
  const beam = g.createLinearGradient(305 * k, 67 * k, 60 * k, 20 * k)
  beam.addColorStop(0, 'rgba(255,240,170,.85)')
  beam.addColorStop(1, 'rgba(255,240,170,0)')
  g.fillStyle = beam
  g.beginPath()
  for (const [x, y] of [
    [305, 64],
    [-10, -14],
    [-10, 58],
    [305, 71],
  ])
    g.lineTo(x * k, y * k)
  g.fill()
  g.restore()

  layer('shadows', { seed: 11, brushes: [{ size: 5, long: 6 }] })
  layer('land', { seed: 8, brushes: solid, flow: about(1.3, 0.9) })
  put(image.landInk)
  shine(
    g,
    [
      [305, 67, 60, 0.75],
      [305, 118, 16, 0.5],
      [347, 143, 18, 0.6],
    ],
    k,
  )
  layer('boat', { seed: 9, brushes: solid, flow: about(1.4, 0.6) })
  put(image.boatInk)
  layer('foam', { seed: 10, brushes: [{ size: 3, long: 5 }] })
  return toWebp(out, w * k, h * k, quality)
}
