<script setup lang="ts">
import { ref } from 'vue'

const props = defineProps<{ text: string, plain?: boolean }>()

const label = ref('Copy')

async function copy() {
  try {
    await navigator.clipboard.writeText(props.text)
    label.value = 'Copied'
  } catch {
    label.value = 'Not copied'
  }
  setTimeout(() => (label.value = 'Copy'), 1600)
}
</script>

<template>
  <button
    type="button"
    :class="plain ? 'rk-copy' : 'rk-btn'"
    :aria-label="`Copy ${text}`"
    @click="copy"
  >
    <code v-if="!plain">{{ text }}</code>
    <small aria-live="polite">{{ label }}</small>
  </button>
</template>
