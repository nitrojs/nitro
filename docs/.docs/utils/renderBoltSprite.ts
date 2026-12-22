import sprite from '../assets/bolt-sprite.png'
import { CELLS, SPRITE } from '../shaders/bolt.gen'
import { restPose, SCENE_EXTENT, type BoltPose, type BoltRenderer } from './boltMotion'

const TURN = Math.PI * 2

/**
 * Draws the bolt from a pre-rendered turn on a 2D canvas, for browsers without
 * WebGPU. The sprite only covers yaw, so pitch is ignored.
 */
export async function renderBoltSprite(canvas: HTMLCanvasElement, initialInk: string): Promise<BoltRenderer> {
  const image = new Image()
  image.src = sprite
  await image.decode()

  const source = new OffscreenCanvas(image.width, image.height).getContext('2d', { willReadFrequently: true })!
  source.drawImage(image, 0, 0)
  const context = canvas.getContext('2d')!

  let ink = initialInk
  let pose = restPose()

  function render(next: BoltPose) {
    pose = next
    const size = Math.round(canvas.clientWidth * Math.min(window.devicePixelRatio, 2))
    if (canvas.width !== size) {
      canvas.width = canvas.height = size
    }
    const turn = Math.round((pose.angle[0] / TURN) * SPRITE.frames) % SPRITE.frames
    const frame = (turn + SPRITE.frames) % SPRITE.frames
    const { data } = source.getImageData(
      (frame % SPRITE.columns) * CELLS,
      Math.floor(frame / SPRITE.columns) * CELLS,
      CELLS,
      CELLS
    )
    const cell = size / CELLS
    context.clearRect(0, 0, size, size)
    context.fillStyle = ink
    for (let row = 0; row < CELLS; row++) {
      for (let column = 0; column < CELLS; column++) {
        const i = (row * CELLS + column) * 4
        const x = (((column + 0.5) / CELLS) * 2 - 1) * SCENE_EXTENT
        const y = (1 - ((row + 0.5) / CELLS) * 2) * SCENE_EXTENT
        // The light and the square size follow the two `.wgsl` files.
        const distance = Math.hypot(x - pose.pointer[0], y - pose.pointer[1]) * 3
        const glow = pose.hover * Math.exp(-distance * distance)
        const onBolt = data[i + 1]! > 127
        const light = onBolt ? 0.35 * glow : 0.45 * glow * smoothstep(1.55, 0.9, Math.hypot(x, y))
        const brightness = Math.min(data[i]! / 255 + light, 1)
        if (brightness < 0.01) {
          continue
        }
        const side = cell * 2 * (0.12 + 0.3 * smoothstep(0, 0.75, brightness))
        const inset = (cell - side) / 2
        context.globalAlpha = brightness
        context.fillRect(column * cell + inset, row * cell + inset, side, side)
      }
    }
  }
  render(pose)

  return {
    render,
    setInk(next) {
      ink = next
      render(pose)
    },
    dispose() {},
  }
}

function smoothstep(from: number, to: number, value: number) {
  const t = Math.min(Math.max((value - from) / (to - from), 0), 1)
  return t * t * (3 - 2 * t)
}
