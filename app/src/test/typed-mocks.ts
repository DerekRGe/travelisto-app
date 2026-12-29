/**
 * Types for `vi.mock` factories of the three modules whose hooks nearly every component test fakes (docs/development/testing.md,
 * "Mocks have the real type"). A factory returns its object `satisfies` one of these, so renaming or retyping a field the app
 * reads breaks the tests that pretend it, at typecheck, instead of leaving them passing against a shape that no longer exists:
 *
 *   vi.mock("@/lib/people", () => ({ usePeople: () => ({ isTraveler: true, readOnly: false }) } satisfies PeopleMock));
 *
 * A mock names only the exports it needs (`Partial`), and a hook returns only the fields the test reads (`DeepPartial`). Types
 * only, so a hoisted factory can use them with nothing to import at run time.
 */
export type DeepPartial<T> = T extends (...args: infer A) => infer R
  ? { bivariant(...args: A): DeepPartial<R> }["bivariant"] // a fake may take a narrower argument than the real function: only what it returns and which fields exist are checked
  : T extends Promise<infer P>
    ? Promise<DeepPartial<P>>
    : T extends ReadonlyMap<infer K, infer V>
    ? ReadonlyMap<K, DeepPartial<V>>
    : T extends readonly (infer U)[]
      ? readonly DeepPartial<U>[]
      : T extends object
        ? { [K in keyof T]?: DeepPartial<T[K]> }
        : T;

/** A module's exports, each optional and each a `DeepPartial` of its real type: a hook returns only the fields the test reads. */
export type ModuleMock<M> = { [K in keyof M]?: DeepPartial<M[K]> };

export type PeopleMock = ModuleMock<typeof import("@/lib/people")>;
export type ContentMock = ModuleMock<typeof import("@/lib/content")>;
export type ItemsMock = ModuleMock<typeof import("@/lib/items")>;

/**
 * What a mocked hook returns, for an object literal a factory builds inline: TypeScript does not check the keys of an object returned
 * from an arrow function, so the factory writes `usePeople: () => ({ ... } satisfies PeopleData)`.
 */
export type ContentResult = DeepPartial<ReturnType<typeof import("@/lib/content").useContent>>;
export type PagesResult = DeepPartial<ReturnType<typeof import("@/lib/content").usePages>>;
export type PageResult = DeepPartial<ReturnType<typeof import("@/lib/content").usePage>>;

/** What a test keeps in a variable to return from a mocked hook: only the parts it reads, with the real field names and types. */
export type ContentData = DeepPartial<import("@/shared/schema").ContentBundle>;
export type PeopleData = DeepPartial<import("@/lib/people").PeopleApi>;
export type IndexedItemData = DeepPartial<import("@/lib/items").IndexedItem>;
export type BookingsData = ReturnType<NonNullable<PeopleData["bookingsFor"]>>;
export type CitiesData = DeepPartial<ReturnType<typeof import("@/lib/items").useCities>>;
export type ItemIndexData = DeepPartial<ReturnType<typeof import("@/lib/items").useItemIndex>>;
