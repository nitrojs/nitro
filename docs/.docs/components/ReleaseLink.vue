<script setup lang="ts">
import AppLink from 'undocs/src/app/components/app/AppLink'
import Icon from 'undocs/src/app/components/global/Icon.vue'

defineProps<{ to: string, label: string }>()
</script>

<template>
  <AppLink
    :to="to"
    class="group inline-flex items-center gap-2 border border-border bg-card px-3 py-1.5 text-label-12 text-foreground no-underline transition-colors hover:bg-muted"
  >
    <span class="size-2 bg-brand" />
    {{ label }}
    <Icon
      name="i-lucide-arrow-right"
      class="size-3.5 text-muted-foreground transition-transform group-hover:translate-x-0.5"
    />
  </AppLink>
</template>
