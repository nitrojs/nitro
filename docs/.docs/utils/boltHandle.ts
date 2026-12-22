export interface BoltHandle {
  /** Resolves if the renderer dies; the canvas is unusable from then on. */
  lost?: Promise<unknown>
  setColors: (colors: BoltColors) => void
  /** In -1..1 across the canvas, y up; `undefined` once the pointer is gone. */
  setPointer?: (position?: [number, number]) => void
  play: () => void
  pause: () => void
  dispose: () => void
}

export interface BoltColors {
  ink: string
  accent: string
}
