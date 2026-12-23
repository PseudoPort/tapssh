// Runs in the browser. Turns flat shapes into a painting made of brush strokes,
// the same one every time for the same seed.

/** Random numbers that are the same every time. */
function seeded(seed) {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function newCanvas(w, h) {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  return canvas
}

const context = (canvas) => canvas.getContext('2d', { willReadFrequently: true })

/** Draws an SVG at `scale` times the size `w` × `h`. */
async function rasterize(code, w, h, scale) {
  const image = new Image()
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(code)
  await image.decode()
  const canvas = newCanvas(Math.round(w * scale), Math.round(h * scale))
  context(canvas).drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas
}

function blurredPixels(source, radius) {
  const canvas = newCanvas(source.width, source.height)
  const g = context(canvas)
  if (radius > 0.3) g.filter = `blur(${radius}px)`
  g.drawImage(source, 0, 0)
  return g.getImageData(0, 0, canvas.width, canvas.height).data
}

/** Which way the edges run, smoothed, on a coarse grid. */
function edgeDirections(source, cell) {
  const [W, H] = [source.width, source.height]
  const pixels = blurredPixels(source, cell * 0.5)
  const [columns, rows] = [Math.ceil(W / cell), Math.ceil(H / cell)]
  const clamp = (n, max) => Math.min(max, Math.max(0, n))
  const brightness = (x, y) => {
    const i = (clamp(y, H - 1) * W + clamp(x, W - 1)) * 4
    return pixels[i] * 0.3 + pixels[i + 1] * 0.59 + pixels[i + 2] * 0.11 + pixels[i + 3] * 0.4
  }
  const grid = () => new Float32Array(columns * rows)
  let [xx, yy, xy] = [grid(), grid(), grid()]
  const step = Math.max(1, Math.round(cell / 2))
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < columns; i++) {
      const [x, y] = [Math.round((i + 0.5) * cell), Math.round((j + 0.5) * cell)]
      const gx = brightness(x + step, y) - brightness(x - step, y)
      const gy = brightness(x, y + step) - brightness(x, y - step)
      const n = j * columns + i
      xx[n] = gx * gx
      yy[n] = gy * gy
      xy[n] = gx * gy
    }
  }
  const smooth = (values) => {
    for (let pass = 0; pass < 2; pass++) {
      const next = grid()
      for (let j = 0; j < rows; j++) {
        for (let i = 0; i < columns; i++) {
          let [sum, count] = [0, 0]
          for (let v = Math.max(0, j - 1); v <= Math.min(rows - 1, j + 1); v++) {
            for (let u = Math.max(0, i - 1); u <= Math.min(columns - 1, i + 1); u++) {
              sum += values[v * columns + u]
              count++
            }
          }
          next[j * columns + i] = sum / count
        }
      }
      values = next
    }
    return values
  }
  ;[xx, yy, xy] = [smooth(xx), smooth(yy), smooth(xy)]
  return (x, y) => {
    const n =
      clamp(Math.floor(y / cell), rows - 1) * columns + clamp(Math.floor(x / cell), columns - 1)
    const strength = Math.sqrt((xx[n] - yy[n]) ** 2 + 4 * xy[n] ** 2)
    return [0.5 * Math.atan2(2 * xy[n], xx[n] - yy[n]) + Math.PI / 2, strength]
  }
}

/**
 * Large strokes first, then smaller ones where the picture still differs.
 * `flow` gives the direction of a stroke where nothing else decides it.
 */
function paint(source, options) {
  const {
    brushes,
    seed = 1,
    flow = () => 0,
    bristle = 0.1,
    jitter = 0.05,
    warm = 5,
    scale = 1,
  } = options
  const [W, H] = [source.width, source.height]
  const random = seeded(seed)
  const out = newCanvas(W, H)
  const g = context(out)
  g.drawImage(source, 0, 0)
  g.lineCap = 'round'
  g.lineJoin = 'round'
  const direction = edgeDirections(source, Math.max(4, 5 * scale))
  const difference = (a, i, b, j) =>
    Math.abs(a[i] - b[j]) + Math.abs(a[i + 1] - b[j + 1]) + Math.abs(a[i + 2] - b[j + 2])

  brushes.forEach((brush, level) => {
    const size = brush.size * scale
    const wanted = blurredPixels(source, size * 0.3)
    const current = g.getImageData(0, 0, W, H).data
    const step = size * (brush.gap ?? 0.75)
    const starts = []
    for (let y = step / 2; y < H + step; y += step) {
      for (let x = step / 2; x < W + step; x += step) {
        starts.push([x + (random() - 0.5) * step * 1.2, y + (random() - 0.5) * step * 1.2])
      }
    }
    for (let i = starts.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1))
      ;[starts[i], starts[j]] = [starts[j], starts[i]]
    }

    for (const [startX, startY] of starts) {
      const x0 = Math.min(W - 1, Math.max(0, Math.round(startX)))
      const y0 = Math.min(H - 1, Math.max(0, Math.round(startY)))
      const from = (y0 * W + x0) * 4
      if (wanted[from + 3] < 60) continue
      const wrong = difference(wanted, from, current, from)
      if (level && wrong < (brush.when ?? 24) && random() > (brush.fill ?? 0.25)) continue
      const light = 1 + (random() - 0.5) * 2 * (brush.jitter ?? jitter)
      const warmth = (random() - 0.5) * 2 * warm
      const color = [
        wanted[from] * light + warmth,
        wanted[from + 1] * light + warmth * 0.25,
        wanted[from + 2] * light - warmth,
      ]

      // Walk along the edges, until the colour changes too much.
      const points = [[startX, startY]]
      let [x, y, last] = [startX, startY, null]
      const steps = Math.round((brush.long ?? 4) * (0.6 + random() * 0.8))
      for (let s = 0; s < steps; s++) {
        const [edge, strength] = direction(x, y)
        const flowing = flow(x / scale, y / scale, random)
        let angle = strength > 90 || (strength > 25 && random() < 0.5) ? edge : flowing
        if (last !== null) {
          if (Math.cos(angle - last) < 0) angle += Math.PI
          angle = last + Math.atan2(Math.sin(angle - last), Math.cos(angle - last)) * 0.6
        }
        x += Math.cos(angle) * size * 0.7
        y += Math.sin(angle) * size * 0.7
        last = angle
        const [xi, yi] = [Math.round(x), Math.round(y)]
        if (xi < 0 || yi < 0 || xi >= W || yi >= H) break
        const i = (yi * W + xi) * 4
        if (wanted[i + 3] < 60 || difference(wanted, i, wanted, from) > 46) break
        points.push([x, y])
      }
      if (points.length < 2) {
        const [angle] = direction(startX, startY)
        points.push([startX + Math.cos(angle) * size * 0.4, startY + Math.sin(angle) * size * 0.4])
      }

      // Each stroke is a few bristles side by side.
      const bristles = Math.max(2, Math.round(size / (2.1 * Math.sqrt(scale))))
      const width = size * (0.8 + random() * 0.4)
      for (let k = 0; k < bristles; k++) {
        const side = (k / (bristles - 1) - 0.5) * width * 0.86
        const shade = 1 + (random() - 0.5) * 2 * bristle
        const [red, green, blue] = color.map((c) => Math.max(0, Math.min(255, c * shade)) | 0)
        g.strokeStyle = `rgba(${red},${green},${blue},0.8)`
        g.lineWidth = (width / bristles) * 1.7
        g.beginPath()
        const uneven = (random() - 0.5) * size * 0.5
        points.forEach(([px, py], m) => {
          const [ax, ay] = points[Math.max(0, m - 1)]
          const [bx, by] = points[Math.min(points.length - 1, m + 1)]
          const length = Math.hypot(bx - ax, by - ay) || 1
          const [tx, ty] = [(bx - ax) / length, (by - ay) / length]
          const along = m === 0 ? -uneven : m === points.length - 1 ? uneven : 0
          g.lineTo(px - ty * side + tx * along, py + tx * side + ty * along)
        })
        g.stroke()
      }
    }
  })

  // Keep the outline of the shape crisp.
  g.globalCompositeOperation = 'destination-in'
  g.drawImage(source, 0, 0)
  return out
}

/** Cuts a tile of `size` pixels whose edges meet, by fading what is beyond it into its start. */
function seamless(source, size) {
  const extra = source.width - size
  const wrap = (from, horizontal) => {
    const [w, h] = horizontal ? [size, from.height] : [from.width, size]
    const out = newCanvas(w, h)
    context(out).drawImage(from, 0, 0)
    const fade = newCanvas(horizontal ? extra : w, horizontal ? h : extra)
    const g = context(fade)
    g.drawImage(from, horizontal ? -size : 0, horizontal ? 0 : -size)
    g.globalCompositeOperation = 'destination-in'
    const mask = g.createLinearGradient(0, 0, horizontal ? extra : 0, horizontal ? 0 : extra)
    mask.addColorStop(0, '#000')
    mask.addColorStop(1, 'transparent')
    g.fillStyle = mask
    g.fillRect(0, 0, fade.width, fade.height)
    context(out).drawImage(fade, 0, 0)
    return out
  }
  return wrap(wrap(source, true), false)
}

/** Adds light around lamps and windows, each given as x, y, radius and strength. */
function shine(g, lights, scale) {
  g.save()
  g.globalCompositeOperation = 'screen'
  for (const [x, y, radius, strength] of lights) {
    const light = g.createRadialGradient(
      x * scale,
      y * scale,
      0,
      x * scale,
      y * scale,
      radius * scale,
    )
    light.addColorStop(0, `rgba(255,226,140,${strength})`)
    light.addColorStop(1, 'rgba(255,200,110,0)')
    g.fillStyle = light
    g.fillRect((x - radius) * scale, (y - radius) * scale, 2 * radius * scale, 2 * radius * scale)
  }
  g.restore()
}

/** Shrinks to the size of the file and returns it as WebP in base64. */
function toWebp(canvas, w, h, quality) {
  let picture = canvas
  if (canvas.width !== w) {
    picture = newCanvas(w, h)
    const g = context(picture)
    g.imageSmoothingQuality = 'high'
    g.drawImage(canvas, 0, 0, w, h)
  }
  return picture.toDataURL('image/webp', quality).split(',')[1]
}

window.painter = { rasterize, paint, seamless, shine, toWebp, newCanvas, context }
