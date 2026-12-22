<script setup lang="ts">
import { createError } from 'undocs/src/app/composables/createError'
import { queryPage } from 'undocs/src/app/composables/useContent'
import { useAsyncData } from 'undocs/src/app/composables/useAsyncData'
import { usePageSEO } from 'undocs/src/app/composables/usePageSEO'
import MarkdownRenderer from 'undocs/src/app/content/MarkdownRenderer'

const { data: page } = await useAsyncData('hosts', () => queryPage('/hosts'))
if (!page.value) {
  throw createError({ statusCode: 404, statusMessage: 'Page not found', fatal: true })
}

const seo = (page.value.meta?.seo || {}) as { title?: string, description?: string }

usePageSEO({
  title: seo.title || page.value.title,
  description: seo.description || page.value.description,
})
</script>

<template>
  <div v-if="page" class="rk-landing">
    <MarkdownRenderer :value="page" />
  </div>
</template>
