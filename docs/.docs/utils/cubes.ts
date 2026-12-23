import type { LogoCube } from './logoCubes'

const ASSEMBLE_SECONDS = 1.7

/** Fixed simulation step, so the motion is the same on 60 Hz and 144 Hz screens. */
const STEP = 1 / 120

/** Heavy: cubes give way, then settle with barely any overshoot. */
const SPRING = 110
const DAMPING = 13

const REACH = 0.24
const PUSH = 16
const DRAG = 8
const MAX_POINTER_SPEED = 5

/** Air drag while blown apart, and how long until cubes start and finish heading home. */
const FLIGHT_DRAG = 3.2
const FLIGHT_SECONDS = 0.3
const RETURN_SECONDS = 0.7

/**
 * The logo as loose cubes. Each one is tied to its place by a spring; the
 * pointer pushes cubes away, drags them along with its own speed, and a
 * press blows the whole logo apart before it reassembles. Under the pointer, cubes
 * around the bolt hardly give, so it stays readable.
 */
export class CubeSimulation {
  readonly count: number

  /** Offset of every cube from its place in the logo. */
  readonly dx: Float32Array
  readonly dy: Float32Array
  /** Towards the viewer when negative; only an explosion moves cubes this way. */
  readonly dz: Float32Array

  private readonly vx: Float32Array
  private readonly vy: Float32Array
  private readonly vz: Float32Array

  private readonly pointer = { active: false, x: 0, y: 0, vx: 0, vy: 0 }
  private time = 0
  private sinceExplosion = Number.POSITIVE_INFINITY
  private pending = 0
  private moving = true

  constructor(
    private readonly cubes: LogoCube[],
    assembled: boolean
  ) {
    this.count = cubes.length
    this.dx = new Float32Array(this.count)
    this.dy = new Float32Array(this.count)
    this.dz = new Float32Array(this.count)
    this.vx = new Float32Array(this.count)
    this.vy = new Float32Array(this.count)
    this.vz = new Float32Array(this.count)
    if (assembled) {
      this.time = ASSEMBLE_SECONDS
    }
  }

  get resting(): boolean {
    return this.time >= ASSEMBLE_SECONDS && !this.moving
  }

  movePointer(x: number, y: number, seconds: number) {
    const { pointer } = this
    if (pointer.active && seconds > 0) {
      const vx = (x - pointer.x) / seconds
      const vy = (y - pointer.y) / seconds
      const limit = Math.min(1, MAX_POINTER_SPEED / (Math.hypot(vx, vy) || 1))
      pointer.vx = vx * limit
      pointer.vy = vy * limit
    }
    pointer.x = x
    pointer.y = y
    pointer.active = true
    this.moving = true
  }

  releasePointer() {
    this.pointer.active = false
    this.moving = true
  }

  /** Cubes are off the logo plane, so they have to be painted back to front. */
  get exploded(): boolean {
    return this.sinceExplosion < Number.POSITIVE_INFINITY
  }

  explode(x: number, y: number) {
    for (let i = 0; i < this.count; i++) {
      const cube = this.cubes[i]!
      const ox = cube.x + this.dx[i]! - x
      const oy = cube.y + this.dy[i]! - y
      const distance = Math.hypot(ox, oy) || 1e-3
      const speed = (0.3 + 1.9 * random(i, 6)) * (0.5 + Math.exp(-distance * 2.5))
      const spin = (random(i, 8) - 0.5) * 0.9
      this.vx[i]! += (ox / distance - (oy / distance) * spin) * speed
      this.vy[i]! += (oy / distance + (ox / distance) * spin) * speed
      this.vz[i]! += (0.4 - random(i, 11) * 1.4) * 2
    }
    this.sinceExplosion = 0
    this.moving = true
  }

  advance(seconds: number) {
    this.time += seconds
    this.pending += seconds
    while (this.pending >= STEP) {
      this.pending -= STEP
      this.step()
    }
  }

  /** Flight from the scattered start, `0` (far out, invisible) to `1` (in place). */
  assembly(i: number): number {
    return ease(this.progress(i))
  }

  /** Share of its flight time cube `i` has spent. */
  progress(i: number): number {
    const progress = this.time / ASSEMBLE_SECONDS
    return Math.min(1, Math.max(0, (progress - random(i, 9) * 0.35) / 0.65))
  }

  /** Where cube `i` starts from, relative to its place. */
  scatter(i: number): [x: number, y: number] {
    const angle = random(i, 3) * Math.PI * 2
    const radius = 0.3 + random(i, 4) * 0.9
    return [Math.cos(angle) * radius, Math.sin(angle) * radius]
  }

  /** How firmly cube `i` is tied to its place: `0` in free flight, `1` normally. */
  private grip(i: number): number {
    const t = (this.sinceExplosion - FLIGHT_SECONDS * (1 + random(i, 12))) / RETURN_SECONDS
    return t >= 1 ? 1 : Math.max(0, t) ** 2
  }

  private step() {
    const { pointer, dx, dy, dz, vx, vy, vz } = this
    this.sinceExplosion += STEP
    let energy = 0

    for (let i = 0; i < this.count; i++) {
      const grip = this.grip(i)
      const spring = SPRING * grip
      const damping = FLIGHT_DRAG + (DAMPING - FLIGHT_DRAG) * grip
      let ax = -spring * dx[i]! - damping * vx[i]!
      let ay = -spring * dy[i]! - damping * vy[i]!
      const az = -spring * dz[i]! - damping * vz[i]!

      if (pointer.active) {
        const cube = this.cubes[i]!
        const ox = cube.x + dx[i]! - pointer.x
        const oy = cube.y + dy[i]! - pointer.y
        const distance = Math.hypot(ox, oy) || 1e-3
        if (distance < REACH) {
          const near = (1 - distance / REACH) ** 2
          const weight = (0.7 + random(i, 7) * 0.6) * cube.looseness * grip
          ax += ((ox / distance) * PUSH + pointer.vx * DRAG) * near * weight
          ay += ((oy / distance) * PUSH + pointer.vy * DRAG) * near * weight
        }
      }

      vx[i]! += ax * STEP
      vy[i]! += ay * STEP
      vz[i]! += az * STEP
      dx[i]! += vx[i]! * STEP
      dy[i]! += vy[i]! * STEP
      dz[i]! += vz[i]! * STEP
      energy = Math.max(
        energy,
        Math.abs(vx[i]!),
        Math.abs(vy[i]!),
        Math.abs(vz[i]!),
        Math.abs(ax) * STEP
      )
    }

    pointer.vx *= 0.94
    pointer.vy *= 0.94

    this.moving = energy > 0.002 || this.sinceExplosion < FLIGHT_SECONDS * 2 + RETURN_SECONDS
    if (!this.moving) {
      this.sinceExplosion = Number.POSITIVE_INFINITY
      dz.fill(0)
      if (!pointer.active) {
        dx.fill(0)
        dy.fill(0)
        vx.fill(0)
        vy.fill(0)
      }
    }
  }
}

function ease(x: number): number {
  return x < 0.5 ? 8 * x ** 4 : 1 - (-2 * x + 2) ** 4 / 2
}

/** Stable per-cube noise: the same cube always behaves the same way. */
function random(i: number, seed: number): number {
  const v = Math.sin(i * 127.1 + seed * 311.7 + 1.3) * 43_758.5453
  return v - Math.floor(v)
}
