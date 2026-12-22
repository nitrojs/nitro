<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import AppLink from 'undocs/src/app/components/app/AppLink'
import { hosts, hostWeight } from '../utils/hosts'
import RackCopy from './RackCopy.vue'
import RackPort from './RackPort.vue'

// Responses recorded from a running server that holds the four routes on show.
const requests = [
  {
    label: 'GET /api/hello',
    file: 'hello',
    status: '200',
    headers: ['content-type: application/json'],
    body: '{"message":"Hello from the API!"}',
  },
  {
    label: 'GET /api/hello/Ada',
    file: 'name',
    status: '200',
    headers: ['content-type: application/json'],
    body: '{"message":"Hello Ada!"}',
  },
  {
    label: 'POST /api/orders',
    file: 'order',
    status: '200',
    headers: ['content-type: application/json'],
    body: '{"received":{"bread":2}}',
    note: 'Sent {"bread":2}',
  },
  {
    label: 'GET /time',
    file: 'time',
    status: '200',
    headers: ['cache-control: public, max-age=60, s-maxage=60', 'x-cache: MISS'],
    body: '{"time":"2026-12-22T21:25:18.461Z"}',
    note: 'Press again to ask the cache.',
  },
  {
    label: 'GET /api/orders',
    file: 'order',
    status: '405 Method Not Allowed',
    headers: ['allow: POST'],
    body: 'Method GET is not allowed for /api/orders (allowed: POST)',
    note: 'The file name says .post, so GET is refused.',
  },
]
const files = ['hello', 'name', 'order', 'time']
const picks = ['Node.js', 'Bun', 'Deno', 'Cloudflare', 'Vercel', 'Netlify', 'AWS Lambda', 'Azure'].map(
  (name) => hosts.find((host) => host.name === name)!
)

const active = ref(0)
const cached = ref(false)
const host = shallowRef(picks[3]!)
const request = computed(() => {
  const picked = requests[active.value]!
  if (!cached.value) {
    return picked
  }
  return {
    ...picked,
    headers: picked.headers.map((header) => header.replace('MISS', 'HIT')),
    note: 'Same time as before: the handler did not run.',
  }
})

function send(index: number) {
  cached.value = index === active.value && requests[index]!.file === 'time'
  active.value = index
}

const rack = useTemplateRef<HTMLElement>('rack')
const cables = ref<{ path: string, color: string, shade: string, ends: number[][] }[]>([])

function plugIn() {
  const box = rack.value?.getBoundingClientRect()
  const from = rack.value?.querySelector('.rk-requests [data-on] svg')
  const screen = rack.value?.querySelector('.rk-response')
  const to = rack.value?.querySelector('.rk-hosts [data-on] svg')
  if (!box || !from || !screen || !to) {
    return
  }
  const point = (el: Element, x: number, y: number) => {
    const rect = el.getBoundingClientRect()
    return [rect.left - box.left + rect.width * x, rect.top - box.top + rect.height * y]
  }
  const cable = (a: number[], b: number[], color: string, shade: string) => {
    const middle = (a[1]! + b[1]!) / 2
    return { path: `M${a}C${a[0]} ${middle + 20} ${b[0]} ${middle - 20} ${b}`, color, shade, ends: [a, b] }
  }
  cables.value = [
    cable(point(from, 0.5, 0.62), point(screen, 0.5, 0), '#ffd84d', '#a98a1f'),
    cable(point(screen, 0.62, 1), point(to, 0.5, 0.38), '#31b2f3', '#1a6e9b'),
  ]
}

let observer: ResizeObserver | undefined
onMounted(() => {
  observer = new ResizeObserver(plugIn)
  observer.observe(rack.value!)
})
onBeforeUnmount(() => observer?.disconnect())
watch([active, host], () => nextTick(plugIn))
</script>

<template>
  <section class="rk-first">
    <div class="rk-wrap rk-hero">
      <h1><slot name="title" /></h1>
      <div>
        <div class="rk-lead"><slot name="description" /></div>
        <div class="rk-acts">
          <AppLink class="rk-btn" to="/docs/quick-start">Get started</AppLink>
          <RackCopy class="rk-line" text="npx nitro@latest create" />
        </div>
      </div>
    </div>

    <div class="rk-wrap rk-stage">
      <div ref="rack" class="rk-rack">
        <svg class="rk-cables" aria-hidden="true">
          <template v-for="cable in cables" :key="cable.color">
            <path :d="cable.path" :stroke="cable.shade" stroke-width="9" />
            <path :d="cable.path" :stroke="cable.color" stroke-width="6" />
            <rect
              v-for="(end, i) in cable.ends"
              :key="i"
              :x="end[0]! - 9"
              :y="end[1]! - 10"
              width="18"
              height="20"
              rx="3"
              :fill="cable.color"
            />
          </template>
        </svg>

        <div class="rk-unit rk-requests" role="group" aria-label="Send a request">
          <p class="rk-plate">Press a port<small>to send a request</small></p>
          <RackPort
            v-for="(item, i) in requests"
            :key="item.label"
            :label="item.label"
            :pressed="i === active"
            @click="send(i)"
          />
        </div>

        <div class="rk-unit rk-exchange">
          <div class="rk-screen" tabindex="0" role="region" aria-label="Route file">
            <div v-for="file in files" v-show="file === request.file" :key="file">
              <slot :name="file" />
            </div>
          </div>
          <div class="rk-screen rk-response" tabindex="0" role="region" aria-label="Response" aria-live="polite">
            <p class="rk-asked">{{ request.label }}</p>
            <p class="rk-status" :data-bad="request.status.startsWith('4') || undefined">
              HTTP/1.1 {{ request.status }}
            </p>
            <pre><span v-for="header in request.headers" :key="header">{{ header }}
</span>
{{ request.body }}</pre>
            <p v-if="request.note" class="rk-note">{{ request.note }}</p>
          </div>
        </div>

        <div class="rk-unit rk-hosts">
          <p class="rk-plate">Runs on<small>pick a host</small></p>
          <div role="group" aria-label="Pick a host">
            <RackPort
              v-for="item in picks"
              :key="item.name"
              :label="item.name"
              tone="detected"
              :pressed="item === host"
              @click="host = item"
            />
          </div>
          <p class="rk-read" aria-live="polite">
            <b>{{ hostWeight(host) }}</b>preset {{ host.preset }}<br />{{ host.files.length + host.more }}
            files in the build
          </p>
        </div>
      </div>
    </div>
  </section>
</template>
