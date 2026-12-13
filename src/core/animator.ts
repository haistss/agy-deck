export function easeOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - (1 - clamped) ** 3;
}

export function buildAnimationFrames(fromPct: number, toPct: number, steps = 10): number[] {
  const start = Math.max(0, Math.min(100, Math.round(fromPct)));
  const end = Math.max(0, Math.min(100, Math.round(toPct)));
  if (start === end || steps <= 1) return [end];

  const frames: number[] = [];
  for (let i = 1; i <= steps; i++) {
    const val = Math.round(start + (end - start) * easeOutCubic(i / steps));
    if (frames.length === 0 || frames[frames.length - 1] !== val) {
      frames.push(val);
    }
  }
  if (frames[frames.length - 1] !== end) {
    frames.push(end);
  }
  return frames;
}

export class KeyAnimator {
  private lastPct = new Map<string, number>();
  private tokens = new Map<string, number>();

  cancel(keyId: string): void {
    this.tokens.set(keyId, (this.tokens.get(keyId) ?? 0) + 1);
  }

  reset(keyId: string): void {
    this.cancel(keyId);
    this.lastPct.delete(keyId);
  }

  async animateTo(
    keyId: string,
    targetPct: number,
    renderFrame: (pct: number) => Promise<void>,
    options?: { steps?: number; frameDelayMs?: number }
  ): Promise<void> {
    const fromPct = this.lastPct.get(keyId) ?? 0;
    const token = (this.tokens.get(keyId) ?? 0) + 1;
    this.tokens.set(keyId, token);

    const frames = buildAnimationFrames(fromPct, targetPct, options?.steps ?? 10);
    const delayMs = options?.frameDelayMs ?? 38;

    for (let i = 0; i < frames.length; i++) {
      if (this.tokens.get(keyId) !== token) return;
      const pct = frames[i];
      this.lastPct.set(keyId, pct);
      await renderFrame(pct);
      if (i < frames.length - 1) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }
}
