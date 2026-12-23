<script setup lang="ts">
import DocsLayout from 'undocs/src/app/layouts/docs.vue'
import { useAssemblingLogo } from '../utils/headerLogo'

useAssemblingLogo()
</script>

<template>
  <DocsLayout data-assembles-logo><slot /></DocsLayout>
</template>
