import * as THREE from 'three';

/**
 * Keyboard + mouse state with buffered edge presses.
 * Mouse buttons are exposed as pseudo codes 'Mouse0' (left) and 'Mouse2' (right).
 */
export class Input {
  readonly ndc = new THREE.Vector2();
  wheel = 0;
  private lookDX = 0;
  private lookDY = 0;
  private readonly target: HTMLElement;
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
    this.target = target;
    // mouse-look: relative motion while pointer-locked
    document.addEventListener('mousemove', (e) => {
      if (document.pointerLockElement === target) {
        this.lookDX += e.movementX;
        this.lookDY += e.movementY;
      }
    });
    target.addEventListener('pointermove', (e) => {
      const r = target.getBoundingClientRect();
      this.ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    });
    target.addEventListener('pointerdown', (e) => {
      if (e.button <= 2) {
        if (e.button === 1) e.preventDefault(); // no autoscroll on middle-click
        this.press(`Mouse${e.button}`);
        try {
          // capture so a drag off the canvas still delivers pointerup (can throw for inactive pointers)
          if (!this.locked) target.setPointerCapture(e.pointerId);
        } catch {
          /* press already registered; capture is best-effort */
        }
      }
    });
    target.addEventListener('pointerup', (e) => {
      if (e.button <= 2) this.release(`Mouse${e.button}`);
    });
    // while pointer-locked, pointerup can be delivered to the document instead
    document.addEventListener('mouseup', (e) => {
      if (e.button <= 2) this.release(`Mouse${e.button}`);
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

  get locked(): boolean {
    return document.pointerLockElement === this.target;
  }

  /** Capture the cursor for mouse-look (must run inside a user gesture). */
  requestLock(): void {
    if (this.locked) return;
    try {
      const p = this.target.requestPointerLock() as unknown as Promise<void> | undefined;
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch {
      /* pointer lock unavailable (embedded frame etc.) */
    }
  }

  /** Accumulated mouse-look delta in pixels since the last call. */
  takeLook(out: THREE.Vector2): THREE.Vector2 {
    out.set(this.lookDX, this.lookDY);
    this.lookDX = this.lookDY = 0;
    return out;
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
    this.lookDX = this.lookDY = 0;
  }
}
