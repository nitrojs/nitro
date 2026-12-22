<script setup lang="ts">
defineProps<{ title: string, open?: boolean | string }>()
</script>

<template>
  <details class="rk-question" :open="open === true || open === 'true'">
    <summary>{{ title }}</summary>
    <div><slot /></div>
  </details>
</template>
