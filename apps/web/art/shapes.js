// Helpers to draw organic toon shapes as SVG.

export const INK = '#2c1f47'
/** Paint goes on outside of the picture, so that no stroke turns at its edge. */
export const PAD = 24

export const f1 = (n) => Math.round(n * 10) / 10

/** A smooth curve through points. */
export function curve(points, close = true, tension = 0.18) {
  const n = points.length
  const at = (i) => (close ? points[(i + n) % n] : points[Math.max(0, Math.min(n - 1, i))])
  let d = `M${f1(points[0][0])} ${f1(points[0][1])}`
  for (let i = 0; i < (close ? n : n - 1); i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)]
    const c1 = [p1[0] + (p2[0] - p0[0]) * tension, p1[1] + (p2[1] - p0[1]) * tension]
    const c2 = [p2[0] - (p3[0] - p1[0]) * tension, p2[1] - (p3[1] - p1[1]) * tension]
    d += `C${[...c1, ...c2, ...p2].map(f1).join(' ')}`
  }
  return d + (close ? 'Z' : '')
}

export const poly = (points) => 'M' + points.map((p) => p.map(f1).join(' ')).join('L') + 'Z'

export const path = (d, fill, more = '') => `<path d="${d}" fill="${fill}" ${more}/>`

export const line = (d, width = 2.4, color = INK, more = '') =>
  `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" ${more}/>`

export const circle = (x, y, r, fill, more = '') =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" ${more}/>`

export const ring = (x, y, r, width = 1.7) =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="none" stroke="${INK}" stroke-width="${width}"/>`

export const gradient = (id, stops) =>
  `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">${stops
    .map(([offset, color]) => `<stop offset="${offset}" stop-color="${color}"/>`)
    .join('')}</linearGradient>`

/** The same `seed` bends the colours and the ink of a drawing alike, so that they stay together. */
export function svg(w, h, body, { wobble = 1.6, freq = 0.045, seed = 4, defs = '' } = {}) {
  const box = `x="${-PAD}" y="${-PAD}" width="${w + 2 * PAD}" height="${h + 2 * PAD}"`
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w + 2 * PAD}" height="${h + 2 * PAD}" viewBox="${-PAD} ${-PAD} ${w + 2 * PAD} ${h + 2 * PAD}"><defs>${defs}<filter id="wobble" filterUnits="userSpaceOnUse" ${box}><feTurbulence type="fractalNoise" baseFrequency="${freq}" numOctaves="2" seed="${seed}"/><feDisplacementMap in="SourceGraphic" scale="${wobble}" xChannelSelector="R" yChannelSelector="G"/></filter></defs><g ${wobble ? 'filter="url(#wobble)"' : ''}>${body}</g></svg>`
}

/** A soft wave: a thin lens with a light crest. */
export const wave = (x, y, w, h, fill, opacity = 1) =>
  `<path d="M${f1(x)} ${f1(y)}q${f1(w * 0.25)} ${f1(-h)} ${f1(w * 0.5)} ${f1(-h * 0.2)}t${f1(w * 0.5)} 0q${f1(-w * 0.25)} ${f1(h * 0.9)} ${f1(-w * 0.5)} ${f1(h * 0.55)}t${f1(-w * 0.5)} ${f1(-h * 0.35)}Z" fill="${fill}" opacity="${opacity}"/>`
