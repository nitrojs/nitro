<script setup lang="ts">
import '../assets/rack/base.css'
import '../assets/rack/chrome.css'
import '../assets/rack/docs.css'
import '../assets/rack/home.css'
import '../assets/rack/hosts.css'

defineProps<{ on?: boolean }>()
</script>

<template>
  <svg class="rk-socket" :data-on="on || undefined" viewBox="0 0 46 36" aria-hidden="true">
    <rect class="case" width="46" height="36" rx="3" />
    <rect class="led" x="5" y="3" width="8" height="4" rx="1" />
    <rect class="led" x="33" y="3" width="8" height="4" rx="1" />
    <path d="M6 10h34v17h-7v5H13v-5H6z" fill="#07090d" />
    <path d="M13 10v6M17 10v6M21 10v6M25 10v6M29 10v6M33 10v6" stroke="#e2c25a" stroke-width="2" />
  </svg>
</template>
