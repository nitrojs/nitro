<script setup lang="ts">
import { hosts, type Host } from '../utils/hosts'
import RackPort from './RackPort.vue'

defineProps<{ picked?: Host }>()
defineEmits<{ pick: [host: Host] }>()

const count = (kind: string) => hosts.filter((host) => host.kind === kind).length
</script>

<template>
  <div class="rk-rack">
    <div class="rk-unit rk-field" role="group" aria-label="Hosts">
      <RackPort
        v-for="host in hosts"
        :key="host.name"
        :label="host.name"
        :tone="host.kind"
        :to="picked ? undefined : `/hosts#${host.preset}`"
        :pressed="host === picked"
        @click="$emit('pick', host)"
      />
    </div>
    <p class="rk-legend">
      <span data-tone="runtime">Runtimes, {{ count('runtime') }}</span>
      <span data-tone="detected">Recognised when they build, {{ count('detected') }}</span>
      <span data-tone="preset">Set the preset, {{ count('preset') }}</span>
    </p>
  </div>
</template>
