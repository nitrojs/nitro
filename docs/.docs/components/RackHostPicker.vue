<script setup lang="ts">
import { computed, onMounted, shallowRef } from 'vue'
import { useRoute } from 'undocs/src/app/router'
import AppLink from 'undocs/src/app/components/app/AppLink'
import { hosts, hostWeight } from '../utils/hosts'
import RackCopy from './RackCopy.vue'
import RackField from './RackField.vue'

const route = useRoute()
const host = shallowRef(hosts.find((item) => item.name === 'Cloudflare')!)

onMounted(() => {
  host.value = hosts.find((item) => item.preset === route.hash.slice(1)) || host.value
})

const isDefault = computed(() => host.value.preset === 'node_server')
const command = computed(() =>
  host.value.kind === 'detected' || isDefault.value
    ? 'nitro build'
    : `NITRO_PRESET=${host.value.preset} nitro build`
)
const tip = computed(() => {
  if (host.value.kind === 'detected') {
    return `Recognised when it builds, so there is nothing to set. To build for it elsewhere, set ${host.value.preset}.`
  }
  if (isDefault.value) {
    return 'The default when nothing else is recognised.'
  }
  if (host.value.preset === 'standard') {
    return 'A plain fetch handler for any runtime with web standards.'
  }
  return 'Set the preset in the command or in nitro.config.ts.'
})
</script>

<template>
  <section class="rk-first" data-tone="blue">
    <div class="rk-wrap rk-picker">
      <div>
        <h1><slot name="title" /></h1>
        <div class="rk-lead"><slot name="description" /></div>
      </div>
      <div class="rk-output rk-screen" aria-live="polite">
        <p class="rk-host">
          <b>{{ host.name }}</b><span>{{ hostWeight(host) }}</span>
        </p>
        <div class="rk-run">
          <code>{{ command }}</code>
          <RackCopy :text="command" plain />
        </div>
        <ul v-if="host.files.length">
          <li v-for="file in host.files" :key="file">{{ file }}</li>
          <li>and {{ host.more }} more with routes and libraries</li>
        </ul>
        <ul v-else>
          <li>.output/public</li>
          <li>Prerendered pages only, no server</li>
        </ul>
        <p class="rk-note">{{ tip }} <AppLink :to="host.docs">{{ host.name }} docs</AppLink></p>
      </div>
    </div>
    <div class="rk-wrap rk-stage">
      <RackField :picked="host" @pick="host = $event" />
    </div>
  </section>
</template>
