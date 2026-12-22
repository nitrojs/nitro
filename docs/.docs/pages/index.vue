<script setup lang="ts">
import { createError } from 'undocs/src/app/composables/createError'
import { queryPage } from 'undocs/src/app/composables/useContent'
import { useAsyncData } from 'undocs/src/app/composables/useAsyncData'
import { usePageSEO } from 'undocs/src/app/composables/usePageSEO'
import MarkdownRenderer from 'undocs/src/app/content/MarkdownRenderer'

// Overrides the built-in landing: `docs/index.md` already ships its own hero.
const { data: page } = await useAsyncData('index', () => queryPage('/'))
if (!page.value) {
  throw createError({ statusCode: 404, statusMessage: 'Page not found', fatal: true })
}

const seo = (page.value.meta?.seo || {}) as { title?: string, description?: string }

usePageSEO({
  title: seo.title || page.value.title,
  description: seo.description || page.value.description,
})

// The landing reveals on scroll, which server-renders as inline `opacity: 0` /
// `width: 0%` that only motion-v can clear — without JS everything below the
// hero would stay invisible. This has to reach the template as a STRING: Vue's
// compiler rejects a `<style>` tag written in a template, `<noscript>` included.
const noscriptCss = `<style>
  .landing .reveal { opacity: 1 !important; transform: none !important; }
  .landing .reveal-bar { width: 100% !important; }
</style>`
</script>

<template>
  <div v-if="page" class="landing-root">
    <div class="landing">
      <MarkdownRenderer :value="page" />
    </div>
    <!-- eslint-disable-next-line vue/no-v-html -->
    <noscript v-html="noscriptCss" />
  </div>
</template>

<style>
@font-face {
  font-family: "Geist Pixels";
  src: url("../assets/fonts/GeistPixel-Square.woff2") format("woff2");
  font-weight: 500;
  font-display: swap;
}

/* The landing sits on pure black; other pages keep the stock dark surface. */
html.dark:has(.landing) {
  --background: hsl(0 0% 0%);
  --card: hsl(0 0% 4%);
  --muted: hsl(0 0% 7%);
  --accent: hsl(0 0% 11%);
  --border: #ffffff1f;
  --grid-guide: hsl(0 0% 12%);
}

/* The rails and the bolt replace the stock backdrop. */
.ug-page:has(.landing) > .ashes {
  display: none;
}

/* The page is monochrome. The project accent (or the one a visitor picked)
 * stays reachable as `--landing-accent` for the few marks that carry it. */
.landing-root {
  --landing-accent: var(--brand);
}

.landing {
  --brand: var(--foreground);
  --brand-hover: var(--muted-foreground);
  position: relative;
}

/* Below `lg` the bolt is a faded backdrop: lift its hero cell out of the grid,
 * gap included. Swipes anywhere on the hero turn it, vertical ones still scroll. */
@media (width < 64rem) {
  .landing :has(> .hero-bolt) {
    position: absolute;
    inset: 0;
    z-index: -1;
  }

  .landing section:has(.hero-bolt) {
    touch-action: pan-y;
  }
}

/* Vertical rails on the edges of the content container. */
.landing::before {
  content: "";
  position: absolute;
  inset-block: 0;
  left: 50%;
  z-index: -1;
  width: min(100%, var(--ui-container));
  translate: -50% 0;
  border-inline: 1px solid var(--grid-guide);
  pointer-events: none;
}

.landing h1 {
  font-family: "Geist Pixels", var(--font-sans);
  text-shadow: none;
}
</style>
