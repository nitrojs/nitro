<script setup lang="ts">
import RackCopy from './RackCopy.vue'

defineProps<{ commands: { run: string, does: string }[] }>()
</script>

<template>
  <ul class="rk-commands">
    <li v-for="command in commands" :key="command.run">
      <code>{{ command.run }}</code>
      <span>{{ command.does }}</span>
      <RackCopy :text="command.run" plain />
    </li>
  </ul>
</template>
