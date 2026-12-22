<script setup lang="ts">
import { computed, ref } from 'vue'
import { Motion, useInView } from 'motion-v'
import { useReducedMotion } from '../utils/useReducedMotion'

/**
 * One block of cubes for values that contain each other, e.g. the same file
 * before and after compression: every value colours its share of the largest.
 */
const props = withDefaults(
  defineProps<{
    title?: string
    data: {
      label: string
      /** Drives the number of coloured cubes; `display` is what the reader sees. */
      value: number
      display?: string
      highlight?: boolean
    }[]
    /** How much of `value` one cube stands for. */
    unit?: number
    /** Explains `unit` to the reader, e.g. `1 square = 100 B`. */
    unitLabel?: string
  }>(),
  { unit: 1 }
)

const reduced = useReducedMotion()

// Watched on the container: a fully clipped layer has no visible area, so it
// may never count as in view itself.
const block = ref<HTMLElement>()
const inView = useInView(block, { once: true, margin: '-64px' })

const ROWS = 6
/** Four units per cube: three filled, one of gap. */
const CELL = 4

/** Largest first, so each smaller value is painted over the one containing it. */
const layers = computed(() =>
  [...props.data]
    .sort((a, b) => b.value - a.value)
    .map((item, i) => ({
      ...item,
      path: path(Math.round(item.value / props.unit)),
      color: item.highlight ? 'text-brand' : i === 0 ? 'text-foreground/25' : 'text-[#be82fa]',
    }))
)

const viewBox = computed(() => {
  const max = Math.max(...props.data.map((item) => Math.round(item.value / props.unit)), 1)
  return `0 0 ${Math.ceil(max / ROWS) * CELL - 1} ${ROWS * CELL - 1}`
})

/** Fills column by column, so a share grows sideways and its last column may be partial. */
function path(count: number): string {
  let d = ''
  for (let i = 0; i < count; i++) {
    d += `M${Math.floor(i / ROWS) * CELL} ${(i % ROWS) * CELL}h3v3h-3z`
  }
  return d
}
</script>

<template>
  <figure class="m-0 border border-border bg-card p-6 sm:p-8">
    <figcaption
      v-if="title"
      class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-heading-16 text-foreground"
    >
      {{ title }}
      <span v-if="unitLabel" class="font-mono text-label-12 font-normal text-muted-foreground">
        {{ unitLabel }}
      </span>
    </figcaption>

    <div ref="block" class="mt-6 grid" aria-hidden="true">
      <Motion
        v-for="(layer, i) in layers"
        :key="layer.label"
        class="reveal-bar col-start-1 row-start-1"
        :initial="{ clipPath: 'inset(0% 100% 0% 0%)' }"
        :animate="{ clipPath: inView ? 'inset(0% 0% 0% 0%)' : 'inset(0% 100% 0% 0%)' }"
        :transition="{
          duration: reduced ? 0 : 0.9,
          delay: reduced ? 0 : 0.1 + i * 0.35,
          ease: [0.16, 1, 0.3, 1],
        }"
      >
        <svg :viewBox="viewBox" class="block w-full" :class="layer.color">
          <path :d="layer.path" fill="currentColor" />
        </svg>
      </Motion>
    </div>

    <ul class="m-0 mt-6 flex list-none flex-col gap-x-8 gap-y-3 p-0 sm:flex-row sm:justify-between">
      <li
        v-for="layer in layers"
        :key="layer.label"
        class="flex items-center gap-2.5 text-copy-14 text-muted-foreground"
      >
        <span class="size-2.5 shrink-0 bg-current" :class="layer.color" />
        {{ layer.label }}
        <span
          class="ml-auto font-mono tabular-nums"
          :class="layer.highlight ? 'text-brand' : 'text-foreground'"
        >
          {{ layer.display ?? layer.value }}
        </span>
      </li>
    </ul>
  </figure>
</template>
