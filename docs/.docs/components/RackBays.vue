<script setup lang="ts">
import { computed, ref } from 'vue'
import AppLink from 'undocs/src/app/components/app/AppLink'

const parts = [
  { slot: 'cache', name: 'Cache', does: 'Keep a response or a function result', color: '#8f1247', docs: '/docs/cache' },
  { slot: 'storage', name: 'Key-value storage', does: 'Memory, files, Redis, Cloudflare KV and more', color: '#084470', docs: '/docs/storage' },
  { slot: 'database', name: 'Database, experimental', does: 'SQL, with SQLite set up for you', color: '#0b5a50', docs: '/docs/database', enable: 'experimental: { database: true }' },
  { slot: 'websocket', name: 'WebSocket', does: 'Live connections in a route file', color: '#8c3212', docs: '/docs/websocket', enable: 'features: { websocket: true }' },
  { slot: 'tasks', name: 'Scheduled tasks, experimental', does: 'Jobs on a cron timetable', color: '#49329a', docs: '/docs/tasks', enable: 'experimental: { tasks: true }' },
]

// Gzipped kB of a one-route Node.js server for every combination of the parts
// above. The index is a bitmask: bit 0 is the first part, bit 4 the last.
const sizes = [
  26, 42.5, 32.3, 48.8, 28.7, 45.2, 35, 51.5, 47.6, 64.2, 54, 70.5, 50.4, 66.9, 56.7, 73.3,
  40.4, 57, 46.7, 63.3, 43.1, 59.7, 49.4, 66, 62.1, 78.7, 68.4, 85, 64.8, 81.4, 71.1, 87.8,
]

const mask = ref(1)
const last = ref(0)
const total = computed(() => sizes[mask.value]!)
const shown = computed(() => parts[last.value]!)

const isIn = (index: number) => Boolean((mask.value >> index) & 1)

function weight(index: number) {
  const bit = 1 << index
  const added = sizes[mask.value | bit]! - sizes[mask.value & ~bit]!
  return `${isIn(index) ? '' : '+ '}${added.toFixed(1)} kB`
}

function slide(index: number) {
  mask.value ^= 1 << index
  last.value = index
}
</script>

<template>
  <div class="rk-bays">
    <div class="rk-rack" role="group" aria-label="Parts of the server">
      <div class="rk-unit rk-bay">
        <span><b>Your routes</b><small>Handlers, the compiled router and the Node.js server</small></span>
        <i>{{ sizes[0] }} kB</i>
      </div>
      <button
        v-for="(part, i) in parts"
        :key="part.slot"
        type="button"
        class="rk-unit rk-bay"
        :aria-pressed="isIn(i)"
        :style="{ '--rk-face': part.color }"
        @click="slide(i)"
      >
        <span><b>{{ part.name }}</b><small>{{ part.does }}</small></span>
        <i>{{ weight(i) }}</i>
        <span class="rk-grip" aria-hidden="true" />
      </button>
    </div>

    <div class="rk-gauge">
      <p class="rk-sum" aria-live="polite">{{ total }} <small>kB gzipped, not minified</small></p>
      <div class="rk-meter" aria-hidden="true">
        <i v-for="n in 88" :key="n" :data-on="n <= Math.round(total) || undefined" />
      </div>
      <div class="rk-screen" tabindex="0" role="region" aria-label="Code for the part">
        <div v-for="part in parts" v-show="part === shown" :key="part.slot">
          <slot :name="part.slot" />
        </div>
        <p v-if="shown.enable" class="rk-note">
          Turn it on in nitro.config.ts: <code>{{ shown.enable }}</code>
        </p>
        <p class="rk-note">
          <AppLink :to="shown.docs">{{ shown.name.split(',')[0] }} docs</AppLink>
        </p>
      </div>
    </div>
  </div>
</template>
