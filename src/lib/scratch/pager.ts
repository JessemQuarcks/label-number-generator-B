/**
 * Moving old undo steps out of memory, as Photoshop keeps history on its
 * scratch disk.
 *
 * An undo step is a snapshot of every design. Most of it is shared with the
 * current state (unchanged layers are the same objects), so the only memory a
 * step really holds on its own is the big strings nobody else uses any more:
 * images, pixel layers, masks and fonts that were since replaced or deleted.
 * Those are written to a scratch disk and replaced by a short token; undoing
 * to that step reads them back first.
 *
 * Pure data in, pure data out — no React — so it is unit tested directly.
 */

/** Marks a string that lives on a scratch disk. Starts with NUL, so it can never come from user input. */
export const TOKEN_PREFIX = "\u0000scratch:";
/** Strings shorter than this stay in memory: not worth a disk round trip. */
export const MIN_PAGE_CHARS = 32 * 1024;

export const isToken = (v: unknown): v is string => typeof v === "string" && v.startsWith(TOKEN_PREFIX);
const toToken = (ref: string) => `${TOKEN_PREFIX}${ref}`;
const refOf = (token: string) => token.slice(TOKEN_PREFIX.length);

/** Where paged-out strings go. */
export interface PageStore {
  /** Store a string; the ref to read it back, or null when no scratch disk can take it. */
  put(text: string): Promise<string | null>;
  get(ref: string): Promise<string>;
  delete(ref: string): Promise<void>;
}

const walkStrings = (value: unknown, visit: (s: string) => void): void => {
  if (typeof value === "string") visit(value);
  else if (Array.isArray(value)) for (const v of value) walkStrings(v, visit);
  else if (value && typeof value === "object") for (const v of Object.values(value)) walkStrings(v, visit);
};

/** Every string of at least `min` characters (tokens excluded). */
export const heavyStrings = (value: unknown, min = MIN_PAGE_CHARS, into = new Set<string>()): Set<string> => {
  walkStrings(value, (s) => {
    if (s.length >= min && !isToken(s)) into.add(s);
  });
  return into;
};

/** The refs of every token inside `value`. */
export const tokenRefs = (value: unknown, into = new Set<string>()): Set<string> => {
  walkStrings(value, (s) => {
    if (isToken(s)) into.add(refOf(s));
  });
  return into;
};

export const hasTokens = (value: unknown): boolean => tokenRefs(value).size > 0;

/**
 * Copy `value`, replacing strings for which `swap` returns a string. Objects
 * and arrays with nothing replaced inside are returned as they are, so a paged
 * snapshot still shares everything else with its neighbours.
 */
export const mapStrings = <T>(value: T, swap: (s: string) => string | undefined): T => {
  if (typeof value === "string") return (swap(value) ?? value) as T;
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((v) => {
      const next = mapStrings(v, swap);
      if (next !== v) changed = true;
      return next;
    });
    return (changed ? out : value) as T;
  }
  if (value && typeof value === "object") {
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const next = mapStrings(v, swap);
      if (next !== v) changed = true;
      out[k] = next;
    }
    return (changed ? out : value) as T;
  }
  return value;
};

/**
 * A 53-bit hash (cyrb53) plus the length. Lets two undo steps that hold the
 * same picture share one scratch file without keeping the picture in memory
 * to compare against.
 */
export const fingerprint = (s: string): string => {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}:${s.length}`;
};

/** Read every token in `value` back from the scratch disks. */
export const pageIn = async <T>(value: T, store: PageStore): Promise<T> => {
  const refs = [...tokenRefs(value)];
  if (refs.length === 0) return value;
  const texts = await Promise.all(refs.map((ref) => store.get(ref)));
  const byToken = new Map(refs.map((ref, i) => [toToken(ref), texts[i]]));
  return mapStrings(value, (s) => byToken.get(s));
};

export interface HistoryStacks<S> {
  /** The current state: strings in it are in memory anyway, so they are never paged. */
  live: () => unknown;
  /** Undo and redo stacks, oldest first (the next step to restore is last). */
  stacks: () => S[][];
  /** Swap a snapshot for its paged copy — only if it is still in a stack. */
  replace: (from: S, to: S) => void;
}

export interface HistoryMemory {
  /** Undo/redo steps with data on a scratch disk. */
  pagedSteps: number;
  /** Data the history keeps on scratch disks. */
  pagedChars: number;
  /** Large data held in memory by the history alone (not by the current state). */
  inMemoryChars: number;
}

/**
 * Pages old undo steps out, one pass at a time, and deletes scratch files no
 * step refers to any more.
 */
export class HistoryPager<S extends { designs: unknown }> {
  /** fingerprint → ref, so identical data is written once. */
  private byPrint = new Map<string, string>();
  /** ref → [fingerprint, chars] */
  private refs = new Map<string, [string, number]>();
  private running = false;
  private again = false;

  constructor(private readonly min = MIN_PAGE_CHARS) {}

  /** Characters this pager has on scratch disks right now. */
  pagedChars(): number {
    let n = 0;
    for (const [, chars] of this.refs.values()) n += chars;
    return n;
  }

  memory(h: HistoryStacks<S>): HistoryMemory {
    const live = heavyStrings(h.live(), this.min);
    const own = new Set<string>();
    const refs = new Set<string>();
    let pagedSteps = 0;
    for (const stack of h.stacks()) {
      for (const snap of stack) {
        heavyStrings(snap.designs, this.min, own);
        const stepRefs = tokenRefs(snap.designs);
        if (stepRefs.size > 0) pagedSteps++;
        for (const ref of stepRefs) refs.add(ref);
      }
    }
    let inMemoryChars = 0;
    for (const s of own) if (!live.has(s)) inMemoryChars += s.length;
    let pagedChars = 0;
    for (const ref of refs) pagedChars += this.refs.get(ref)?.[1] ?? 0;
    return { pagedSteps, pagedChars, inMemoryChars };
  }

  /**
   * One pass: page out every step but the `keepRecent` newest on each stack
   * (only when `page` is set — some scratch disk is switched on), then delete
   * unreferenced scratch files. Calls made while a pass runs are folded into
   * one more pass afterwards.
   */
  async run(h: HistoryStacks<S>, store: PageStore, opts: { keepRecent: number; page: boolean }): Promise<void> {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    try {
      do {
        this.again = false;
        if (opts.page) await this.pageOld(h, store, opts.keepRecent);
        await this.collect(h, store);
      } while (this.again);
    } finally {
      this.running = false;
    }
  }

  private async pageOld(h: HistoryStacks<S>, store: PageStore, keepRecent: number) {
    const live = heavyStrings(h.live(), this.min);
    const keep = Math.max(0, Math.floor(keepRecent));
    const candidates = h.stacks().flatMap((stack) => stack.slice(0, Math.max(0, stack.length - keep)));
    // Many steps usually share one picture: fingerprint it once per pass, not once per step.
    const seen = new Map<string, string>();
    for (const snap of candidates) {
      const strings = [...heavyStrings(snap.designs, this.min)].filter((s) => !live.has(s));
      if (strings.length === 0) continue;
      const tokens = new Map<string, string>();
      for (const s of strings) {
        let ref = seen.get(s);
        if (ref) {
          tokens.set(s, toToken(ref));
          continue;
        }
        const print = fingerprint(s);
        ref = this.byPrint.get(print);
        if (!ref) {
          const stored = await store.put(s);
          if (!stored) return; // every scratch disk is full: stop trying this pass
          ref = stored;
          this.byPrint.set(print, ref);
          this.refs.set(ref, [print, s.length]);
        }
        seen.set(s, ref);
        tokens.set(s, toToken(ref));
      }
      h.replace(snap, { ...snap, designs: mapStrings(snap.designs, (s) => tokens.get(s)) });
    }
  }

  /** Delete scratch files that no undo or redo step refers to. */
  private async collect(h: HistoryStacks<S>, store: PageStore) {
    const reachable = new Set<string>();
    for (const stack of h.stacks()) for (const snap of stack) tokenRefs(snap.designs, reachable);
    const dead = [...this.refs.keys()].filter((ref) => !reachable.has(ref));
    for (const ref of dead) {
      const [print] = this.refs.get(ref)!;
      this.refs.delete(ref);
      this.byPrint.delete(print);
    }
    await Promise.all(dead.map((ref) => store.delete(ref).catch(() => undefined)));
  }
}
