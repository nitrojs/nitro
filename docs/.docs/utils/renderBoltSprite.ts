import sprite from '../assets/bolt-sprite.png'
import { CELLS, SPRITE, START } from '../shaders/bolt.gen'
import type { BoltColors, BoltHandle } from './boltHandle'

/** Plays the pre-rendered turn on a 2D canvas, for browsers without WebGPU. */
export async function renderBoltSprite(canvas: HTMLCanvasElement, initial: BoltColors): Promise<BoltHandle> {
  const image = new Image()
  image.src = sprite
  await image.decode()

  const source = new OffscreenCanvas(image.width, image.height).getContext('2d', { willReadFrequently: true })!
  source.drawImage(image, 0, 0)
  const context = canvas.getContext('2d')!
  const frameDuration = (SPRITE.loop / SPRITE.frames) * 1000

  let colors = initial
  let frame = Math.round((START / SPRITE.loop) * SPRITE.frames)
  let request = 0
  let last = 0

  function draw() {
    const size = Math.round(canvas.clientWidth * Math.min(window.devicePixelRatio, 2))
    if (canvas.width !== size) {
      canvas.width = canvas.height = size
    }
    const { data } = source.getImageData(
      (frame % SPRITE.columns) * CELLS,
      Math.floor(frame / SPRITE.columns) * CELLS,
      CELLS,
      CELLS
    )
    const cell = size / CELLS
    context.clearRect(0, 0, size, size)
    for (let i = 0; i < CELLS * CELLS; i++) {
      const brightness = data[i * 4]! / 255
      if (brightness < 0.02) {
        continue
      }
      // Same size curve as `bolt-grid.wgsl`.
      const t = Math.min(brightness / 0.75, 1)
      const side = cell * 2 * (0.12 + 0.3 * t * t * (3 - 2 * t))
      const inset = (cell - side) / 2
      context.globalAlpha = brightness
      context.fillStyle = data[i * 4 + 1]! > 127 ? colors.accent : colors.ink
      context.fillRect((i % CELLS) * cell + inset, Math.floor(i / CELLS) * cell + inset, side, side)
    }
  }

  function tick(now: number) {
    request = requestAnimationFrame(tick)
    if (now - last < frameDuration - 4) {
      return
    }
    last = now
    frame = (frame + 1) % SPRITE.frames
    draw()
  }

  function pause() {
    cancelAnimationFrame(request)
    request = 0
  }

  draw()

  return {
    setColors(next) {
      colors = next
      draw()
    },
    play() {
      request ||= requestAnimationFrame(tick)
    },
    pause,
    dispose: pause,
  }
}
