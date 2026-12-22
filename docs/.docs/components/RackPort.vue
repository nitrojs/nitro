<script setup lang="ts">
import { computed } from 'vue'
import AppLink from 'undocs/src/app/components/app/AppLink'
import RackSocket from './RackSocket.vue'

const props = defineProps<{ label: string, tone?: string, to?: string, pressed?: boolean }>()

const label = computed(() => (props.tone ? props.label.replace(' ', '\n') : props.label))
</script>

<template>
  <component
    :is="to ? AppLink : 'button'"
    :to="to"
    :type="to ? undefined : 'button'"
    :aria-pressed="to ? undefined : pressed"
    class="rk-port"
    :data-tone="tone"
    :data-on="pressed || undefined"
  >
    <span class="rk-tape">{{ label }}</span>
    <RackSocket :on="pressed" />
  </component>
</template>
