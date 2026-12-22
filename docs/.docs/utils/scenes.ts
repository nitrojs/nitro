const SHADE = '#10162030'

const box = (x: number, y: number, width: number, height: number, fill: string, radius = 2) =>
  `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${radius}" fill="${fill}"/>`

const dot = (x: number, y: number, radius: number, fill: string) =>
  `<circle cx="${x}" cy="${y}" r="${radius}" fill="${fill}"/>`

const unit = (x: number, y: number, width: number, height: number, fill = '#272d3a') =>
  box(x, y, width, height, fill, 3) +
  box(x, y, width, 3, '#ffffff30', 1) +
  dot(x + 11, y + height / 2, 4, '#ffffff70') +
  dot(x + width - 11, y + height / 2, 4, '#ffffff70') +
  box(x + width - 22, y, 22, height, SHADE, 3)

const rack = (x: number, y: number, width: number, height: number) =>
  box(x, y, width, height, '#1c202a', 3) +
  Array.from({ length: Math.floor((height - 8) / 14) }, (_, i) =>
    [x + 8, x + width - 8].map((hole) => dot(hole, y + 12 + i * 14, 2.6, '#07090d')).join('')
  ).join('')

const text = (
  x: number,
  y: number,
  size: number,
  content: string,
  fill = '#fff',
  anchor = 'start'
) =>
  `<text x="${x}" y="${y}" font-family="var(--font-sans)" font-weight="700" font-size="${size}" fill="${fill}" text-anchor="${anchor}" letter-spacing="-.02em">${content}</text>`

const tape = (x: number, y: number, width: number, content: string, size = 18) =>
  box(x, y, width, size * 1.8, '#ffd84d') +
  `<text x="${x + width / 2}" y="${y + size * 1.24}" text-anchor="middle" font-family="var(--font-mono)" font-weight="700" font-size="${size}" fill="#14171f">${content}</text>`

const port = (x: number, y: number, scale: number) =>
  `<g transform="translate(${x} ${y}) scale(${scale})">` +
  box(0, 0, 46, 36, '#59637a', 3) +
  box(5, 3, 8, 4, '#3ddc84', 0) +
  box(33, 3, 8, 4, '#3ddc84', 0) +
  '<path d="M6 10h34v17h-7v5H13v-5H6z" fill="#07090d"/><path d="M13 10v6M17 10v6M21 10v6M25 10v6M29 10v6M33 10v6" stroke="#e2c25a" stroke-width="2"/></g>'

const lock = (x: number, y: number, scale: number) =>
  `<g transform="translate(${x} ${y}) scale(${scale})"><path d="M10 26V16a14 14 0 0 1 28 0v10" fill="none" stroke="#d7dce6" stroke-width="7"/>` +
  box(2, 24, 44, 36, '#ffd84d', 4) +
  box(36, 24, 10, 36, SHADE, 4) +
  dot(24, 39, 5, '#14171f') +
  '<path d="M22 40h4l1 11h-6z" fill="#14171f"/></g>'

export const scenes = {
  rc: () =>
    rack(70, 60, 240, 300) +
    Array.from({ length: 16 }, (_, i) => unit(88, 72 + i * 17.4, 204, 14, '#59637a')).join('') +
    text(190, 48, 30, '69 MB', '#fff', 'middle') +
    rack(400, 296, 170, 64) +
    unit(416, 312, 138, 32, '#fff') +
    text(485, 284, 30, '4.7 MB', '#fff', 'middle'),
  beta: () =>
    rack(90, 70, 460, 270) +
    unit(112, 90, 416, 66) +
    tape(150, 107, 130, 'nitro') +
    port(400, 102, 1.15) +
    unit(112, 168, 416, 66) +
    tape(150, 185, 130, 'vite') +
    port(400, 180, 1.15) +
    unit(112, 246, 416, 66) +
    tape(150, 263, 130, 'rolldown') +
    port(400, 258, 1.15),
  access: () =>
    rack(80, 120, 480, 170) +
    unit(102, 150, 436, 110) +
    tape(140, 188, 170, 'nitro dev') +
    lock(400, 140, 1.7),
  fast: () =>
    box(90, 110, 350, 70, '#ffffff55', 3) +
    text(110, 156, 30, 'Before') +
    box(90, 204, 448, 70, '#fff', 3) +
    text(110, 250, 30, 'Now, up to 28% more', '#14171f') +
    box(516, 204, 22, 70, '#10162030', 3) +
    text(90, 84, 26, 'Requests per second'),
  builders: () =>
    [
      ['Bun', '#bd1b60'],
      ['Rspack', '#b9431b'],
      ['Rsbuild', '#5b3fb5'],
    ]
      .map(
        (c, i) =>
          box(92 + i * 160, 100, 136, 190, c[1], 6) +
          box(206 + i * 160, 100, 22, 190, '#10162030', 6) +
          box(92 + i * 160, 276, 136, 14, '#e2c25a', 1) +
          box(108 + i * 160, 130, 104, 44, '#fff') +
          text(160 + i * 160, 160, 22, c[0], '#14171f', 'middle')
      )
      .join('') + rack(60, 300, 520, 60),
  cors: () =>
    rack(80, 110, 480, 190) +
    unit(102, 130, 436, 70) +
    tape(150, 148, 190, 'public/') +
    port(420, 142, 1.2) +
    unit(102, 212, 436, 70) +
    tape(150, 230, 190, 'cors headers', 16) +
    port(420, 224, 1.2),
  security: () =>
    rack(70, 210, 500, 120) +
    unit(92, 232, 456, 76) +
    tape(230, 252, 180, '2.13.6') +
    [0, 1, 2].map((i) => lock(130 + i * 150, 80, 1.75)).join(''),
  amplify: () =>
    rack(80, 120, 480, 170) +
    unit(102, 150, 436, 110) +
    tape(140, 188, 150, 'node 22', 19) +
    tape(310, 188, 150, 'node 24', 19),
  rules: () =>
    rack(80, 70, 480, 280) +
    [0, 1, 2, 3]
      .map(
        (i) =>
          unit(102, 86 + i * 64, 436, 54, ['#272d3a', '#8f1247', '#272d3a', '#084470'][i]) +
          tape(150, 97 + i * 64, 150, ['routing', 'cache', 'tracing', 'dev'][i], 17) +
          port(440, 93 + i * 64, 1)
      )
      .join(''),
  trace: () =>
    box(70, 90, 500, 44, '#fff', 3) +
    text(88, 120, 22, 'request', '#14171f') +
    box(120, 150, 190, 44, '#ffd84d', 3) +
    text(138, 180, 22, 'middleware', '#14171f') +
    box(320, 210, 230, 44, '#bfe4fb', 3) +
    text(338, 240, 22, 'route', '#14171f') +
    box(380, 270, 140, 44, '#ff9dc4', 3) +
    text(398, 300, 22, 'fetch', '#14171f'),
} satisfies Record<string, () => string>

export type SceneName = keyof typeof scenes
