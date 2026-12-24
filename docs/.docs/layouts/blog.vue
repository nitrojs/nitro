<script setup lang="ts">
import BlogLayout from 'undocs/src/app/layouts/blog.vue'
import { useAssemblingLogo } from '../utils/headerLogo'

useAssemblingLogo()
</script>

<template>
  <BlogLayout data-assembles-logo><slot /></BlogLayout>
</template>
