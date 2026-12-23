// The harbour behind the list of servers, in layers from far to near.

import { INK, circle, curve, line, path, poly, svg, wave } from './shapes.js'

export const W = 390
export const H = 844
/** Where the sea begins. */
export const SEA = 172

/** Random numbers that are the same every time. */
function seeded(seed) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 4294967296
  }
}

const stops = (colors) =>
  colors.map(([at, color]) => `<stop offset="${at}" stop-color="${color}"/>`).join('')

function sky() {
  const sea = [
    [0, '#6cc3b4'], [0.04, '#2f9fac'], [0.11, '#17799a'], [0.26, '#115e86'], [0.55, '#0d4a74'], [1, '#0a355c'],
  ]
  const air = [
    [0, '#1b3f86'], [0.3, '#2b74b4'], [0.58, '#5fb7c9'], [0.8, '#ffe0a0'], [1, '#ffab6e'],
  ]
  const defs = `
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="${SEA}" gradientUnits="userSpaceOnUse">${stops(air)}</linearGradient>
    <linearGradient id="sea" x1="0" y1="${SEA}" x2="0" y2="${H}" gradientUnits="userSpaceOnUse">${stops(sea)}</linearGradient>
    <radialGradient id="sun" cx="172" cy="${SEA}" r="130" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#fff6c4"/>
      <stop offset=".25" stop-color="#ffe49a" stop-opacity=".85"/>
      <stop offset="1" stop-color="#ffd08a" stop-opacity="0"/>
    </radialGradient>`
  const sweep = (points, color, opacity) => path(curve(points), color, `opacity="${opacity}"`)
  const body = [
    `<rect x="-40" y="-40" width="${W + 80}" height="${SEA + 44}" fill="url(#sky)"/>`,
    sweep([[-20, 40], [80, 22], [190, 44], [300, 20], [420, 34], [420, 52], [300, 42], [190, 66], [80, 44], [-20, 62]], '#4a93c8', 0.45),
    sweep([[-20, 92], [90, 78], [210, 96], [330, 74], [420, 84], [420, 98], [330, 92], [200, 114], [90, 96], [-20, 110]], '#9fdcd8', 0.5),
    circle(172, SEA, 130, 'url(#sun)'),
    circle(172, SEA - 2, 24, '#fff8d2'),
    `<rect x="-40" y="${SEA}" width="${W + 80}" height="${H - SEA + 40}" fill="url(#sea)"/>`,
  ]
  return svg(W, H, body.join(''), { wobble: 0, defs })
}

function waves() {
  const random = seeded(7)
  let body = ''
  // The path of the sun on the water.
  for (let i = 0; i < 11; i++) {
    const y = SEA + 3 + i * i * 0.42 + i * 1.6
    const w = 62 - i * 3 + random() * 16
    const x = 172 - w / 2 + (random() - 0.5) * 16
    body += wave(x, y, w, 2 + i * 0.35, i < 4 ? '#fff0b4' : '#ffd08c', 0.95 - i * 0.06)
  }
  for (let y = SEA + 5; y < H; ) {
    const near = (y - SEA) / (H - SEA)
    const gap = 7 + near * 34
    const count = Math.round(7 - near * 3)
    for (let i = 0; i < count; i++) {
      const w = 26 + near * 84 + random() * 30
      const h = 2 + near * 6
      const x = (i + random() * 0.8) * (W / count) - 20
      const crest = near < 0.08 ? '#8fdccb' : near < 0.3 ? '#2f94ae' : '#1b6b92'
      body += wave(x, y + random() * gap * 0.7, w, h, crest, 0.75)
      if (random() > 0.45) {
        body += wave(x + 10, y + gap * 0.45, w * 0.8, h, near < 0.1 ? '#1d8199' : '#0a3d64', 0.6)
      }
    }
    y += gap
  }
  return svg(W, H, body, { wobble: 1.5 })
}

function cloud(cx, cy, size, flip = 1) {
  const at = ([x, y, r]) => circle(cx + x * size * flip, cy + y * size, r * size, 'inherit')
  const puffs = [[-44, 6, 13], [-26, -4, 19], [-2, -14, 24], [22, -4, 19], [42, 5, 13], [58, 10, 8], [-60, 11, 7]]
  const layer = (color, puffs) => `<g fill="${color}">${puffs.map(at).join('').replaceAll(' fill="inherit"', '')}</g>`
  return [
    `<rect x="${cx - 64 * size}" y="${cy + 4 * size}" width="${128 * size}" height="${14 * size}" rx="${7 * size}" fill="#7f8fc4"/>`,
    layer('#7f8fc4', puffs),
    layer('#e6b3b4', puffs.map(([x, y, r]) => [x - 2, y - 3, r * 0.9])),
    layer('#ffdcae', puffs.map(([x, y, r]) => [x - 4, y - 6, r * 0.74])),
    layer('#fff4d3', puffs.slice(1, 5).map(([x, y, r]) => [x - 7, y - 10, r * 0.46])),
  ].join('')
}

const clouds = () =>
  svg(W, H, cloud(196, 92, 0.92) + cloud(70, 128, 0.62, -1) + cloud(364, 118, 0.6), { wobble: 5, freq: 0.03, seed: 9 })

function hills() {
  const hill = (points, dark, lit) => {
    const [first, last] = [points[0], points.at(-1)]
    const foot = [[last[0] + 6, SEA + 2], [first[0] - 6, SEA + 2]]
    const under = [...points].reverse().map(([x, y]) => [x + 3, y + 7])
    return path(curve([...points, ...foot], true, 0.12), dark) + path(curve([...points, ...under], true, 0.12), lit)
  }
  const body = [
    hill([[-14, 158], [10, 146], [34, 137], [58, 143], [78, 151], [104, 157], [122, 166]], '#4a78a8', '#86b3c6'),
    hill([[196, 166], [218, 156], [240, 143], [262, 139], [286, 148], [318, 143], [350, 134], [396, 144]], '#456fa3', '#7fadc4'),
    hill([[-10, 166], [16, 158], [44, 156], [66, 163], [84, 168]], '#2f6f86', '#5fb08f'),
  ]
  return svg(W, H, body.join(''), { wobble: 2.4 })
}

// ───────── The rock with the lighthouse and a cottage ─────────

function rock() {
  const facet = (points, color) => path(poly(points), color)
  const top = [[246, 212], [254, 194], [264, 184], [270, 168], [282, 158], [300, 153], [324, 152], [348, 155], [372, 149], [400, 145], [430, 142]]
  const foot = [[430, 236], [396, 238], [360, 235], [322, 239], [286, 235], [256, 236], [242, 232]]
  return [
    path(curve([...top, ...foot], true, 0.1), '#7a5876'),
    facet([[268, 176], [286, 164], [292, 190], [274, 204], [258, 200]], '#d79b78'),
    facet([[292, 190], [274, 204], [270, 231], [296, 233], [306, 206]], '#a8727a'),
    facet([[254, 200], [274, 204], [268, 232], [246, 230]], '#c78872'),
    facet([[292, 168], [322, 164], [330, 190], [306, 206], [292, 190]], '#c08a7c'),
    facet([[322, 164], [352, 166], [350, 200], [330, 190]], '#8f6480'),
    facet([[330, 190], [350, 200], [344, 233], [310, 235], [306, 206]], '#6d4d72'),
    facet([[352, 166], [382, 160], [430, 160], [430, 210], [368, 214], [350, 200]], '#a5747f'),
    facet([[350, 200], [368, 214], [362, 233], [344, 234]], '#85597a'),
    facet([[368, 214], [398, 210], [430, 210], [430, 234], [362, 233]], '#5e4369'),
    // Grass on top, hanging over the edge.
    path(curve([[262, 184], [270, 167], [283, 156], [302, 150], [326, 149], [350, 152], [374, 146], [400, 142], [430, 139], [430, 168], [402, 164], [388, 160], [378, 170], [366, 162], [354, 174], [342, 163], [330, 172], [316, 163], [304, 175], [292, 165], [282, 177], [274, 174], [266, 190]], true, 0.16), '#3f9a68'),
    path(curve([[268, 172], [283, 157], [302, 151], [326, 150], [350, 153], [374, 147], [400, 143], [430, 140], [430, 150], [400, 152], [376, 156], [350, 161], [326, 157], [302, 159], [286, 165], [274, 176]], true, 0.16), '#8fd06a'),
  ].join('')
}

const rockInk = () =>
  line(curve([[246, 230], [246, 212], [254, 196], [264, 186], [269, 169], [282, 157], [285, 156]], false), 2.4) +
  line(curve([[325, 151], [338, 153]], false), 2) +
  line(curve([[372, 148], [386, 144], [416, 140]], false), 2.2) +
  line('M292 176l4 14-10 10M330 176l2 12 14 8M368 176l-4 12M276 208l-4 14M352 206l-4 16', 1.6, INK, 'opacity=".75"')

/** The tower is narrower at the top: left and right edge at the foot and under the lamp. */
const FOOT = { left: 285, right: 325, y: 156 }
const NECK = { left: 293, right: 317, y: 80 }

function tower() {
  const between = (a, b, t) => a + (b - a) * t
  const at = (height, side) =>
    between(between(FOOT.left, NECK.left, height), between(FOOT.right, NECK.right, height), side)
  const y = (height) => between(FOOT.y, NECK.y, height)
  /** A piece between two heights and two sides, bent like a cylinder. */
  const part = (low, high, from, to) => {
    const [middle, sag] = [(from + to) / 2, 3 * (to - from + 0.3)]
    return `M${at(low, from)} ${y(low)}Q${at(low, middle)} ${y(low) + sag} ${at(low, to)} ${y(low)}L${at(high, to)} ${y(high)}Q${at(high, middle)} ${y(high) + sag} ${at(high, from)} ${y(high)}Z`
  }
  const lightToDark = (low, high, [light, middle, dark]) =>
    path(part(low, high, 0, 1), light) + path(part(low, high, 0.45, 1), middle) + path(part(low, high, 0.74, 1), dark)
  return [
    lightToDark(0, 1, ['#fff0d6', '#e8cfca', '#a99cc9']),
    ...[[0.12, 0.32], [0.52, 0.72], [0.9, 1]].map(([low, high]) => lightToDark(low, high, ['#ff7d55', '#e2523f', '#a4335a'])),
    // Door and window
    path('M299 158v-12q0-7 6-7t6 7v13z', '#27506f') + path('M301 156v-10q0-5 4-5v15z', '#3f86a0'),
    path('M301 122v-5q0-4 4-4t4 4v5z', '#ffe680'),
    // Gallery, lamp and roof
    path(curve([[287, 82], [287, 75], [305, 72], [323, 75], [323, 82], [305, 86]], true, 0.1), '#4b3f7a') + path('M288 76q17 5 34 0l0 3q-17 5-34 0z', '#8a80bd'),
    path('M295 76V58h20v18q-10 3-20 0z', '#ffe98a') + path('M295 76V58h7v19z', '#fffbe0') + path('M309 58h6v18l-6 1z', '#ffc24a'),
    path('M290 60Q292 42 305 37Q318 42 320 60Q305 65 290 60Z', '#ff7d55') + path('M304 37Q318 42 320 60Q314 62 308 62Q311 48 304 37Z', '#b53b55') + path('M292 58Q294 46 302 40Q298 50 298 60Z', '#ffb27a'),
    circle(305, 34, 3.6, '#ffd23f'),
  ].join('')
}

const towerInk = () =>
  line(`M${FOOT.left} ${FOOT.y}L${NECK.left} 84M${NECK.right} 84L${FOOT.right} ${FOOT.y}`, 2.4) +
  line('M287 82V75Q305 81 323 75V82Q305 89 287 82Z', 2) +
  line('M295 76V58M315 76V58M301.5 77V59M309 77V59', 1.7) +
  line('M290 60Q292 42 305 37Q318 42 320 60Q305 65 290 60Z', 2.4) +
  line('M305 37V31', 2) +
  circle(305, 33, 3.6, 'none', `stroke="${INK}" stroke-width="1.7"`) +
  line('M299 158v-12q0-7 6-7t6 7v13', 1.8) +
  line('M301 122v-5q0-4 4-4t4 4v5z', 1.6)

const cottage = () =>
  [
    path('M338 153V132L372 131V152Z', '#f6dcc0') + path('M358 132L372 131V152L358 153Z', '#b99fc0'),
    path('M331 134L348 114L366 113L380 132Z', '#2f8fa3') + path('M366 113L380 132L364 133L352 114Z', '#1d5f86') + path('M331 134L348 114L353 114L340 134Z', '#6fc7c4'),
    path('M343 139h9v8h-9z', '#ffe680') + path('M361 153v-12h7v12z', '#6b3d5c') + path('M362 116v-10h7v14z', '#c9705d'),
  ].join('')

const cottageInk = () =>
  line('M338 153V134M372 133V152', 2.2) +
  line('M331 134L348 114L366 113L380 132Z', 2.4) +
  line('M343 139h9v8h-9zM347.5 139v8', 1.5) +
  line('M361 153v-12h7v12', 1.6) +
  line('M362 114v-8h7v10', 1.8)

// ───────── The boat, with a prompt on its sail ─────────

const boat = () =>
  [
    path('M52 190Q92 201 138 184Q134 200 124 208Q92 216 66 209Q56 202 52 190Z', '#c94f45') + path('M52 190Q92 201 138 184Q137 189 135 193Q92 209 56 198Z', '#ff8a5c') + path('M66 209Q92 216 124 208Q128 205 131 200Q94 212 60 203Z', '#7f2f52'),
    path('M50 187Q92 198 140 181L139 188Q92 204 53 194Z', '#ffe0a8') + path('M96 196Q120 193 140 181L139 188Q120 198 97 201Z', '#d9a58a'),
    path('M94 192V96h4.5v96z', '#8a5545'),
    path('M101 104Q133 126 136 172Q119 183 101 183Z', '#fff3d6') + path('M101 160Q121 166 136 158Q137 166 136 172Q119 183 101 183Z', '#e3c3bd') + path('M118 116Q133 134 136 172Q131 175 126 177Q130 142 118 116Z', '#e8cdc2'),
    path('M91 106Q67 140 60 181Q74 187 91 184Z', '#35b0a7') + path('M91 106Q82 119 76 133Q84 158 91 160Z', '#7fe0c4') + path('M60 181Q63 166 68 153Q78 172 91 172V184Q74 187 60 181Z', '#1b7a8c'),
    path('M98 98Q108 88 122 93Q112 97 117 104Q107 101 98 105Z', '#ffd23f'),
  ].join('')

const boatInk = () =>
  line('M50 187Q92 198 140 181Q135 200 124 208Q92 216 66 209Q55 201 50 187Z', 2.5) +
  line('M55 195Q92 206 137 190', 1.5) +
  line('M94 192V94M98.5 192V94', 1.6) +
  line('M101 104Q133 126 136 172Q119 183 101 183Z', 2.3) +
  line('M91 106Q67 140 60 181Q74 187 91 184Z', 2.3) +
  line('M98 97Q108 88 122 93Q112 97 117 104Q107 101 98 105', 1.8) +
  line('M107 138l8 8.5-8 8.5', 4.6, '#d5493f') +
  line('M118 158h10', 4.6, '#d5493f')

const moored = (body) =>
  svg(W, H, `<g transform="translate(96 199) scale(.92) translate(-95 -196)">${body}</g>`, { seed: 6 })

const shadows = () =>
  svg(
    W,
    H,
    path(curve([[236, 232], [270, 236], [330, 238], [430, 236], [430, 268], [380, 262], [330, 272], [290, 262], [256, 256]], true, 0.2), '#0d3f66', 'opacity=".7"') +
      path(curve([[44, 206], [92, 212], [140, 204], [128, 222], [92, 230], [58, 222]], true, 0.2), '#0d4f72', 'opacity=".7"'),
    { wobble: 3 },
  )

function foam() {
  const white = [[44, 206, 40, 6], [78, 211, 56, 6], [122, 204, 30, 5], [30, 213, 30, 4], [232, 229, 44, 8], [264, 234, 64, 8], [314, 236, 60, 8], [360, 235, 60, 8], [222, 238, 30, 5]]
  const teal = [[60, 220, 70], [100, 226, 40], [246, 246, 90], [330, 250, 60]]
  const body = [
    ...white.map(([x, y, w, h]) => wave(x, y, w, h, '#e9fbea', 0.95)),
    ...teal.map(([x, y, w]) => wave(x, y, w, 4, '#7fd3cd', 0.7)),
  ]
  return svg(W, H, body.join(''), { wobble: 2 })
}

export const layers = () => ({
  sky: sky(),
  waves: waves(),
  clouds: clouds(),
  hills: hills(),
  shadows: shadows(),
  land: svg(W, H, rock() + cottage() + tower(), { wobble: 2 }),
  landInk: svg(W, H, rockInk() + cottageInk() + towerInk(), { wobble: 2 }),
  boat: moored(boat()),
  boatInk: moored(boatInk()),
  foam: foam(),
})
