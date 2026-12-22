<script setup lang="ts">
defineProps<{
  installs: { name: string, packages: number, size: string, files: string, columns: number }[]
}>()
</script>

<template>
  <div class="rk-weights">
    <figure v-for="install in installs" :key="install.name">
      <div class="rk-rack" :style="{ '--rk-columns': install.columns }" aria-hidden="true">
        <i v-for="n in install.packages" :key="n" />
      </div>
      <figcaption>
        <b>{{ install.size }}</b>{{ install.name }}: {{ install.packages }} packages, {{ install.files }} files
      </figcaption>
    </figure>
  </div>
</template>
