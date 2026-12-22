import { clock, effect, frame, frameLoop, init, surface, target } from 'vgpu'
import type { BoltColors, BoltHandle } from './boltHandle'
import { CELLS, START, gridShader, sceneShader } from '../shaders/bolt.gen'

const FPS = 30
/** Half the width of the scene, as in `bolt-scene.wgsl`. */
const SCENE_EXTENT = 1.55

/** Resolves once the first frame is on the canvas. Rejects without WebGPU. */
export async function renderBolt(canvas: HTMLCanvasElement, colors: BoltColors): Promise<BoltHandle> {
  const gpu = await init()
  try {
    const screen = surface(gpu, canvas, {
      dpr: [1, 2],
      alphaMode: 'premultiplied',
      clearColor: [0, 0, 0, 0],
    })
    const cells = target(gpu, { size: [CELLS, CELLS] })
    const scene = effect(gpu, sceneShader, { set: { params: { time: START, cells: CELLS, pointer: [0, 0], hover: 0 } } })
    const grid = effect(gpu, gridShader, {
      set: { scene: cells, params: { ...toParams(colors), cells: CELLS, edge: edge() } },
    })
    await Promise.all([scene.compile(cells), grid.compile(screen)])

    // Half a device pixel, in cell units: keeps the squares crisp at any size.
    function edge() {
      return CELLS / Math.max(screen.size[0], 1) / 2
    }
    screen.onResize(() => grid.set({ params: { edge: edge() } }))

    const time = clock(gpu)
    let elapsed = START
    const pointer: [number, number] = [0, 0]
    let aim = pointer
    let hover = 0
    let hovering = false
    let loop: ReturnType<typeof frameLoop> | undefined

    frame(gpu, (f) => {
      f.pass(cells, scene)
      f.pass(screen, grid)
    })

    return {
      lost: gpu.lost,
      setColors: (next) => grid.set({ params: toParams(next) }),
      setPointer(position) {
        hovering = !!position
        if (position) {
          aim = [position[0] * SCENE_EXTENT, position[1] * SCENE_EXTENT]
        }
      },
      play() {
        loop ??= frameLoop(gpu, (f) => {
          // The clock keeps counting while paused; cap the step so it never jumps.
          const step = Math.min(time.deltaTime, 0.1)
          const ease = 1 - Math.exp(-step * 6)
          elapsed += step
          pointer[0] += (aim[0] - pointer[0]) * ease
          pointer[1] += (aim[1] - pointer[1]) * ease
          hover += ((hovering ? 1 : 0) - hover) * ease
          scene.set({ params: { time: elapsed, pointer, hover } })
          f.pass(cells, scene)
          f.pass(screen, grid)
        }, { fps: FPS })
      },
      pause() {
        loop?.stop()
        loop = undefined
      },
      dispose() {
        loop?.stop()
        gpu.dispose()
      },
    }
  } catch (error) {
    gpu.dispose()
    throw error
  }
}

function toParams({ ink, accent }: BoltColors) {
  return { ink: toRgba(ink), accent: toRgba(accent) }
}

/** Any CSS colour (the tokens are `hsl()` and `oklch()`) to sRGB floats. */
function toRgba(color: string): [number, number, number, number] {
  const context = new OffscreenCanvas(1, 1).getContext('2d')!
  context.fillStyle = color
  context.fillRect(0, 0, 1, 1)
  const [r, g, b] = context.getImageData(0, 0, 1, 1).data
  return [r! / 255, g! / 255, b! / 255, 1]
}
