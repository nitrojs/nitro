<script setup lang="ts">
import { computed, ref } from 'vue'
import { describeRoute } from '../utils/routeName'
import RackSocket from './RackSocket.vue'

const tries = [
  'api/orders.post.ts',
  'routes/docs/[...path].ts',
  'api/(admin)/users.ts',
  'routes/chat.ws.ts',
  'routes/sitemap.xml.ts',
]
const keys = [
  ['.get .post', 'Answers that method only. Others get a 405 with an Allow header.'],
  ['[id]', 'One part of the path, read from event.context.params.'],
  ['[...path]', 'Everything that follows, slashes included.'],
  ['(admin)/', 'Groups files. The URL never shows it.'],
  ['.ws', 'WebSocket upgrades, beside an HTTP route on the same path.'],
  ['.dev .prod', 'In that build only.'],
]

const name = ref('api/users/[id].get.ts')
const route = computed(() => describeRoute(name.value))
</script>

<template>
  <div class="rk-routes">
    <div>
      <label for="rk-file">Type a file name from your server folder.</label>
      <input
        id="rk-file"
        v-model="name"
        class="rk-bigtape"
        spellcheck="false"
        autocomplete="off"
        autocapitalize="off"
      />
      <div class="rk-result" aria-live="polite">
        <RackSocket :on="route.ok" />
        <div>
          <b>{{ route.title }}</b>
          <p>{{ route.detail }}</p>
        </div>
      </div>
      <div class="rk-tries">
        <button v-for="item in tries" :key="item" type="button" @click="name = item">{{ item }}</button>
      </div>
    </div>
    <ul>
      <li v-for="[key, does] in keys" :key="key">
        <code>{{ key }}</code><span>{{ does }}</span>
      </li>
    </ul>
  </div>
</template>
