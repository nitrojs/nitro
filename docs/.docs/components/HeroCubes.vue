<script setup lang="ts">
import CubeField from './CubeField.vue'
</script>

<template>
  <CubeField gpu class="hero-cubes mx-auto w-48 sm:w-72 lg:w-[27rem]" />
</template>

<style>
/* Stacked, the logo goes above the headline. undocs renders it after the text. */
@media (max-width: 63.99rem) {
  :has(> .hero-cubes) {
    order: -1;
  }
}
</style>
