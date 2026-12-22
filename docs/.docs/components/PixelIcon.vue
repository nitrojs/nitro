<script setup lang="ts">
import { computed, useId } from 'vue'
import { PIXEL_ICONS, PIXEL_ICON_SIZE, type PixelIconName } from '../utils/pixelIcons'

const props = defineProps<{ name: PixelIconName }>()

const id = useId()

/** Four units per bitmap pixel: three filled, one of gap. */
const CELL = 4
const box = PIXEL_ICON_SIZE * CELL - 1

const path = computed(() =>
  PIXEL_ICONS[props.name]
    .flatMap((row, y) =>
      [...row].map((cell, x) => (cell === '#' ? `M${x * CELL} ${y * CELL}h3v3h-3z` : ''))
    )
    .join('')
)
</script>

<template>
  <svg :viewBox="`0 0 ${box} ${box}`" :width="box" :height="box" aria-hidden="true">
    <defs>
      <linearGradient :id="id" gradientUnits="userSpaceOnUse" x1="0" y1="0" :x2="box" :y2="box">
        <stop stop-color="#5cbefa" />
        <stop offset="0.5" stop-color="#be82fa" />
        <stop offset="1" stop-color="#ff4d8d" />
      </linearGradient>
    </defs>
    <path :d="path" :fill="`url(#${id})`" />
  </svg>
</template>
