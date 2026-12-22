<script setup lang="ts">
import '../../assets/rack/blog.css'
import { computed, ref } from 'vue'
import AppLink from 'undocs/src/app/components/app/AppLink'
import { useAppConfig } from 'undocs/src/app/composables/useAppConfig'
import { useAsyncData } from 'undocs/src/app/composables/useAsyncData'
import { queryBlog } from 'undocs/src/app/composables/useContent'
import { usePageSEO } from 'undocs/src/app/composables/usePageSEO'
import RackEnd from '../../components/RackEnd.vue'
import RackScene from '../../components/RackScene.vue'
import { postScenes, releases, type Entry } from '../../utils/releases'

const appConfig = useAppConfig()
const { data: posts } = await useAsyncData('blog-articles', () => queryBlog())

usePageSEO({
  title: `Blog - ${appConfig.site.name}`,
  description: 'What changed in Nitro: posts and releases.',
})

const entries = computed<Entry[]>(() =>
  [
    ...(posts.value || []).map((post) => ({
      kind: 'post' as const,
      scene: postScenes[post.path] || ('beta' as const),
      color: 'var(--rk-wall)',
      date: String(post.meta?.date).slice(0, 10),
      title: post.title,
      description: post.description,
      to: post.path,
    })),
    ...releases,
  ].sort((a, b) => b.date.localeCompare(a.date))
)

const filters = [
  { kind: 'all', label: 'All' },
  { kind: 'post', label: 'Posts' },
  { kind: 'v3', label: 'Version 3 releases' },
  { kind: 'v2', label: 'Version 2 releases' },
]
const filter = ref('all')

const pick = (kind: string) => entries.value.filter((entry) => kind === 'all' || entry.kind === kind)
const shown = computed(() => pick(filter.value))
const lead = computed(() => shown.value.find((entry) => entry.kind === 'post') || shown.value[0]!)
const rest = computed(() => shown.value.filter((entry) => entry !== lead.value))

const formatDate = (date: string) =>
  new Date(date).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })
</script>

<template>
  <div class="rk-landing rk-blog">
    <div class="rk-bloghead">
      <div class="rk-wrap"><h1>What changed in Nitro</h1></div>
    </div>
    <div class="rk-filters">
      <div class="rk-wrap" role="group" aria-label="Filter">
        <button
          v-for="item in filters"
          :key="item.kind"
          type="button"
          :aria-pressed="item.kind === filter"
          @click="filter = item.kind"
        >
          {{ item.label }} <span>{{ pick(item.kind).length }}</span>
        </button>
      </div>
    </div>

    <section class="rk-band">
      <div class="rk-wrap">
        <AppLink class="rk-leadpost" :to="lead.to">
          <RackScene :name="lead.scene" :color="lead.color" />
          <div>
            <time :datetime="lead.date">{{ formatDate(lead.date) }}</time>
            <h2>{{ lead.title }}</h2>
            <p class="rk-lead">{{ lead.description }}</p>
          </div>
        </AppLink>
        <div class="rk-posts">
          <AppLink v-for="entry in rest" :key="entry.to" :to="entry.to">
            <RackScene :name="entry.scene" :color="entry.color" />
            <h3>{{ entry.title }}</h3>
            <p>{{ entry.description }}</p>
            <time :datetime="entry.date">{{ formatDate(entry.date) }}</time>
          </AppLink>
        </div>
        <p class="rk-more">
          <a href="https://github.com/nitrojs/nitro/releases">Every release on GitHub</a>
        </p>
      </div>
    </section>

    <RackEnd>
      <template #title>Try the newest build</template>
      <template #description>A new project starts on the latest release candidate.</template>
    </RackEnd>
  </div>
</template>
