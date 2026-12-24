import { createApp, h, onMounted } from 'vue'
import CubeField from '../components/CubeField.vue'

const LOGO = 'header a[href="/"] > [role="img"]'

let assembled = false

/**
 * The header is not part of this theme and shows a plain picture (see
 * `cubes.css`). Real cubes are laid over it to assemble it, then hand back to
 * the picture. The header survives navigation, so that does not cut them short.
 *
 * Call this from every layout, with `data-assembles-logo` on its root: the logo
 * assembles on page load, not again on each page after it.
 */
export function useAssemblingLogo() {
  onMounted(() => {
    const logo = document.querySelector(LOGO)
    if (logo && !assembled) {
      assemble(logo)
    }
    assembled = true
    document.documentElement.dataset.logoAssembled = ''
  })
}

/** On the landing page the hero assembles; the header logo waits for the next page. */
export function useWaitingLogo() {
  onMounted(() => {
    assembled = false
  })
}

function assemble(logo: Element) {
  if (
    logo.querySelector('.header-cubes') ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return
  }
  const host = document.createElement('span')
  host.className = 'header-cubes'
  logo.append(host)

  const app = createApp(() =>
    h(CubeField, {
      mini: true,
      onRest() {
        app.unmount()
        host.remove()
      },
    })
  )
  app.mount(host)
}
