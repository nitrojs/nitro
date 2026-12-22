import { REST } from '../shaders/bolt.gen'

/** Half the width of the scene, as in `bolt-scene.wgsl`. */
export const SCENE_EXTENT = 1.55

const TURN = Math.PI * 2
const STIFFNESS = 9

export interface BoltPose {
  /** Yaw and pitch, in radians. */
  angle: [number, number]
  /** In scene units, y up. */
  pointer: [number, number]
  /** Strength of the light around the pointer, 0 to 1. */
  hover: number
}

export interface BoltRenderer {
  /** Resolves if the renderer dies; the canvas is unusable from then on. */
  lost?: Promise<unknown>
  render: (pose: BoltPose) => void
  setInk: (ink: string) => void
  dispose: () => void
}

export function restPose(): BoltPose {
  return { angle: [...REST], pointer: [0, 0], hover: 0 }
}

/**
 * Turns the bolt towards the mouse, and spins it when dragged by mouse or touch.
 * It springs back to its front once released. Touches count on the whole section,
 * since on small screens the bolt sits behind the text.
 * Nothing moves on its own: frames are only requested until the pose settles.
 */
export function trackMotion(element: HTMLElement, onPose: (pose: BoltPose) => void): () => void {
  const pose = restPose()
  const lean: [number, number] = [0, 0]
  const leanTarget: [number, number] = [0, 0]
  const pointerTarget: [number, number] = [0, 0]
  let hovering = false
  let spin = 0
  let velocity = 0
  /** The whole turn `spin` comes to rest on. */
  let settle = 0
  let drag: { id: number, x: number, time: number } | undefined
  let request = 0
  let last = 0

  function tick(now: number) {
    const step = Math.min((now - last) / 1000, 0.05)
    last = now
    const ease = 1 - Math.exp(-step * 8)
    let moving = !!drag

    const approach = (from: number, to: number) => {
      const next = from + (to - from) * ease
      if (Math.abs(to - next) < 0.001) {
        return to
      }
      moving = true
      return next
    }

    if (!drag) {
      // Critically damped, so it keeps the throw and comes to rest face-on.
      velocity += (STIFFNESS * (settle - spin) - 2 * Math.sqrt(STIFFNESS) * velocity) * step
      spin += velocity * step
      if (Math.abs(settle - spin) < 0.002 && Math.abs(velocity) < 0.02) {
        spin = settle = velocity = 0
      } else {
        moving = true
      }
    }
    for (const axis of [0, 1] as const) {
      lean[axis] = approach(lean[axis], leanTarget[axis])
      pose.pointer[axis] = approach(pose.pointer[axis], pointerTarget[axis])
    }
    pose.hover = approach(pose.hover, hovering ? 1 : 0)
    pose.angle = [REST[0] + lean[0] + spin, REST[1] + lean[1]]
    onPose(pose)

    request = moving ? requestAnimationFrame(tick) : 0
  }

  function wake() {
    if (!request) {
      last = performance.now()
      request = requestAnimationFrame(tick)
    }
  }

  function point(event: PointerEvent) {
    const { left, top, width, height } = element.getBoundingClientRect()
    const x = ((event.clientX - left) / width) * 2 - 1
    const y = 1 - ((event.clientY - top) / height) * 2
    pointerTarget[0] = x * SCENE_EXTENT
    pointerTarget[1] = y * SCENE_EXTENT
    if (!hovering) {
      // Fade the light in where the pointer is instead of sweeping it over.
      pose.pointer = [...pointerTarget]
    }
    hovering = true
    if (event.pointerType === 'mouse') {
      leanTarget[0] = -0.55 * clamp(x)
      leanTarget[1] = 0.3 * clamp(y)
    }
    wake()
  }

  function release() {
    hovering = false
    leanTarget[0] = leanTarget[1] = 0
    wake()
  }

  function onDown(event: PointerEvent) {
    const onBolt = element.contains(event.target as Node)
    if (drag || event.button !== 0 || (event.pointerType === 'mouse' && !onBolt)) {
      return
    }
    drag = { id: event.pointerId, x: event.clientX, time: event.timeStamp }
    velocity = 0
    if (event.pointerType === 'mouse') {
      element.setPointerCapture(event.pointerId)
    }
    point(event)
  }

  function onMove(event: PointerEvent) {
    if (drag?.id === event.pointerId) {
      // A drag across the whole element is half a turn.
      const delta = -((event.clientX - drag.x) / element.clientWidth) * Math.PI
      const elapsed = Math.max(event.timeStamp - drag.time, 1) / 1000
      spin += delta
      velocity = velocity * 0.6 + clamp(delta / elapsed / 12) * 12 * 0.4
      drag.x = event.clientX
      drag.time = event.timeStamp
      point(event)
    } else if (event.pointerType === 'mouse' && !drag) {
      point(event)
    }
  }

  function onUp(event: PointerEvent) {
    if (drag?.id !== event.pointerId) {
      return
    }
    // Held still before letting go: no throw.
    if (event.timeStamp - drag.time > 80) {
      velocity = 0
    }
    drag = undefined
    settle = Math.round((spin + velocity / 2) / TURN) * TURN
    if (event.pointerType === 'mouse') {
      wake()
    } else {
      release()
    }
  }

  const controller = new AbortController()
  const options = { signal: controller.signal, passive: true }
  const section = element.closest('section') ?? element
  section.addEventListener('pointerdown', onDown, options)
  window.addEventListener('pointermove', onMove, options)
  window.addEventListener('pointerup', onUp, options)
  window.addEventListener('pointercancel', onUp, options)
  document.documentElement.addEventListener('pointerleave', (event) => {
    if (event.pointerType === 'mouse' && !drag) {
      release()
    }
  }, options)

  // Also delivers the first frame, and redraws when the canvas changes size.
  const resize = new ResizeObserver(wake)
  resize.observe(element)

  return () => {
    controller.abort()
    resize.disconnect()
    cancelAnimationFrame(request)
  }
}

function clamp(value: number) {
  return Math.min(Math.max(value, -1), 1)
}
