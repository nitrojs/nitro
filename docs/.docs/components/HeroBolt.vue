<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref } from 'vue'
import poster from '../assets/bolt.png'
import { trackMotion, type BoltRenderer } from '../utils/boltMotion'

// The poster is the bolt at rest, used as a mask so it follows the text colour.
// It renders on the server and is all there is with reduced motion. Otherwise a
// canvas that reacts to mouse and touch takes over: the vgpu scene, or a
// pre-rendered sprite of it where WebGPU is missing (it needs HTTPS or localhost).
const mask = `url("${poster}")`

type Renderer = 'gpu' | 'sprite'

const root = ref<HTMLElement>()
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

  let bolt: BoltRenderer
  try {
    const render = await load(next)
    if (unmounted) {
      return
    }
    bolt = await render(canvas.value!, readInk())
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

  cleanups.push(trackMotion(root.value!, bolt.render))

  // Colour mode toggles a class on <html>.
  const theme = new MutationObserver(() => bolt.setInk(readInk()))
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] })
  cleanups.push(() => theme.disconnect())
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

function readInk() {
  return getComputedStyle(root.value!).color
}
</script>

<template>
  <div
    ref="root"
    aria-hidden="true"
    :class="live && 'cursor-grab active:cursor-grabbing'"
    class="hero-bolt aspect-square touch-pan-y select-none text-foreground max-lg:absolute max-lg:top-1/2 max-lg:-right-32 max-lg:w-[30rem] max-lg:-translate-y-1/2 max-lg:opacity-20 sm:max-lg:right-0 lg:relative lg:-my-20 lg:mx-auto lg:w-full lg:max-w-[36rem]"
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
  </div>
</template>

<style scoped>
.poster {
  mask: v-bind(mask) center / 100% 100% no-repeat;
}
</style>
