const WINDOW_MS = 5 * 60 * 1000;
const MAX_PER_USER_IP = 5;
const MAX_PER_IP = 15;

export type RateLimitCheck = { allowed: true } | { allowed: false; retryAfterSeconds: number };

/** Sliding-window login rate limiter: 5/5m per (ip, username) and 15/5m per ip. */
export class LoginRateLimiter {
  private readonly perUserIp = new Map<string, number[]>();
  private readonly perIp = new Map<string, number[]>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  private key(ip: string, username: string): string {
    return `${ip}\0${username.trim().toLowerCase()}`;
  }

  private pruneList(map: Map<string, number[]>, key: string, cutoff: number): number[] {
    const list = map.get(key);
    if (!list) return [];
    const active = list.filter((ts) => ts > cutoff);
    if (active.length) map.set(key, active);
    else map.delete(key);
    return active;
  }

  check(ip: string, username: string): RateLimitCheck {
    const t = this.now();
    const cutoff = t - WINDOW_MS;
    const userList = this.pruneList(this.perUserIp, this.key(ip, username), cutoff);
    const ipList = this.pruneList(this.perIp, ip, cutoff);

    let retryAfterMs = 0;
    if (userList.length >= MAX_PER_USER_IP) {
      const oldest = userList[userList.length - MAX_PER_USER_IP]!;
      retryAfterMs = Math.max(retryAfterMs, oldest + WINDOW_MS - t);
    }
    if (ipList.length >= MAX_PER_IP) {
      const oldest = ipList[ipList.length - MAX_PER_IP]!;
      retryAfterMs = Math.max(retryAfterMs, oldest + WINDOW_MS - t);
    }
    if (retryAfterMs > 0) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
    }
    return { allowed: true };
  }

  recordFailure(ip: string, username: string): void {
    const t = this.now();
    const cutoff = t - WINDOW_MS;
    const userKey = this.key(ip, username);
    const userList = this.pruneList(this.perUserIp, userKey, cutoff);
    userList.push(t);
    this.perUserIp.set(userKey, userList);

    const ipList = this.pruneList(this.perIp, ip, cutoff);
    ipList.push(t);
    this.perIp.set(ip, ipList);
  }

  clear(ip: string, username: string): void {
    this.perUserIp.delete(this.key(ip, username));
  }
}
