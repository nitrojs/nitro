<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { CubeSimulation } from '../utils/cubes'
import { LOGO, MINI_LOGO } from '../utils/logoCubes'
import { Tilt } from '../utils/tilt'

const props = defineProps<{
  /** The coarse header logo, which assembles but does not react to the pointer. */
  mini?: boolean
}>()
const emit = defineEmits<{ rest: [] }>()

const { cubes: LOGO_CUBES, cubeSize: CUBE_SIZE } = props.mini ? MINI_LOGO : LOGO

/**
 * The canvas is this many times larger than the logo, giving cubes room to fly.
 * Whole for the mini logo, so its cubes land on whole pixels like those of the SVG.
 */
const BLEED = props.mini ? 3 : 2.8

/**
 * Cubes of the mini logo are a pixel wide: too small to be seen flying in. Until
 * they land they are this many times larger. They also start closer to their
 * place, to stay clear of the site name.
 */
const MINI_LOOSE_SIZE = 2
const MINI_SPREAD = 0.35

/** How far from the centre the pointer still reaches cubes, and where a press counts. */
const HOVER_RADIUS = 0.9
const PRESS_RADIUS = 0.6

/** Thickness of the logo, visible once it is tilted. */
const THICKNESS = 0.09

const canvas = ref<HTMLCanvasElement>()

let dispose: (() => void) | undefined

onMounted(() => {
  dispose = start(canvas.value!)
})
onBeforeUnmount(() => dispose?.())

function start(el: HTMLCanvasElement): () => void {
  const ctx = el.getContext('2d')
  if (!ctx) {
    return () => {}
  }

  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const cubes = new CubeSimulation(LOGO_CUBES, still)
  const tilt = new Tilt()

  let visible = false
  let frame = 0
  let last = 0
  let lastMove = 0

  // Corners of every visible cube's front face, from the top left, clockwise.
  const corners = new Float32Array(cubes.count * 8)

  /** From `0`, at its scattered start, to `1`, in place. */
  function placement(i: number) {
    if (!props.mini) {
      return cubes.assembly(i)
    }
    const t = cubes.progress(i)
    return t * t * (3 - 2 * t)
  }

  function opacity(i: number) {
    return props.mini ? Math.min(1, cubes.progress(i) * 8) : cubes.assembly(i)
  }

  function layout() {
    const scale = el.width / BLEED
    const center = el.width / 2
    for (const [i, cube] of LOGO_CUBES.entries()) {
      const placed = placement(i)
      const size = props.mini ? placed + MINI_LOOSE_SIZE * (1 - placed) : placed
      let dx = cubes.dx[i]!
      let dy = cubes.dy[i]!
      // Displaced cubes swell a little, as if lifted off the page.
      const half = (CUBE_SIZE / 2) * size * (1 + Math.min(Math.hypot(dx, dy) * 3, 0.3))
      if (placed < 1) {
        const [sx, sy] = cubes.scatter(i)
        const away = (1 - placed) * (props.mini ? MINI_SPREAD : 1)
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
    ctx!.beginPath()
    ctx!.moveTo(ax, ay)
    ctx!.lineTo(bx, by)
    ctx!.lineTo(bx + backX, by + backY)
    ctx!.lineTo(ax + backX, ay + backY)
    ctx!.fill()
  }

  function drawWalls(i: number, backX: number, backY: number) {
    const cube = LOGO_CUBES[i]!
    ctx!.globalAlpha = opacity(i)
    ctx!.fillStyle = cube.edgeColor
    drawWall(i, backY < 0 ? 0 : 3, backY < 0 ? 1 : 2, backX, backY)
    ctx!.fillStyle = cube.sideColor
    drawWall(i, backX < 0 ? 0 : 1, backX < 0 ? 3 : 2, backX, backY)
  }

  function drawFront(i: number) {
    ctx!.globalAlpha = opacity(i)
    ctx!.fillStyle = LOGO_CUBES[i]!.color
    ctx!.beginPath()
    ctx!.moveTo(corners[i * 8]!, corners[i * 8 + 1]!)
    for (let corner = 1; corner < 4; corner++) {
      ctx!.lineTo(corners[i * 8 + corner * 2]!, corners[i * 8 + corner * 2 + 1]!)
    }
    ctx!.fill()
  }

  const order = LOGO_CUBES.map((_, i) => i)

  function draw() {
    ctx!.clearRect(0, 0, el.width, el.height)
    layout()

    const scale = el.width / BLEED
    const [backX, backY] = tilt.back.map((v) => v * scale) as [number, number]

    if (cubes.exploded) {
      order.sort((a, b) => cubes.dz[b]! - cubes.dz[a]!)
      for (const i of order) {
        // A cube torn off the plate is only as thick as it is wide.
        const torn = Math.min(1, Math.hypot(cubes.dx[i]!, cubes.dy[i]!, cubes.dz[i]!) * 4)
        const depth = THICKNESS + (CUBE_SIZE - THICKNESS) * torn
        drawWalls(i, backX * depth, backY * depth)
        drawFront(i)
      }
      return
    }

    // In place, all walls lie behind the plane every front face is in.
    if (Math.abs(backX) + Math.abs(backY) > 1) {
      for (const i of order) {
        drawWalls(i, backX * THICKNESS, backY * THICKNESS)
      }
    }
    for (const i of order) {
      drawFront(i)
    }
  }

  function tick(now: number) {
    // A long gap means the field was paused, not that time should jump.
    const seconds = Math.min(now - last, 50) / 1000
    cubes.advance(seconds)
    tilt.advance(seconds)
    last = now
    draw()
    const resting = cubes.resting && tilt.resting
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

  function locate(event: PointerEvent) {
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
      cubes.movePointer(...tilt.unproject(x, y), (event.timeStamp - lastMove) / 1000)
      lastMove = event.timeStamp
      hovering = true
    } else if (hovering) {
      hovering = false
      cubes.releasePointer()
    }
  }

  function onPointerDown(event: PointerEvent) {
    const { x, y } = locate(event)
    if (visible && Math.hypot(x, y) < PRESS_RADIUS) {
      cubes.explode(...tilt.unproject(x, y))
      wake()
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
    tilt.aim(0, 0)
    wake()
  }

  const resizing = new ResizeObserver(() => {
    const ratio = Math.min(window.devicePixelRatio || 1, 2)
    el.width = Math.round(el.clientWidth * ratio)
    el.height = Math.round(el.clientHeight * ratio)
    draw()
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
  if (!still && !props.mini) {
    const options = { passive: true, signal: listeners.signal }
    window.addEventListener('pointerdown', onPointerDown, options)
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
  }
}
</script>

<template>
  <div class="relative aspect-square" aria-hidden="true">
    <canvas
      ref="canvas"
      class="pointer-events-none absolute top-1/2 left-1/2 max-w-none -translate-x-1/2 -translate-y-1/2"
      :style="{ width: `${BLEED * 100}%`, height: `${BLEED * 100}%` }"
    />
  </div>
</template>
