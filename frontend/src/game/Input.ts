import * as THREE from 'three';

/**
 * Keyboard + mouse state with buffered edge presses.
 * Mouse buttons are exposed as pseudo codes 'Mouse0' (left) and 'Mouse2' (right).
 */
export class Input {
  readonly ndc = new THREE.Vector2();
  wheel = 0;
  private readonly down = new Set<string>();
  private readonly pressAt = new Map<string, number>();
  private readonly releaseAt = new Map<string, number>();

  constructor(target: HTMLElement) {
    const block = new Set(['Space', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
    window.addEventListener('keydown', (e) => {
      if (block.has(e.code)) e.preventDefault();
      if (e.repeat) return;
      this.press(e.code);
    });
    window.addEventListener('keyup', (e) => this.release(e.code));
    window.addEventListener('blur', () => {
      for (const c of this.down) this.release(c);
    });
    target.addEventListener('pointermove', (e) => {
      const r = target.getBoundingClientRect();
      this.ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    });
    target.addEventListener('pointerdown', (e) => {
      if (e.button === 0 || e.button === 2) {
        target.setPointerCapture(e.pointerId);
        this.press(`Mouse${e.button}`);
      }
    });
    target.addEventListener('pointerup', (e) => {
      if (e.button === 0 || e.button === 2) this.release(`Mouse${e.button}`);
    });
    target.addEventListener('contextmenu', (e) => e.preventDefault());
    target.addEventListener(
      'wheel',
      (e) => {
        this.wheel += Math.sign(e.deltaY);
        e.preventDefault();
      },
      { passive: false },
    );
  }

  private press(code: string): void {
    if (this.down.has(code)) return;
    this.down.add(code);
    this.pressAt.set(code, performance.now());
  }

  private release(code: string): void {
    if (!this.down.delete(code)) return;
    this.releaseAt.set(code, performance.now());
  }

  isDown(code: string): boolean {
    return this.down.has(code);
  }

  anyDown(...codes: string[]): boolean {
    for (const c of codes) if (this.down.has(c)) return true;
    return false;
  }

  /** True if `code` was pressed within the last `bufferSec` seconds and not yet consumed. */
  consume(code: string, bufferSec = 0.12): boolean {
    const t = this.pressAt.get(code);
    if (t === undefined) return false;
    if (performance.now() - t > bufferSec * 1000) {
      this.pressAt.delete(code);
      return false;
    }
    this.pressAt.delete(code);
    return true;
  }

  /** Non-destructive check for a buffered press. */
  peek(code: string, bufferSec = 0.12): boolean {
    const t = this.pressAt.get(code);
    return t !== undefined && performance.now() - t <= bufferSec * 1000;
  }

  consumeAny(codes: string[], bufferSec = 0.12): boolean {
    let hit = false;
    for (const c of codes) if (this.consume(c, bufferSec)) hit = true;
    return hit;
  }

  takeWheel(): number {
    const w = this.wheel;
    this.wheel = 0;
    return w;
  }

  /** Milliseconds timestamp of the last press of `code` (or -Infinity). */
  lastPress(code: string): number {
    return this.pressAt.get(code) ?? -Infinity;
  }

  clearBuffers(): void {
    this.pressAt.clear();
    this.releaseAt.clear();
    this.wheel = 0;
  }
}
