<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import type { CubeRenderer, CubeScene } from '../utils/cubeScene'
import { CubeSimulation } from '../utils/cubes'
import { LOGO, MINI_LOGO } from '../utils/logoCubes'
import { PointerLight } from '../utils/pointerLight'
import { renderCubes2d } from '../utils/renderCubes2d'
import { Tilt } from '../utils/tilt'

const props = defineProps<{
  /** The coarse header logo, which assembles but does not react to the pointer. */
  mini?: boolean
  /** Lit 3D cubes, drawn with WebGPU. Canvas 2D takes over where that is missing. */
  gpu?: boolean
}>()
const emit = defineEmits<{ rest: [] }>()

/**
 * The canvas is this many times larger than the logo, giving cubes room to fly.
 * Whole for the mini logo, so its cubes land on whole pixels like those of the SVG.
 */
const BLEED = props.mini ? 3 : props.gpu ? 2.5 : 2.8

/** How far from the centre the pointer still reaches cubes, and where a press counts. */
const HOVER_RADIUS = 0.9
const PRESS_RADIUS = 0.6

const REPOSITORY = 'https://github.com/nitrojs/nitro'

/** Yaw and pitch of the lit logo at rest, turned enough to show how thick it is. */
const REST = [-0.28, 0.16] as const

const canvas = ref<HTMLCanvasElement>()
/** A canvas can never switch to another context type, so a fallback needs a new one. */
const canvasKey = ref(0)

let dispose: (() => void) | undefined
let unmounted = false

onMounted(start)
onBeforeUnmount(() => {
  unmounted = true
  dispose?.()
})

async function start() {
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const mini = !!props.mini
  const logo = mini ? MINI_LOGO : LOGO
  const scene: CubeScene = {
    logo,
    cubes: new CubeSimulation(logo.cubes, still),
    tilt: props.gpu ? new Tilt(...REST) : new Tilt(),
    light: new PointerLight(),
    bleed: BLEED,
    mini,
  }

  if (props.gpu && navigator.gpu) {
    const renderer = await import('../utils/renderCubesGpu')
      .then(({ renderCubesGpu }) => renderCubesGpu(canvas.value!, scene))
      .catch(() => undefined)
    if (unmounted) {
      renderer?.dispose?.()
      return
    }
    if (renderer) {
      dispose = run(canvas.value!, scene, renderer, still)
      renderer.lost?.then(async () => {
        if (!unmounted) {
          dispose?.()
          await startFallback(scene, still)
        }
      })
      return
    }
    await startFallback(scene, still)
    return
  }
  dispose = run(canvas.value!, scene, renderCubes2d(canvas.value!, scene), still)
}

async function startFallback(scene: CubeScene, still: boolean) {
  dispose = undefined
  canvasKey.value++
  await nextTick()
  if (!unmounted) {
    dispose = run(canvas.value!, scene, renderCubes2d(canvas.value!, scene), still)
  }
}

/** Runs the simulation while the logo is in view, and lets the pointer play with it. */
function run(
  el: HTMLCanvasElement,
  { cubes, tilt, light }: CubeScene,
  renderer: CubeRenderer,
  still: boolean
): () => void {
  let visible = false
  let frame = 0
  let last = 0
  let lastMove = 0

  function tick(now: number) {
    // A long gap means the field was paused, not that time should jump.
    const seconds = Math.min(now - last, 50) / 1000
    cubes.advance(seconds)
    tilt.advance(seconds)
    light.advance(seconds)
    last = now
    renderer.draw()
    const resting = cubes.resting && tilt.resting && light.resting
    frame = visible && !resting ? requestAnimationFrame(tick) : 0
    if (resting) {
      emit('rest')
    }
  }

  function wake() {
    if (visible && !frame) {
      last = performance.now()
      frame = requestAnimationFrame(tick)
    }
  }

  function locate(event: MouseEvent) {
    const box = el.getBoundingClientRect()
    const x = ((event.clientX - box.left) / box.width - 0.5) * BLEED
    const y = ((event.clientY - box.top) / box.height - 0.5) * BLEED
    return { x, y }
  }

  let hovering = false

  function onPointerMove(event: PointerEvent) {
    if (!visible) {
      return
    }
    const { x, y } = locate(event)
    // The whole viewport steers the tilt; cubes only feel a pointer near them.
    const logo = el.clientWidth / BLEED
    tilt.aim((x * logo * 2) / window.innerWidth, (y * logo * 2) / window.innerHeight)
    wake()
    if (Math.hypot(x, y) < HOVER_RADIUS) {
      const [px, py] = tilt.unproject(x, y)
      cubes.movePointer(px, py, (event.timeStamp - lastMove) / 1000)
      light.move(px, py)
      lastMove = event.timeStamp
      hovering = true
    } else if (hovering) {
      hovering = false
      cubes.releasePointer()
      light.release()
    }
  }

  let byTouch = false

  function onPointerDown(event: PointerEvent) {
    byTouch = event.pointerType !== 'mouse'
    const { x, y } = locate(event)
    if (!still && event.button === 0 && visible && Math.hypot(x, y) < PRESS_RADIUS) {
      cubes.explode(...tilt.unproject(x, y))
      wake()
    }
  }

  /** On the logo itself, not on text or links its canvas overlaps. */
  function isOnLogo(event: MouseEvent) {
    const { x, y } = locate(event)
    return visible && Math.hypot(x, y) < PRESS_RADIUS && (event.target as Node).contains(el)
  }

  /** Repeated clicks on the logo would otherwise select the text next to it. */
  function onMouseDown(event: MouseEvent) {
    if (isOnLogo(event)) {
      event.preventDefault()
    }
  }

  /** A right click opens the repository. A long press, which also ends up here, does not. */
  function onContextMenu(event: MouseEvent) {
    if (!byTouch && isOnLogo(event)) {
      event.preventDefault()
      window.open(REPOSITORY, '_blank', 'noopener')
    }
  }

  function onPointerUp(event: PointerEvent) {
    if (event.pointerType !== 'mouse') {
      onPointerGone()
    }
  }

  function onPointerGone() {
    hovering = false
    cubes.releasePointer()
    light.release()
    tilt.aim(0, 0)
    wake()
  }

  const resizing = new ResizeObserver(() => {
    renderer.resize?.()
    renderer.draw()
  })
  resizing.observe(el)

  const viewing = new IntersectionObserver(
    ([entry]) => {
      visible = entry!.isIntersecting
      if (visible) {
        wake()
      } else {
        cancelAnimationFrame(frame)
        frame = 0
      }
    },
    { threshold: 0.35 }
  )
  // The canvas itself is partly clipped by its section, so it is never fully in view.
  viewing.observe(el.parentElement!)

  // Listening on the window keeps the oversized canvas out of the way of the
  // text and links it overlaps.
  const listeners = new AbortController()
  const options = { passive: true, signal: listeners.signal }
  if (!props.mini) {
    window.addEventListener('pointerdown', onPointerDown, options)
    window.addEventListener('mousedown', onMouseDown, { signal: listeners.signal })
    window.addEventListener('contextmenu', onContextMenu, { signal: listeners.signal })
  }
  if (!still && !props.mini) {
    window.addEventListener('pointermove', onPointerMove, options)
    window.addEventListener('pointerup', onPointerUp, options)
    window.addEventListener('pointercancel', onPointerGone, options)
    document.documentElement.addEventListener('pointerleave', onPointerGone, options)
  }

  return () => {
    cancelAnimationFrame(frame)
    resizing.disconnect()
    viewing.disconnect()
    listeners.abort()
    renderer.dispose?.()
  }
}
</script>

<template>
  <div class="relative aspect-square" aria-hidden="true">
    <canvas
      :key="canvasKey"
      ref="canvas"
      class="pointer-events-none absolute top-1/2 left-1/2 max-w-none -translate-x-1/2 -translate-y-1/2"
      :style="{ width: `${BLEED * 100}%`, height: `${BLEED * 100}%` }"
    />
  </div>
</template>
