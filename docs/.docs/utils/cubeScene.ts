import type { CubeSimulation } from './cubes'
import type { CubeLogo } from './logoCubes'
import type { PointerLight } from './pointerLight'
import type { Tilt } from './tilt'

/** Everything a renderer needs to draw one frame of the logo. */
export interface CubeScene {
  logo: CubeLogo
  cubes: CubeSimulation
  tilt: Tilt
  light: PointerLight
  /** Width of the canvas, in logo widths. */
  bleed: number
  mini: boolean
}

export interface CubeRenderer {
  draw: () => void
  /** Called when the canvas changes size, before the next `draw`. */
  resize?: () => void
  /** Resolves if the renderer dies; its canvas is unusable from then on. */
  lost?: Promise<unknown>
  dispose?: () => void
}
