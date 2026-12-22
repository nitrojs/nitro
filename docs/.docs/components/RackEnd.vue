<script setup lang="ts">
import AppLink from 'undocs/src/app/components/app/AppLink'
import RackCopy from './RackCopy.vue'
import RackSocket from './RackSocket.vue'

defineProps<{ tone?: 'blue' }>()
</script>

<template>
  <section class="rk-band rk-end" :data-tone="tone || 'wall'">
    <div class="rk-wrap" data-layout="stack">
      <div class="rk-head">
        <h2><slot name="title" /></h2>
        <div>
          <div class="rk-lead"><slot name="description" /></div>
          <div class="rk-acts">
            <RackCopy text="npx nitro@latest create" />
            <AppLink class="rk-btn rk-line" to="/docs/quick-start">Quick start</AppLink>
          </div>
        </div>
      </div>
      <div class="rk-rack">
        <div class="rk-unit" aria-hidden="true">
          <span class="rk-tape">server.ts</span>
          <span class="rk-vent" />
          <RackSocket on />
          <RackSocket />
        </div>
      </div>
    </div>
  </section>
</template>
