// Abuse protection: in-memory counters per key (client IP, pseudo, or "global"), reset after a fixed window.
// Memory stays bounded: expired keys are pruned, and past maxKeys the counters start over.

export interface Limits {
  // Failed logins before the IP is refused for FAILED_LOGIN_WINDOW_MS
  failedLoginsPerIp: number;
  // Failed logins before the pseudo is refused for FAILED_LOGIN_WINDOW_MS (slow guessing from many IPs)
  failedLoginsPerPseudo: number;
  // Sign-up attempts per IP per SIGN_UP_WINDOW_MS (successful or not: also limits invite-code guessing)
  signUpsPerIp: number;
  // Password hashes (scrypt) per minute for the whole server, so it never queues more than it can do
  passwordChecksPerMinute: number;
  // Any API request, per IP per minute
  apiRequestsPerIpPerMinute: number;
}

export const DEFAULT_LIMITS: Limits = {
  failedLoginsPerIp: 10,
  failedLoginsPerPseudo: 10,
  signUpsPerIp: 10,
  passwordChecksPerMinute: 60,
  apiRequestsPerIpPerMinute: 300,
};

export const MINUTE_MS = 60 * 1000;
export const FAILED_LOGIN_WINDOW_MS = 15 * MINUTE_MS;
export const SIGN_UP_WINDOW_MS = 60 * MINUTE_MS;

interface Counter {
  count: number;
  resetAt: number;
}

export class RateLimiter {
  private readonly counters = new Map<string, Counter>();

  public constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly clock: () => number,
    private readonly maxKeys = 10_000
  ) {}

  public isBlocked(key: string): boolean {
    const counter = this.current(key);
    return counter !== undefined && counter.count >= this.max;
  }

  public record(key: string): void {
    let counter = this.current(key);
    if (!counter) {
      if (this.counters.size >= this.maxKeys) this.prune();
      counter = { count: 0, resetAt: this.clock() + this.windowMs };
      this.counters.set(key, counter);
    }
    counter.count++;
  }

  // Counts one hit and says whether it is still within the limit
  public take(key: string): boolean {
    if (this.isBlocked(key)) return false;
    this.record(key);
    return true;
  }

  public reset(key: string): void {
    this.counters.delete(key);
  }

  private current(key: string): Counter | undefined {
    const counter = this.counters.get(key);
    if (counter && counter.resetAt <= this.clock()) {
      this.counters.delete(key);
      return undefined;
    }
    return counter;
  }

  private prune(): void {
    const now = this.clock();
    for (const [key, counter] of this.counters) if (counter.resetAt <= now) this.counters.delete(key);
    if (this.counters.size >= this.maxKeys) this.counters.clear();
  }
}

// Behind Tailscale Funnel every request comes from the tailscale container: the visitor's IP is in a header
// added by the proxy. The proxy appends it at the end, so the last value is the one a client cannot forge.
export function clientIp(
  request: { headers: { [name: string]: string | Array<string> | undefined }; socket: { remoteAddress?: string } },
  header?: string
): string {
  if (header) {
    const value = request.headers[header.toLowerCase()];
    const last = Array.isArray(value) ? value[value.length - 1] : value;
    const parts = (last ?? "")
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part !== "");
    if (parts.length > 0) return parts[parts.length - 1];
  }
  return request.socket.remoteAddress ?? "unknown";
}
