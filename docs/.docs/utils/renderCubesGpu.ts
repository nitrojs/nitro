import { draw, frame, geometry, init, surface } from 'vgpu'
import { cubesShader } from '../shaders/cubes.gen'
import type { CubeRenderer, CubeScene } from './cubeScene'
import { CAMERA } from './tilt'

const THICKNESS = 0.13

const VERTICES = 36

/** Draws the logo as lit 3D cubes. Rejects without WebGPU. */
export async function renderCubesGpu(
  canvas: HTMLCanvasElement,
  scene: CubeScene
): Promise<CubeRenderer> {
  const { logo, cubes, tilt, light, bleed } = scene
  const gpu = await init()
  try {
    const screen = surface(gpu, canvas, {
      dpr: [1, 2],
      alphaMode: 'premultiplied',
      clearColor: [0, 0, 0, 0],
      depth: true,
      msaa: true,
    })
    const offsets = new Float32Array(cubes.count * 4)
    const shape = geometry(gpu, {
      vertexCount: VERTICES,
      instanceCount: cubes.count,
      buffers: [
        {
          stepMode: 'instance',
          attributes: { home: 'float32x2', color: 'float32x3', axis: 'float32x3' },
          data: new Float32Array(
            logo.cubes.flatMap((cube, i) => [cube.x, cube.y, ...toLinear(cube.color), ...axis(i)])
          ),
        },
        { stepMode: 'instance', attributes: { offset: 'float32x4' }, data: offsets },
      ],
    })
    const plate = draw(gpu, {
      shader: cubesShader,
      geometry: shape,
      set: {
        params: {
          turn: tilt.turn,
          light: [0, 0, 0],
          bleed,
          cube_size: logo.cubeSize,
          thickness: THICKNESS,
          camera: CAMERA,
        },
      },
    })
    await plate.compile(screen)

    return {
      lost: gpu.lost,
      draw() {
        for (let i = 0; i < cubes.count; i++) {
          const placed = cubes.assembly(i)
          const [x, y] = placed < 1 ? cubes.scatter(i) : [0, 0]
          offsets[i * 4] = cubes.dx[i]! + x * (1 - placed)
          offsets[i * 4 + 1] = cubes.dy[i]! + y * (1 - placed)
          offsets[i * 4 + 2] = cubes.dz[i]!
          offsets[i * 4 + 3] = placed
        }
        shape.buffers[1]!.write(offsets)
        plate.set({ params: { turn: tilt.turn, light: [light.x, light.y, light.strength] } })
        frame(gpu, (f) => f.pass(screen, plate))
      },
      dispose: () => gpu.dispose(),
    }
  } catch (error) {
    gpu.dispose()
    throw error
  }
}

/** `#rgb` to linear light, which is what the shader adds up. */
function toLinear(hex: string): number[] {
  return [...hex.slice(1)].map((c) => (Number.parseInt(c, 16) / 15) ** 2.2)
}

/** The axis cube `i` tumbles around: evenly spread, the same on every visit. */
function axis(i: number): [x: number, y: number, z: number] {
  const z = 1 - 2 * ((i * 0.618_034) % 1)
  const radius = Math.sqrt(1 - z * z)
  const angle = i * 2.399_963
  return [Math.cos(angle) * radius, Math.sin(angle) * radius, z]
}
