<script setup lang="ts">
import { hosts } from '../utils/hosts'

const groups = new Map<number, string[]>()
for (const host of hosts) {
  if (host.gzip) {
    groups.set(host.gzip, [...(groups.get(host.gzip) || []), host.name])
  }
}
const sizes = [...groups].sort(([a], [b]) => a - b)
const largest = sizes.at(-1)![0]
</script>

<template>
  <ul class="rk-sizes">
    <li v-for="[size, names] in sizes" :key="size">
      <b>{{ size }} kB</b>
      <span :style="{ width: `${(size / largest) * 100}%` }">{{ names.join(', ') }}</span>
    </li>
  </ul>
</template>
