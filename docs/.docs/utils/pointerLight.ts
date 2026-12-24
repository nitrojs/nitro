/** A light that hovers over the logo at the pointer and fades in and out. */
export class PointerLight {
  x = 0
  y = 0
  strength = 0
  private target = 0

  get resting(): boolean {
    return this.strength === this.target
  }

  move(x: number, y: number) {
    this.x = x
    this.y = y
    this.target = 1
  }

  release() {
    this.target = 0
  }

  advance(seconds: number) {
    this.strength += (this.target - this.strength) * (1 - Math.exp(-seconds * 7))
    if (Math.abs(this.target - this.strength) < 0.004) {
      this.strength = this.target
    }
  }
}
