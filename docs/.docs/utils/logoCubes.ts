import miniLogo from '../assets/logo-mini.svg?raw'
import { LOGO_ROWS, LOGO_SIZE } from './logoCells'

/**
 * Edge length of a cube relative to its grid cell; the rest is the gap. Cubes of
 * the mini logo are a pixel wide, so a gap would only dim them.
 */
const FILL = 0.86
const MINI_FILL = 1

export interface LogoCube {
  /** Centre relative to the logo, whose own centre is `0,0` and whose width is `1`. */
  x: number
  y: number
  color: string
  /** Darker shades for the walls that show when the logo is tilted. */
  sideColor: string
  edgeColor: string
  /** Share of every force the cube gives in to: `1` at the rim, near `0` next to the bolt. */
  looseness: number
}

export interface CubeLogo {
  cubes: LogoCube[]
  /** Edge length of a cube, in logo widths. */
  cubeSize: number
}

const EMPTY = '...'

/** How far from the bolt cubes are still held firm, and how much the closest ones give. */
const ANCHOR_REACH = 0.16
const ANCHOR_GIVE = 0.1

export const LOGO: CubeLogo = buildLogo(LOGO_SIZE, FILL, (x, y) =>
  LOGO_ROWS[y]!.slice(x * 3, x * 3 + 3)
)

/** The header logo, read from the very file that is shown once it is assembled. */
export const MINI_LOGO: CubeLogo = parseLogo(miniLogo)

function parseLogo(svg: string): CubeLogo {
  const size = Number(svg.match(/viewBox="0 0 (\d+)/)![1])
  const colors = new Map(
    Array.from(svg.matchAll(/fill="#(\w{3})" d="([^"]+)/g)).flatMap(([, hex, path]) =>
      Array.from(path!.matchAll(/M(\d+) (\d+)/g), ([, x, y]) => [`${x},${y}`, hex!] as const)
    )
  )
  return buildLogo(size, MINI_FILL, (x, y) => colors.get(`${x},${y}`) ?? EMPTY)
}

function buildLogo(
  size: number,
  fill: number,
  colorAt: (x: number, y: number) => string
): CubeLogo {
  const grid = Array.from({ length: size * size }, (_, i) => {
    const x = i % size
    const y = Math.floor(i / size)
    return { x: (x + 0.5) / size - 0.5, y: (y + 0.5) / size - 0.5, hex: colorAt(x, y) }
  })
  // The bolt is the hole in the disc: empty cells well inside its rim.
  const bolt = grid.filter((cell) => cell.hex === EMPTY && Math.hypot(cell.x, cell.y) < 0.42)

  const cubes = grid
    .filter((cell) => cell.hex !== EMPTY)
    .map(({ x, y, hex }) => {
      const distance = Math.min(...bolt.map((cell) => Math.hypot(cell.x - x, cell.y - y)))
      const hold = Math.exp(-((distance / ANCHOR_REACH) ** 2))
      return {
        x,
        y,
        color: `#${hex}`,
        sideColor: shade(hex, 0.5),
        edgeColor: shade(hex, 0.34),
        looseness: 1 - (1 - ANCHOR_GIVE) * hold,
      }
    })
  return { cubes, cubeSize: fill / size }
}

function shade(hex: string, light: number): string {
  return `rgb(${[...hex].map((c) => Math.round(Number.parseInt(c, 16) * 17 * light)).join(' ')})`
}
