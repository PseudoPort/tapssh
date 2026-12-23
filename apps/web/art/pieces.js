// The painted pieces of the interface: panels, buttons, keys, small icons, and
// one building for each server.

import { INK, circle, curve, gradient, line, path, ring, svg } from './shapes.js'

// ───────── Panels and buttons ─────────

const TONES = {
  paper: { face: [[0, '#fff6df'], [0.7, '#ffeecb'], [1, '#f6d9a6']], edge: '#c98b57' },
  lit: { face: [[0, '#fbffd9'], [0.6, '#e9f7b8'], [1, '#cfe88c']], edge: '#5f9e4c' },
  yellow: { face: [[0, '#ffe985'], [0.45, '#ffd043'], [0.55, '#ffc02c'], [1, '#ffae1f']], edge: '#c8701a' },
  butter: { face: [[0, '#fffce9'], [0.5, '#fff1b5'], [1, '#f6d273']], edge: '#b9812f' },
  cream: { face: [[0, '#fffaf0'], [0.5, '#fdeed2'], [1, '#ecd0a2']], edge: '#a9704c' },
  coral: { face: [[0, '#ffa585'], [0.5, '#f4745a'], [1, '#e25548']], edge: '#8c2b46' },
  night: { face: [[0, '#6a68b8'], [0.5, '#4b4696'], [1, '#3a3178']], edge: '#1f1a49' },
}

/** A box whose corners are not quite even. */
const box = (x, y, w, h, r) =>
  `M${x + r} ${y}Q${x + w / 2} ${y - 0.8} ${x + w - r} ${y}Q${x + w} ${y} ${x + w} ${y + r}Q${x + w + 0.8} ${y + h / 2} ${x + w} ${y + h - r}Q${x + w} ${y + h} ${x + w - r} ${y + h}Q${x + w / 2} ${y + h + 0.8} ${x + r} ${y + h}Q${x} ${y + h} ${x} ${y + h - r}Q${x - 0.8} ${y + h / 2} ${x} ${y + r}Q${x} ${y} ${x + r} ${y}Z`

/** A thick piece: a face, a darker edge below it, and an ink line around both. */
function slab(tone, w, h, { r = 14, lip = 6, shine = 0.8, ink = 2.6 } = {}) {
  const { face, edge } = TONES[tone]
  const m = 3
  const [right, bottom, faceHeight] = [w - m, h - m, h - 2 * m - lip]
  const white = (d, width, opacity) =>
    `<path d="${d}" stroke="#fff" stroke-width="${width}" stroke-linecap="round" opacity="${opacity}"/>`
  const base = [
    path(box(m, m + lip, w - 2 * m, faceHeight, r), edge),
    path(box(m, m, w - 2 * m, faceHeight, r), 'url(#face)'),
    white(`M${m + r} ${m + 4.5}H${w - m - r - 4}`, 3, shine),
    white(`M${m + 4.5} ${m + r}v${Math.max(2, faceHeight - 2 * r - 4)}`, 2.4, shine * 0.6),
  ]
  const outline = `M${m} ${m + r}Q${m} ${m} ${m + r} ${m}H${right - r}Q${right} ${m} ${right} ${m + r}V${bottom - r}Q${right} ${bottom} ${right - r} ${bottom}H${m + r}Q${m} ${bottom} ${m} ${bottom - r}Z`
  const fold = `M${m} ${m + faceHeight - r}Q${m} ${m + faceHeight} ${m + r} ${m + faceHeight}H${right - r}Q${right} ${m + faceHeight} ${right} ${m + faceHeight - r}`
  return {
    w,
    h,
    base: svg(w, h, base.join(''), { wobble: 1.3, defs: gradient('face', face) }),
    ink: svg(w, h, line(outline, ink) + line(fold, 1.6, INK, 'opacity=".55"'), { wobble: 1.3 }),
  }
}

/** A sunken field: the shadow falls inside, along the top. */
function well(w, h, { fill = '#fffdf4', shadow = '#d9b98a', ink = INK } = {}) {
  const m = 3
  const shape = box(m, m, w - 2 * m, h - 2 * m, 14)
  const inside = `M${m + 3} ${m + 16}Q${m + 3} ${m + 4} ${m + 16} ${m + 4}H${w - m - 16}Q${w - m - 3} ${m + 4} ${w - m - 3} ${m + 16}`
  return {
    w,
    h,
    base: svg(w, h, path(shape, fill) + line(inside, 6, shadow), { wobble: 1.3 }),
    ink: svg(w, h, line(shape, 2.6, ink), { wobble: 1.3 }),
  }
}

function round(size, tone) {
  const { face, edge } = TONES[tone]
  const [c, r] = [size / 2, size / 2 - 4]
  const shine = `M${c - r * 0.62} ${c - r * 0.42}Q${c - r * 0.3} ${c - r * 0.82} ${c + r * 0.1} ${c - r * 0.84}`
  const base = circle(c, c + 2.5, r, edge) + circle(c, c - 1, r, 'url(#face)') + line(shine, 3, '#fff', 'opacity=".85"')
  const rim = `<ellipse cx="${c}" cy="${c + 0.8}" rx="${r}" ry="${r + 1.8}" fill="none" stroke="${INK}" stroke-width="2.6"/>`
  return {
    w: size,
    h: size,
    base: svg(size, size, base, { wobble: 1, defs: gradient('face', face) }),
    ink: svg(size, size, rim, { wobble: 1 }),
  }
}

/** Slides in from the bottom of a phone, so it has no lower edge. */
function sheet(w, h) {
  const [r, m] = [26, 2]
  const shape = `M${m} ${h + 30}V${m + r}Q${m} ${m} ${m + r} ${m}Q${w / 2} ${m - 1} ${w - m - r} ${m}Q${w - m} ${m} ${w - m} ${m + r}V${h + 30}`
  const shine = line(`M${m + r} ${m + 5}H${w - m - r}`, 3.4, '#fff', 'opacity=".85"')
  return {
    w,
    h,
    base: svg(w, h, path(shape + 'Z', 'url(#face)') + shine, {
      wobble: 1.3,
      defs: gradient('face', [[0, '#fff8e6'], [0.4, '#fff1d3'], [1, '#fbe6bf']]),
    }),
    ink: svg(w, h, line(shape, 3), { wobble: 1.3 }),
  }
}

/** Water across the whole screen, with a gold rope along one side. */
function strip(w, h, colors, rope) {
  const stops = colors.map(([at, color]) => `<stop offset="${at}" stop-color="${color}"/>`).join('')
  const defs = `<linearGradient id="face" x1="0" y1="0" x2="0" y2="${h}" gradientUnits="userSpaceOnUse">${stops}</linearGradient>`
  return {
    w,
    h,
    wide: true,
    base: svg(w, h, `<rect x="-40" y="-40" width="${w + 80}" height="${h + 80}" fill="url(#face)"/>`, { wobble: 0, defs }),
    ink: svg(w, h, line(`M-30 ${rope}H${w + 30}`, 7) + line(`M-30 ${rope}H${w + 30}`, 2.8, '#ffd23f'), { wobble: 1.6 }),
  }
}

/** Seamless when repeated. */
const texture = (size, color) => ({
  w: size,
  h: size,
  tile: true,
  base: `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 10 10"><rect width="10" height="10" fill="${color}"/></svg>`,
})

// ───────── Buildings, on a grid of 64 ─────────

const mound =
  path(curve([[3, 57], [12, 51], [32, 49], [52, 51], [61, 57], [50, 62], [32, 63], [13, 62]]), '#3b8f62') +
  path(curve([[4, 56], [13, 51], [32, 49], [51, 51], [59, 55], [46, 57], [32, 56], [16, 58]]), '#8fd06a')
const moundInk = line(curve([[13, 51], [3, 57], [13, 62], [32, 63], [50, 62], [61, 57], [51, 51]], false), 2)

/** Each gets the colour of its glass and of the shine on it, and returns colours and ink. */
const BUILDINGS = {
  shop: (glass, shine) => {
    const awning = [0, 1, 2, 3, 4].map((i) => `M${8 + i * 9.6} 21h9.6v9q0 5-4.8 5t-4.8-5z`)
    return [
      path('M12 24h40v31H12z', '#ffe7c2') + path('M41 24h11v31H41z', '#dcaea6') +
        path('M10 11h44v10H10z', '#35a7a7') + path('M42 11h12v10H42z', '#1d6f8c') + path('M12 12h26v3H12z', '#8fe3cf') +
        awning.map((d, i) => path(d, i % 2 ? '#fff3dc' : i > 2 ? '#c93f45' : '#f2654c')).join('') +
        path('M8 21h48v3H8z', '#7a2a48', 'opacity=".25"') +
        path('M17 38h14v11H17z', glass) + path('M17 38h6l-4 11h-2z', shine) +
        path('M37 38h10v17H37z', '#2a5a7a') + path('M38 39h4v15h-4z', '#4f93ab'),
      line('M12 34v20M52 34v20', 2) + line('M10 11h44v10H10z', 2.2) + awning.map((d) => line(d, 1.7)).join('') +
        line('M17 38h14v11H17zM24 38v11M37 55V38h10v17', 1.6),
    ]
  },
  cottage: (glass, shine) => [
    path('M42 10h7v16h-7z', '#c9705d') + path('M14 32h36v23H14z', '#ffe7c2') + path('M40 32h10v23H40z', '#c9a3b4') +
      path('M7 35L30 9h6L57 35Z', '#8a5fc7') + path('M34 9h2L57 35H47Z', '#56398f') + path('M7 35L30 9h3L15 35Z', '#c5a0f0') +
      circle(32, 27, 5, glass) + path('M20 39h10v9H20z', glass) + path('M20 39h5l-3 9h-2z', shine) +
      path('M36 55V44q0-5 5-5t5 5v11z', '#7a3b52') + path('M37 54V44q0-4 3-4v14z', '#a95f68'),
    line('M14 35v19M50 35v19', 2) + line('M7 35L30 9h6L57 35Z', 2.4) + line('M42 14v-4h7v14', 1.8) + ring(32, 27, 5) +
      line('M20 39h10v9H20zM25 39v9M36 55V44q0-5 5-5t5 5v11', 1.6),
  ],
  silo: (glass, shine) => [
    path('M15 24V52Q32 60 49 52V24Z', '#ffc64a') + path('M38 24V56Q45 55 49 52V24Z', '#c9762c') + path('M15 24V52Q19 54.5 23 55.5V24Z', '#ffe89a') +
      path('M15 33Q32 41 49 33V37Q32 45 15 37ZM15 44Q32 52 49 44V48Q32 56 15 48Z', '#e08a2c') +
      path('M38 39.5Q45 37 49 33V37Q45 41 38 43ZM38 50.5Q45 48 49 44V48Q45 52 38 54Z', '#8f4a2c') +
      path('M12 25Q14 14 32 8Q50 14 52 25Q32 33 12 25Z', '#ef5f4c') + path('M33 8Q50 14 52 25Q46 28 39 29Q42 16 33 8Z', '#a8324f') + path('M13 24Q15 15 28 10Q20 17 20 27Z', '#ffa98a') +
      circle(32, 8, 3, '#ffd23f') + path('M27 37.5h9v6.5q-4 1-9 0z', glass) + path('M27 37.5h4l-2 6.5h-2z', shine),
    line('M15 26V52Q32 60 49 52V26', 2.3) + line('M12 25Q14 14 32 8Q50 14 52 25Q32 33 12 25Z', 2.3) +
      line('M15 35Q32 43 49 35M15 46Q32 54 49 46', 1.5) + line('M27 37.5h9v7q-4 1-9 0z', 1.5) + ring(32, 7.5, 3),
  ],
  tower: (glass, shine) => [
    path('M20 55L23 24H41L44 55Z', '#ff9fae') + path('M35 24H41L44 55H35Z', '#b34f7d') + path('M20 55L23 24H27L25 55Z', '#ffd3cf') +
      path('M16 25q0-8 16-8t16 8q-16 6-32 0z', '#4b3f7a') + path('M18 24q1-5 13-6l-6 8q-5 0-7-2z', '#8a80bd') +
      path('M30 6h4v12h-4z', '#7b8bb0') + circle(32, 6, 4, glass === DARK[0] ? '#ff7d55' : '#ffe680') +
      path('M28 30h8v7h-8z', glass) + path('M28 30h3.5l-2 7H28z', shine) + path('M28 55V46q0-4 4-4t4 4v9z', '#4d2a5c'),
    line('M20.2 54L23 26M41 26L43.8 54', 2.2) + line('M16 25q0-8 16-8t16 8q-16 6-32 0z', 2.2) + line('M30.5 16V10M33.5 16V10', 1.4) +
      ring(32, 6, 4, 1.9) + line('M28 30h8v7h-8zM28 55V46q0-4 4-4t4 4v9', 1.5),
  ],
  barn: (glass, shine) => [
    path('M10 30L18 16H46L54 30V55H10Z', '#e85c4a') + path('M42 16H46L54 30V55H44V30Z', '#9c2f4d') + path('M10 30L18 16H23L15 31V55H10Z', '#ff947a') +
      path('M6 31L16 13H48L58 31L52 33L45 18H19L12 33Z', '#3f7fc4') + path('M44 13H48L58 31L52 33L45 18Z', '#234f8f') + path('M6 31L16 13H20L10 32Z', '#8cc3ec') +
      path('M20 36h24v19H20z', '#fff0d8') + path('M36 36h8v19h-8z', '#d9b9b4') + path('M22.5 38.5h19v14h-19z', '#c9503f') +
      line('M22.5 38.5l19 14M41.5 38.5l-19 14', 3, '#fff0d8') +
      path('M27 22h10v8H27z', glass) + path('M27 22h5l-3 8h-2z', shine),
    line('M10 33V54M54 33V54', 2.2) + line('M6 31L16 13H48L58 31L52 33L45 18H19L12 33Z', 2.2) + line('M20 55V36h24v19', 1.8) + line('M27 22h10v8H27zM32 22v8', 1.5),
  ],
  windmill: (glass, shine) => {
    const sails = [18, 108, 198, 288]
    const turned = (body) => sails.map((angle) => `<g transform="rotate(${angle} 32 25)">${body}</g>`).join('')
    return [
      path('M21 55L25 27H39L43 55Z', '#fff0d6') + path('M34 27H39L43 55H36Z', '#d9b3b6') + path('M21 55L25 27H28L25.5 55Z', '#fffbea') +
        path('M22.5 28q1-12 9.5-14 8.5 2 9.5 14-9.5 4-19 0z', '#3f9aa8') + path('M33 14q7.5 3 8.5 14l-6 1.3q1-9-2.5-15.3z', '#1f6480') + path('M24 27q1-9 7-12-3.5 5-3.5 13z', '#8fdcd0') +
        path('M28.5 36h7v7h-7z', glass) + path('M28.5 36h3l-1.7 7h-1.3z', shine) + path('M28.5 55v-6q0-3.5 3.5-3.5t3.5 3.5v6z', '#7a4a3f') +
        turned(path('M33 21L33.5 3.5H40L39 19.5Z', '#ffdf9a') + path('M36.5 20L37 3.5H40L39 19.5Z', '#ff9d6b')) + circle(32, 25, 3, '#ffd23f'),
      line('M21.2 54L24.5 30M39.5 30L42.8 54', 2.2) + line('M22.5 28q1-12 9.5-14 8.5 2 9.5 14-9.5 4-19 0z', 2.2) + line('M28.5 36h7v7h-7zM28.5 55v-6q0-3.5 3.5-3.5t3.5 3.5v6', 1.5) +
        turned(line('M32 24L33 2.5', 1.9) + line('M33 21L33.5 3.5H40L39 19.5ZM33.3 9.5h6.4M33.2 15h6', 1.3)) + ring(32, 25, 3, 1.8),
    ]
  },
  lighthouse: (glass, shine) => [
    path('M22.5 55L26 22H38L41.5 55Z', '#fff0d6') + path('M34 22H38L41.5 55H36Z', '#cbb2cc') + path('M22.5 55L26 22H28.5L26 55Z', '#fffbea') +
      path('M23.7 44L24.7 35H39.3L40.3 44Z', '#f2654c') + path('M35.3 44L35 35H39.3L40.3 44Z', '#a4335a') + path('M25.6 27L26 22H38L38.4 27Z', '#f2654c') + path('M34.5 27V22H38L38.4 27Z', '#a4335a') +
      path('M21 23q11 4 22 0v-3.5H21z', '#4b3f7a') + path('M22 20h12v2.5q-7 .5-12-.5z', '#8a80bd') +
      path('M26 19.5V11h12v8.5z', glass) + path('M26 19.5V11h4.5v8.5z', shine) + path('M23 12q1.5-7 9-9 7.5 2 9 9-9 3-18 0z', '#35a7a7') + path('M33 3.2q6.5 2 8 8.8l-5 1q0-6-3-9.8z', '#1d6f8c') +
      path('M28.5 55v-4.5q0-3.5 3.5-3.5t3.5 3.5V55z', '#27506f'),
    line('M22.6 54L25.7 24M38.3 24L41.4 54', 2.2) + line('M21 23v-3.5h22V23q-11 4-22 0z', 1.8) + line('M26 19.5V12M38 19.5V12M32 19.5v-7', 1.5) +
      line('M23 12q1.5-7 9-9 7.5 2 9 9-9 3-18 0z', 2.2) + line('M28.5 55v-4.5q0-3.5 3.5-3.5t3.5 3.5V55', 1.5),
  ],
  observatory: (glass, shine) => [
    path('M12 33h40v22H12z', '#ffe7c2') + path('M41 33h11v22H41z', '#c9a3b4') + path('M12 33h6v22h-6z', '#fff7e2') +
      path('M10 33Q11 12 32 10Q53 12 54 33Z', '#6f86d6') + path('M38 11Q53 15 54 33H45Q46 19 38 11Z', '#3f4c9c') + path('M12 32Q13 17 25 12Q19 20 19 32Z', '#b3c4ff') +
      path('M28 33L30.5 10.5Q35 9.5 38 11.5L38.5 33Z', '#2b3270') + path('M44 6l5 3.5L37.5 24 32 20z', '#ffd043') + path('M47 8l2 1.5L37.5 24l-2-1.5z', '#c8701a') +
      path('M9 32h46v5H9z', '#a86a57') + path('M9 32h46v2H9z', '#e0a184') +
      path('M18 42h9v7h-9z', glass) + path('M18 42h4l-2 7h-2z', shine) + path('M34 55V46q0-4 4.5-4t4.5 4v9z', '#4d2a5c'),
    line('M12 37v17M52 37v17', 2.2) + line('M10 32Q11 12 32 10Q53 12 54 32', 2.3) + line('M28.5 32L30.5 11M38.5 32V12', 1.5) + line('M44 6l5 3.5L37.5 24 32 20z', 1.7) +
      line('M9 32h46v5H9z', 1.8) + line('M18 42h9v7h-9zM22.5 42v7M34 55V46q0-4 4.5-4t4.5 4v9', 1.5),
  ],
}

const DARK = ['#3f6f9c', '#7fb4cf']
const LIT = ['#ffe680', '#fff9d8']

function building(name, lit) {
  const [colors, ink] = BUILDINGS[name](...(lit ? LIT : DARK))
  return {
    w: 64,
    h: 66,
    small: true,
    base: svg(64, 66, mound + colors, { wobble: 1.1 }),
    ink: svg(64, 66, moundInk + ink, { wobble: 1.1 }),
    glow: lit ? [[24, 43, 15, 0.6]] : [],
  }
}

// ───────── Icons, on a grid of 32 ─────────

const page =
  path('M6 3h14l7 7v19H6z', '#fff8e8') + path('M21 11h6v18h-6z', '#ecd3ac') + path('M20 3l7 7h-7z', '#d9a874')
const pageInk = line('M6 3h14l7 7v19H6z', 2) + line('M20 3v7h7', 1.7)

const ICONS = {
  folder: [
    path('M3 7q0-2 2-2h7l3 3.5h12q2 0 2 2V26H3z', '#d98a2b') + path('M3 12.5h26V25q0 2-2 2H5q-2 0-2-2z', '#ffc64a') + path('M22 12.5h7V25q0 2-2 2h-5z', '#eb9a2c') + path('M5 14h13v2.5H5z', '#fff0b0'),
    line('M3 25V7q0-2 2-2h7l3 3.5h12q2 0 2 2V25q0 2-2 2H5q-2 0-2-2z', 2) + line('M3 12.5h26', 1.7),
  ],
  file: [page, pageInk + line('M10.5 14.5h11M10.5 19h11M10.5 23.5h7', 1.8, '#a97a5a')],
  code: [page + path('M6 20h21v9H6z', '#35a7a7') + path('M21 20h6v9h-6z', '#1d6f8c'), pageInk + line('M6 20h21', 1.6) + line('M13 22l-2.5 2.5L13 27M19.5 22l2.5 2.5-2.5 2.5', 1.8, '#fff6df') + line('M10.5 14.5h10', 1.8, '#a97a5a')],
  image: [
    path('M4 6h24v20H4z', '#c9705d') + path('M7 9h18v14H7z', '#8fdcd8') + path('M7 17q6-3 18 0v6H7z', '#2f9fac') + circle(20, 13, 2.5, '#fff0a8') + path('M7 23v-3l5-6 5 5 2-2 6 6z', '#4f9a68'),
    line('M4 6h24v20H4z', 2) + line('M7 9h18v14H7z', 1.5) + line('M7 20l5-6 5 5 2-2 6 5.5', 1.4),
  ],
  archive: [
    path('M4 11h24v16H4z', '#c98b57') + path('M22 11h6v16h-6z', '#955838') + path('M3 6h26v6H3z', '#e6b07a') + path('M22 6h7v6h-7z', '#b9764a') + path('M13.5 6h5v21h-5z', '#ffd043') + path('M13 14h6v5h-6z', '#fff0b0'),
    line('M4 12v15h24V12', 2) + line('M3 6h26v6H3z', 2) + line('M13 14h6v5h-6z', 1.6),
  ],
  link: [page + path('M9 25q0-9 8-9v-4l7 6.5-7 6.5v-4q-5 0-8 4z', '#f2654c'), pageInk + line('M9 25q0-9 8-9v-4l7 6.5-7 6.5v-4q-5 0-8 4z', 1.5)],
}

/** Larger ones, on a grid of 56. */
const SIGNS = {
  shield: [
    path('M28 4L49 11V27Q49 44 28 52Q7 44 7 27V11Z', '#ffd043') + path('M28 9L45 14.5V27Q45 40.5 28 47Q11 40.5 11 27V14.5Z', '#35a7a7') + path('M28 9L45 14.5V27Q45 40.5 28 47Z', '#1d6f8c') + path('M13.5 16L25 12.5V17L14 21Z', '#8fe3cf'),
    line('M28 4L49 11V27Q49 44 28 52Q7 44 7 27V11Z', 2.6) + line('M28 9L45 14.5V27Q45 40.5 28 47Q11 40.5 11 27V14.5Z', 1.5) + line('M19 27.5L26 34.5L38 21', 7.5) + line('M19 27.5L26 34.5L38 21', 4, '#fff6df'),
  ],
  storm: [
    path(curve([[28, 5], [34, 9], [51, 41], [48, 49], [28, 51], [8, 49], [5, 41], [22, 9]], true, 0.12), '#ff7d55') + path(curve([[30, 6], [34, 9], [51, 41], [48, 49], [32, 51], [42, 42]], true, 0.12), '#c93f45') + path('M27 11L13 38L17 40L29 15Z', '#ffb894'),
    line(curve([[28, 5], [34, 9], [51, 41], [48, 49], [28, 51], [8, 49], [5, 41], [22, 9]], true, 0.12), 2.6) + line('M28 19V33', 8.5) + line('M28 19V33', 4.6, '#fff6df') + circle(28, 42, 4.6, INK) + circle(28, 42, 2.6, '#fff6df'),
  ],
}

const drawing = (size, [colors, ink]) => ({
  w: size,
  h: size,
  small: true,
  base: svg(size, size, colors, { wobble: 0.9 }),
  ink: svg(size, size, ink, { wobble: 0.9 }),
})

/** The sail of the boat, as the icon of the app. */
const appIcon = () => ({
  w: 128,
  h: 128,
  small: true,
  base: svg(
    128,
    128,
    path('M-40 -40H168V168H-40Z', '#2b74b4') + path('M-40 -40H168V40Q60 60 -40 30Z', '#1b3f86') + circle(96, 84, 44, '#ffe49a', 'opacity=".55"') + path('M-40 86H168V168H-40Z', '#17799a') + path('M-40 104Q60 92 168 106V168H-40Z', '#115e86') +
      path('M46 10Q112 40 114 98Q80 110 46 108Z', '#fff3d6') + path('M88 34Q112 60 114 98Q104 102 94 104Q100 66 88 34Z', '#e8cdc2') + path('M46 86Q86 94 112 82Q114 90 114 98Q80 110 46 108Z', '#e3c3bd') +
      path('M38 14Q14 54 8 100Q22 108 38 106Z', '#35b0a7') + path('M8 100Q10 86 16 72Q24 92 38 92V106Q22 108 8 100Z', '#1b7a8c') + path('M39 4h6v110h-6z', '#8a5545') +
      path('M2 108Q62 124 126 104Q120 128 108 140H20Q6 128 2 108Z', '#ff8a5c') + path('M2 108Q62 124 126 104L124 113Q62 131 5 117Z', '#ffe0a8'),
    { wobble: 1.4 },
  ),
  ink: svg(
    128,
    128,
    line('M46 10Q112 40 114 98Q80 110 46 108Z', 4.4) + line('M38 14Q14 54 8 100Q22 108 38 106Z', 4.4) + line('M39 4V112M45 4V112', 3) + line('M2 108Q62 124 126 104Q120 128 108 140H20Q6 128 2 108Z', 4.4) +
      line('M58 52l17 17-17 17', 9.5, '#d5493f') + line('M80 90h18', 9.5, '#d5493f'),
    { wobble: 1.4 },
  ),
})

/** Every picture but the harbour, by the name of its file. */
export const pieces = {
  paper: slab('paper', 358, 300, { r: 16 }),
  lit: slab('lit', 358, 88, { r: 16 }),
  ...Object.fromEntries(
    ['yellow', 'cream', 'coral', 'night'].map((tone) => [
      tone,
      slab(tone, 240, 56, { r: 15, shine: tone === 'night' ? 0.35 : 0.8 }),
    ]),
  ),
  ...Object.fromEntries(
    ['cream', 'yellow', 'butter'].map((tone) => [`key-${tone}`, slab(tone, 46, 46, { r: 11, lip: 5, ink: 2.3 })]),
  ),
  round: round(48, 'cream'),
  well: well(358, 50),
  'well-wrong': well(358, 50, { fill: '#ffe6dc', shadow: '#f0a08c', ink: '#a52a3a' }),
  sheet: sheet(390, 420),
  head: strip(390, 66, [[0, '#1b3f86'], [0.6, '#2b74b4'], [1, '#3f97bd']], 62),
  deck: strip(390, 116, [[0, '#1d6f92'], [0.4, '#145a80'], [1, '#0c3c63']], 4),
  parchment: texture(320, '#fff3d6'),
  ...Object.fromEntries(
    Object.keys(BUILDINGS).flatMap((name) => [
      [name, building(name, false)],
      [`${name}-lit`, building(name, true)],
    ]),
  ),
  ...Object.fromEntries(Object.entries(ICONS).map(([name, parts]) => [`icon-${name}`, drawing(32, parts)])),
  ...Object.fromEntries(Object.entries(SIGNS).map(([name, parts]) => [`sign-${name}`, drawing(56, parts)])),
  app: appIcon(),
}
