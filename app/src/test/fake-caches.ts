/**
 * An in-memory Cache Storage for tests (jsdom has none): `installFakeCaches()` puts it on `globalThis.caches`.
 * Keys are absolute URLs, as in a browser (a relative URL resolves against the page's origin).
 */
const keyOf = (req: RequestInfo | URL) => new URL(typeof req === "string" ? req : req instanceof URL ? req.href : req.url, window.location.origin).href;

export class FakeCache {
  readonly entries = new Map<string, Response>();
  /** Test hook: runs before each write lands; a slow write awaits here, a failed one (quota) throws. */
  onPut?: (url: string) => Promise<void> | void;
  async put(req: RequestInfo | URL, res: Response) {
    await this.onPut?.(keyOf(req));
    this.entries.set(keyOf(req), res.clone());
  }
  async match(req: RequestInfo | URL, _opts?: CacheQueryOptions) {
    return this.entries.get(keyOf(req))?.clone();
  }
  async delete(req: RequestInfo | URL) {
    return this.entries.delete(keyOf(req));
  }
  async keys() {
    return [...this.entries.keys()].map((u) => new Request(u));
  }
}

export class FakeCacheStorage {
  readonly stores = new Map<string, FakeCache>();
  /** Test hook given to every cache opened from now on (see FakeCache.onPut). */
  onPut?: (url: string) => Promise<void> | void;
  async open(name: string) {
    let c = this.stores.get(name);
    if (!c) {
      this.stores.set(name, (c = new FakeCache()));
      c.onPut = (u) => this.onPut?.(u);
    }
    return c;
  }
  async has(name: string) {
    return this.stores.has(name);
  }
  async delete(name: string) {
    return this.stores.delete(name);
  }
  async keys() {
    return [...this.stores.keys()];
  }
  async match(req: RequestInfo | URL) {
    for (const c of this.stores.values()) {
      const r = await c.match(req);
      if (r) return r;
    }
    return undefined;
  }
  /** Test helper: the URLs held in one cache. */
  urls(name: string) {
    return [...(this.stores.get(name)?.entries.keys() ?? [])];
  }
}

export function installFakeCaches(): FakeCacheStorage {
  const fake = new FakeCacheStorage();
  Object.defineProperty(globalThis, "caches", { value: fake, configurable: true, writable: true });
  return fake;
}
