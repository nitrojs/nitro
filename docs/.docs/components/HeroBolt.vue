<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref } from 'vue'
import poster from '../assets/bolt.png'
import type { BoltHandle } from '../utils/boltHandle'

// The poster is the shader's first frame, used as a mask so it follows the text
// colour. It renders on the server and is all there is with reduced motion.
// Otherwise a canvas takes over: the vgpu scene, or a pre-rendered sprite of it
// where WebGPU is missing (it also needs HTTPS or localhost).
const mask = `url("${poster}")`

type Renderer = 'gpu' | 'sprite'

const root = ref<HTMLElement>()
const inkProbe = ref<HTMLElement>()
const canvas = ref<HTMLCanvasElement>()
const renderer = ref<Renderer>('gpu')
const live = ref(false)

let cleanups: (() => void)[] = []
let unmounted = false

onMounted(() => {
  if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    start(navigator.gpu ? 'gpu' : 'sprite')
  }
})

onUnmounted(() => {
  unmounted = true
  stop()
})

async function start(next: Renderer) {
  // Keyed on the renderer: a canvas can never switch to another context type.
  renderer.value = next
  await nextTick()

  let bolt: BoltHandle
  try {
    const render = await load(next)
    if (unmounted) {
      return
    }
    bolt = await render(canvas.value!, readColors())
  } catch {
    if (next === 'gpu' && !unmounted) {
      await start('sprite')
    }
    return
  }
  if (unmounted) {
    bolt.dispose()
    return
  }
  live.value = true
  cleanups.push(() => bolt.dispose())
  bolt.lost?.then(() => {
    if (!unmounted) {
      stop()
      start('sprite')
    }
  })

  const visibility = new IntersectionObserver(([entry]) => {
    entry!.isIntersecting ? bolt.play() : bolt.pause()
  })
  visibility.observe(root.value!)
  cleanups.push(() => visibility.disconnect())

  // Colour mode toggles a class on <html>; the accent picker writes to <head>.
  const theme = new MutationObserver(() => bolt.setColors(readColors()))
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] })
  theme.observe(document.head, { childList: true, subtree: true, characterData: true })
  cleanups.push(() => theme.disconnect())

  if (bolt.setPointer) {
    trackPointer(bolt.setPointer)
  }
}

function stop() {
  live.value = false
  for (const cleanup of cleanups) {
    cleanup()
  }
  cleanups = []
}

async function load(next: Renderer) {
  return next === 'gpu'
    ? (await import('../utils/renderBolt')).renderBolt
    : (await import('../utils/renderBoltSprite')).renderBoltSprite
}

function trackPointer(setPointer: NonNullable<BoltHandle['setPointer']>) {
  const onMove = (event: PointerEvent) => {
    const { left, top, width, height } = root.value!.getBoundingClientRect()
    setPointer([
      ((event.clientX - left) / width) * 2 - 1,
      1 - ((event.clientY - top) / height) * 2,
    ])
  }
  const onLeave = () => setPointer()
  window.addEventListener('pointermove', onMove, { passive: true })
  document.documentElement.addEventListener('pointerleave', onLeave)
  cleanups.push(() => {
    window.removeEventListener('pointermove', onMove)
    document.documentElement.removeEventListener('pointerleave', onLeave)
  })
}

function readColors() {
  const style = getComputedStyle(inkProbe.value!)
  return { ink: style.color, accent: style.borderTopColor }
}
</script>

<template>
  <div
    ref="root"
    aria-hidden="true"
    class="pointer-events-none relative mx-auto aspect-square w-full max-w-[36rem] max-lg:-my-8 max-lg:max-w-sm lg:-my-20"
  >
    <div
      class="poster absolute inset-0 bg-foreground transition-opacity duration-500"
      :class="live && 'opacity-0'"
    />
    <canvas
      :key="renderer"
      ref="canvas"
      class="absolute inset-0 size-full transition-opacity duration-500"
      :class="!live && 'opacity-0'"
    />
    <span ref="inkProbe" class="hidden border-(--landing-accent) text-foreground" />
  </div>
</template>

<style scoped>
.poster {
  mask: v-bind(mask) center / 100% 100% no-repeat;
}
</style>
