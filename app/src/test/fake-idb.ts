/**
 * A small working IndexedDB for tests (jsdom has none): versions and upgrades, object stores with a keyPath,
 * get/getAll/put/delete, cursors, and transactions that finish after their last request.
 * Requests answer in a macrotask, so awaited code interleaves the way it does in a browser.
 */
type Row = Record<string, unknown>;
interface Db {
  version: number;
  stores: Map<string, { keyPath: string; rows: Map<IDBValidKey, Row> }>;
}
const dbs = new Map<string, Db>();

class Tx {
  oncomplete: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  error: Error | null = null;
  pending = 0;
  done = false;
  constructor(readonly db: Db) {
    setTimeout(() => this.settle(), 0);
  }
  settle() {
    if (this.pending === 0 && !this.done) {
      this.done = true;
      this.oncomplete?.();
    }
  }
  objectStore(name: string) {
    const store = this.db.stores.get(name);
    if (!store) throw new Error(`no store ${name}`);
    return new Store(this, store);
  }
}

class Req {
  result: unknown;
  error: Error | null = null;
  onsuccess: ((e: unknown) => void) | null = null;
  onerror: (() => void) | null = null;
}

class Store {
  constructor(
    readonly tx: Tx,
    readonly store: { keyPath: string; rows: Map<IDBValidKey, Row> },
  ) {}
  private request(value: () => unknown, then?: (r: Req) => void) {
    const r = new Req();
    this.tx.pending++;
    setTimeout(() => {
      r.result = value();
      r.onsuccess?.({ target: r });
      then?.(r);
      this.tx.pending--;
      setTimeout(() => this.tx.settle(), 0);
    }, 0);
    return r;
  }
  get(key: IDBValidKey) {
    return this.request(() => this.store.rows.get(key));
  }
  getAll() {
    return this.request(() => [...this.store.rows.values()]);
  }
  put(v: Row) {
    return this.request(() => {
      this.store.rows.set(v[this.store.keyPath] as IDBValidKey, v);
      return v[this.store.keyPath];
    });
  }
  delete(key: IDBValidKey) {
    return this.request(() => void this.store.rows.delete(key));
  }
  openCursor() {
    const keys = [...this.store.rows.keys()];
    let i = 0;
    const req = new Req();
    const step = () => {
      this.tx.pending++;
      setTimeout(() => {
        const key = keys[i++];
        req.result =
          key === undefined
            ? null
            : {
                value: this.store.rows.get(key),
                update: (v: Row) => this.store.rows.set(key, v),
                delete: () => this.store.rows.delete(key),
                continue: step,
              };
        req.onsuccess?.({ target: req });
        this.tx.pending--;
        setTimeout(() => this.tx.settle(), 0);
      }, 0);
    };
    step();
    return req;
  }
}

function connection(db: Db, upgradeTx?: Tx) {
  return {
    objectStoreNames: { contains: (n: string) => db.stores.has(n) },
    createObjectStore(name: string, opts: { keyPath?: string } = {}) {
      const store = { keyPath: opts.keyPath ?? "key", rows: new Map() };
      db.stores.set(name, store);
      return new Store(upgradeTx as Tx, store);
    },
    transaction: () => new Tx(db),
    close() {},
  };
}

export const fakeIdb = {
  open(name: string, version: number) {
    const req = new Req() as Req & { transaction: Tx | null; onupgradeneeded: ((e: { oldVersion: number }) => void) | null };
    req.onupgradeneeded = null;
    req.transaction = null;
    setTimeout(() => {
      let db = dbs.get(name);
      const oldVersion = db?.version ?? 0;
      if (!db) dbs.set(name, (db = { version: 0, stores: new Map() }));
      const finish = () => {
        req.result = connection(db as Db);
        req.onsuccess?.({ target: req });
      };
      if (version > oldVersion) {
        const tx = new Tx(db);
        req.transaction = tx;
        req.result = connection(db, tx);
        db.version = version;
        tx.oncomplete = finish;
        req.onupgradeneeded?.({ oldVersion });
      } else finish();
    }, 0);
    return req;
  },
};

/** Test helpers: wipe everything, or read the rows of one store. */
export const resetFakeIdb = () => dbs.clear();
export const idbRows = <T = Row>(name: string, store: string) => [...(dbs.get(name)?.stores.get(store)?.rows.values() ?? [])] as T[];
export function installFakeIdb() {
  Object.defineProperty(globalThis, "indexedDB", { value: fakeIdb, configurable: true, writable: true });
  resetFakeIdb();
}
