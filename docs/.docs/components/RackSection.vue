<script setup lang="ts">
defineProps<{
  tone?: 'grey' | 'night' | 'blue'
  layout?: 'stack' | 'side'
}>()
</script>

<template>
  <section class="rk-band" :data-tone="tone">
    <div class="rk-wrap" :data-layout="layout || 'stack'">
      <div class="rk-head">
        <h2><slot name="title" /></h2>
        <div v-if="$slots.description" class="rk-lead"><slot name="description" /></div>
      </div>
      <div class="rk-body"><slot /></div>
    </div>
  </section>
</template>
