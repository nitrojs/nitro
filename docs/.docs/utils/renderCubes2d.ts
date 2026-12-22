import type { CubeRenderer, CubeScene } from './cubeScene'

/**
 * Cubes of the mini logo are a pixel wide: too small to be seen flying in. Until
 * they land they are this many times larger. They also start closer to their
 * place, to stay clear of the site name.
 */
const MINI_LOOSE_SIZE = 2
const MINI_SPREAD = 0.35

/** Thickness of the logo, visible once it is tilted. */
const THICKNESS = 0.09

/** Draws the logo with Canvas 2D: flat colours, and walls behind each cube when tilted. */
export function renderCubes2d(el: HTMLCanvasElement, scene: CubeScene): CubeRenderer {
  const { logo, cubes, tilt, bleed, mini } = scene
  const ctx = el.getContext('2d')!

  // Corners of every visible cube's front face, from the top left, clockwise.
  const corners = new Float32Array(cubes.count * 8)

  /** From `0`, at its scattered start, to `1`, in place. */
  function placement(i: number) {
    if (!mini) {
      return cubes.assembly(i)
    }
    const t = cubes.progress(i)
    return t * t * (3 - 2 * t)
  }

  function opacity(i: number) {
    return mini ? Math.min(1, cubes.progress(i) * 8) : cubes.assembly(i)
  }

  function layout() {
    const scale = el.width / bleed
    const center = el.width / 2
    for (const [i, cube] of logo.cubes.entries()) {
      const placed = placement(i)
      const size = mini ? placed + MINI_LOOSE_SIZE * (1 - placed) : placed
      let dx = cubes.dx[i]!
      let dy = cubes.dy[i]!
      // Displaced cubes swell a little, as if lifted off the page.
      const half = (logo.cubeSize / 2) * size * (1 + Math.min(Math.hypot(dx, dy) * 3, 0.3))
      if (placed < 1) {
        const [sx, sy] = cubes.scatter(i)
        const away = (1 - placed) * (mini ? MINI_SPREAD : 1)
        dx += sx * away
        dy += sy * away
      }
      for (let corner = 0; corner < 4; corner++) {
        const right = corner === 1 || corner === 2 ? half : -half
        const down = corner > 1 ? half : -half
        const [x, y] = tilt.project(cube.x + dx + right, cube.y + dy + down, cubes.dz[i]!)
        corners[i * 8 + corner * 2] = center + x * scale
        corners[i * 8 + corner * 2 + 1] = center + y * scale
      }
    }
  }

  /** The wall behind the front edge from corner `a` to corner `b` of cube `i`. */
  function drawWall(i: number, a: number, b: number, backX: number, backY: number) {
    const ax = corners[i * 8 + a * 2]!
    const ay = corners[i * 8 + a * 2 + 1]!
    const bx = corners[i * 8 + b * 2]!
    const by = corners[i * 8 + b * 2 + 1]!
    ctx.beginPath()
    ctx.moveTo(ax, ay)
    ctx.lineTo(bx, by)
    ctx.lineTo(bx + backX, by + backY)
    ctx.lineTo(ax + backX, ay + backY)
    ctx.fill()
  }

  function drawWalls(i: number, backX: number, backY: number) {
    const cube = logo.cubes[i]!
    ctx.globalAlpha = opacity(i)
    ctx.fillStyle = cube.edgeColor
    drawWall(i, backY < 0 ? 0 : 3, backY < 0 ? 1 : 2, backX, backY)
    ctx.fillStyle = cube.sideColor
    drawWall(i, backX < 0 ? 0 : 1, backX < 0 ? 3 : 2, backX, backY)
  }

  function drawFront(i: number) {
    ctx.globalAlpha = opacity(i)
    ctx.fillStyle = logo.cubes[i]!.color
    ctx.beginPath()
    ctx.moveTo(corners[i * 8]!, corners[i * 8 + 1]!)
    for (let corner = 1; corner < 4; corner++) {
      ctx.lineTo(corners[i * 8 + corner * 2]!, corners[i * 8 + corner * 2 + 1]!)
    }
    ctx.fill()
  }

  const inPlace = logo.cubes.map((_, i) => i)
  const order = [...inPlace]

  function draw() {
    ctx.clearRect(0, 0, el.width, el.height)
    layout()

    const scale = el.width / bleed
    const [backX, backY] = tilt.back.map((v) => v * scale) as [number, number]

    if (cubes.exploded) {
      order.sort((a, b) => cubes.dz[b]! - cubes.dz[a]!)
      for (const i of order) {
        // A cube torn off the plate is only as thick as it is wide.
        const torn = Math.min(1, Math.hypot(cubes.dx[i]!, cubes.dy[i]!, cubes.dz[i]!) * 4)
        const depth = THICKNESS + (logo.cubeSize - THICKNESS) * torn
        drawWalls(i, backX * depth, backY * depth)
        drawFront(i)
      }
      return
    }

    // In place, all walls lie behind the plane every front face is in.
    if (Math.abs(backX) + Math.abs(backY) > 1) {
      for (const i of inPlace) {
        drawWalls(i, backX * THICKNESS, backY * THICKNESS)
      }
    }
    for (const i of inPlace) {
      drawFront(i)
    }
  }

  return {
    draw,
    resize() {
      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      el.width = Math.round(el.clientWidth * ratio)
      el.height = Math.round(el.clientHeight * ratio)
    },
  }
}
