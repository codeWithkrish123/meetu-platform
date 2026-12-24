export class SlidingWindowLimiter {
  private readonly buckets = new Map<string, number[]>();

  allow(
    key: string,
    maxRequests: number,
    windowMs: number,
    nowMs = Date.now(),
  ): boolean {
    const cutoff = nowMs - windowMs;
    const existing = this.buckets.get(key) ?? [];
    const recent = existing.filter((ts) => ts > cutoff);

    if (recent.length >= maxRequests) {
      this.buckets.set(key, recent);
      return false;
    }

    recent.push(nowMs);
    this.buckets.set(key, recent);
    return true;
  }

  clearPrefix(prefix: string): void {
    for (const key of this.buckets.keys()) {
      if (key.startsWith(prefix)) {
        this.buckets.delete(key);
      }
    }
  }
}
