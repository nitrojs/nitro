<script setup lang="ts">
import { scenes, type SceneName } from '../utils/scenes'

defineProps<{ name: SceneName, color: string }>()
</script>

<template>
  <!-- eslint-disable-next-line vue/no-v-html -->
  <svg class="rk-scene" :style="{ background: color }" viewBox="0 0 640 400" aria-hidden="true" v-html="scenes[name]()" />
</template>
