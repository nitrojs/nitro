import { effect, frame, init, surface, target } from 'vgpu'
import { restPose, type BoltPose, type BoltRenderer } from './boltMotion'
import { CELLS, gridShader, sceneShader } from '../shaders/bolt.gen'

/** Resolves once the first frame is on the canvas. Rejects without WebGPU. */
export async function renderBolt(canvas: HTMLCanvasElement, ink: string): Promise<BoltRenderer> {
  const gpu = await init()
  try {
    const screen = surface(gpu, canvas, {
      dpr: [1, 2],
      alphaMode: 'premultiplied',
      clearColor: [0, 0, 0, 0],
    })
    const cells = target(gpu, { size: [CELLS, CELLS] })
    const scene = effect(gpu, sceneShader, { set: { params: { ...restPose(), cells: CELLS } } })
    const grid = effect(gpu, gridShader, {
      set: { scene: cells, params: { ink: toRgba(ink), cells: CELLS, edge: edge() } },
    })
    await Promise.all([scene.compile(cells), grid.compile(screen)])

    // Half a device pixel, in cell units: keeps the squares crisp at any size.
    function edge() {
      return CELLS / Math.max(screen.size[0], 1) / 2
    }
    screen.onResize(() => grid.set({ params: { edge: edge() } }))

    let pose = restPose()
    function render(next: BoltPose) {
      pose = next
      scene.set({ params: { angle: pose.angle, pointer: pose.pointer, hover: pose.hover } })
      frame(gpu, (f) => {
        f.pass(cells, scene)
        f.pass(screen, grid)
      })
    }
    render(pose)

    return {
      lost: gpu.lost,
      render,
      setInk(next) {
        grid.set({ params: { ink: toRgba(next) } })
        render(pose)
      },
      dispose: () => gpu.dispose(),
    }
  } catch (error) {
    gpu.dispose()
    throw error
  }
}

/** Any CSS colour (the tokens are `hsl()` and `oklch()`) to sRGB floats. */
function toRgba(color: string): [number, number, number, number] {
  const context = new OffscreenCanvas(1, 1).getContext('2d')!
  context.fillStyle = color
  context.fillRect(0, 0, 1, 1)
  const [r, g, b] = context.getImageData(0, 0, 1, 1).data
  return [r! / 255, g! / 255, b! / 255, 1]
}
