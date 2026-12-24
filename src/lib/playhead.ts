/**
 * A tiny external store for the replay clock. Canvas nodes and edges
 * subscribe with useSyncExternalStore and re-render only while a replay runs.
 * Time is in animation ms; Infinity means "not playing, show the final state".
 */
export class Playhead {
  private t = Infinity;
  private raf = 0;
  private startedAt = 0;
  private duration = 0;
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getTime = (): number => this.t;

  get playing(): boolean {
    return Number.isFinite(this.t);
  }

  play(durationMs: number): void {
    this.stop(false);
    if (prefersReducedMotion() || typeof requestAnimationFrame === 'undefined') {
      this.emit();
      return;
    }
    this.duration = durationMs;
    this.startedAt = performance.now();
    this.t = 0;
    this.emit();
    this.raf = requestAnimationFrame(this.tick);
  }

  stop(emit = true): void {
    if (this.raf !== 0 && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.t = Infinity;
    if (emit) this.emit();
  }

  private tick = (now: number): void => {
    const t = now - this.startedAt;
    if (t >= this.duration) {
      this.raf = 0;
      this.t = Infinity;
    } else {
      this.t = t;
      this.raf = requestAnimationFrame(this.tick);
    }
    this.emit();
  };

  private emit(): void {
    for (const l of this.listeners) l();
  }
}

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false;
}
