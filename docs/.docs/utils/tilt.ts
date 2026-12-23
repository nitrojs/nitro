const MAX_ANGLE = (26 * Math.PI) / 180

/** Distance of the camera, in logo widths. Smaller means stronger perspective. */
export const CAMERA = 2.4

const STEP = 1 / 120
const SPRING = 60
/** Close to critical, so the plate feels heavy and does not wobble. */
const DAMPING = 13

/** Leans the plane of the logo towards the pointer and projects it to the screen. */
export class Tilt {
  private yaw: number
  private pitch: number
  private yawSpeed = 0
  private pitchSpeed = 0
  private targetYaw: number
  private targetPitch: number
  private pending = 0

  private sinYaw = 0
  private cosYaw = 1
  private sinPitch = 0
  private cosPitch = 1

  /** `restYaw` and `restPitch`, in radians, are how it leans without a pointer. */
  constructor(
    private readonly restYaw = 0,
    private readonly restPitch = 0
  ) {
    this.yaw = this.targetYaw = restYaw
    this.pitch = this.targetPitch = restPitch
    this.turnTo()
  }

  get resting(): boolean {
    return this.yaw === this.targetYaw && this.pitch === this.targetPitch
  }

  /** Both from `-1` to `1`: how far right and down the pointer is. */
  aim(x: number, y: number) {
    this.targetYaw = lean(this.restYaw, x)
    this.targetPitch = lean(this.restPitch, y)
  }

  advance(seconds: number) {
    if (this.resting) {
      return
    }
    this.pending += seconds
    while (this.pending >= STEP) {
      this.pending -= STEP
      this.yawSpeed += (SPRING * (this.targetYaw - this.yaw) - DAMPING * this.yawSpeed) * STEP
      this.pitchSpeed +=
        (SPRING * (this.targetPitch - this.pitch) - DAMPING * this.pitchSpeed) * STEP
      this.yaw += this.yawSpeed * STEP
      this.pitch += this.pitchSpeed * STEP
    }
    const away = Math.abs(this.targetYaw - this.yaw) + Math.abs(this.targetPitch - this.pitch)
    if (away + Math.abs(this.yawSpeed) + Math.abs(this.pitchSpeed) < 0.001) {
      this.yaw = this.targetYaw
      this.pitch = this.targetPitch
      this.yawSpeed = 0
      this.pitchSpeed = 0
    }
    this.turnTo()
  }

  /** Sine and cosine of the yaw, then of the pitch. */
  get turn(): [number, number, number, number] {
    return [this.sinYaw, this.cosYaw, this.sinPitch, this.cosPitch]
  }

  private turnTo() {
    this.sinYaw = Math.sin(this.yaw)
    this.cosYaw = Math.cos(this.yaw)
    this.sinPitch = Math.sin(this.pitch)
    this.cosPitch = Math.cos(this.pitch)
  }

  /** Where a point lands on screen; `z` is its distance behind the logo plane. */
  project(x: number, y: number, z = 0): [x: number, y: number] {
    const depth = x * this.sinYaw + z * this.cosYaw
    const scale = CAMERA / (CAMERA + y * this.sinPitch + depth * this.cosPitch)
    return [
      (x * this.cosYaw - z * this.sinYaw) * scale,
      (y * this.cosPitch - depth * this.sinPitch) * scale,
    ]
  }

  /** The inverse of `project`: the point of the logo plane under a screen position. */
  unproject(x: number, y: number): [x: number, y: number] {
    const zx = this.sinYaw * this.cosPitch
    const zy = this.sinPitch
    const a = CAMERA * this.cosYaw - x * zx
    const b = -x * zy
    const c = -CAMERA * this.sinYaw * this.sinPitch - y * zx
    const d = CAMERA * this.cosPitch - y * zy
    const determinant = a * d - b * c
    return [(CAMERA * (x * d - y * b)) / determinant, (CAMERA * (y * a - x * c)) / determinant]
  }

  /** Screen direction from the front of the plate to its back, per unit of thickness. */
  get back(): [x: number, y: number] {
    return [-this.sinYaw, -this.cosYaw * this.sinPitch]
  }
}

/** From `rest` towards `MAX_ANGLE` on either side, so a tilted rest never adds to it. */
function lean(rest: number, towards: number): number {
  const share = Math.max(-1, Math.min(1, towards))
  return rest + share * (MAX_ANGLE - Math.sign(share) * rest)
}
