<script setup lang="ts">
import BlogIndex from 'undocs/src/app/pages/blog/index.vue'
import { useAssemblingLogo } from '../../utils/headerLogo'

// The one page besides the landing that has no layout to do this.
useAssemblingLogo()
</script>

<template>
  <BlogIndex data-assembles-logo />
</template>
