import { afterEach, describe, expect, it, vi } from "vitest";
import { BEAT_MS, SESSIONS_KEY, STALE_MS, openSession } from "./session";

const stored = () => JSON.parse(localStorage.getItem(SESSIONS_KEY) ?? "{}") as Record<string, number>;

/** Web Locks, as far as sessions use them: a lock is held until its tab "dies". */
const fakeLocks = () => {
  const held = new Map<string, () => void>();
  vi.stubGlobal("navigator", {
    ...navigator,
    locks: {
      query: async () => ({ held: [...held.keys()].map((name) => ({ name })) }),
      request: (name: string, fn: () => Promise<void>) => {
        held.set(name, () => held.delete(name));
        return fn().then(() => void held.delete(name));
      },
    },
  });
  return { kill: (id: string) => held.get(`label-studio-session:${id}`)?.(), held };
};

afterEach(() => {
  vi.useRealTimers();
});

describe("sessions", () => {
  it("starts clean when nothing came before, and leaves nothing behind when closed", async () => {
    const session = await openSession("a", () => 1000);
    expect(session.crashed).toBe(false);
    expect(stored()).toEqual({ a: 1000 });
    session.close();
    expect(stored()).toEqual({});
    expect((await openSession("b")).crashed).toBe(false);
  });

  it("sees that the session before it never closed", async () => {
    const locks = fakeLocks();
    await openSession("a", () => 1000);
    locks.kill("a"); // the tab died: its lock went with it, its entry stayed
    const next = await openSession("b", () => 1500);
    expect(next.crashed).toBe(true);
    // The dead session is cleared away: the one after this starts clean.
    expect(stored()).toEqual({ b: 1500 });
    expect((await openSession("c", () => 1600)).crashed).toBe(false);
  });

  it("does not take another tab that is still open for a crash", async () => {
    fakeLocks();
    await openSession("a", () => 1000);
    const second = await openSession("b", () => 1000 + 10 * STALE_MS);
    expect(second.crashed).toBe(false);
    expect(Object.keys(stored()).sort()).toEqual(["a", "b"]);
  });

  it("lets go of its lock when it closes", async () => {
    const locks = fakeLocks();
    const session = await openSession("a");
    expect(locks.held.size).toBe(1);
    session.close();
    await Promise.resolve();
    await Promise.resolve();
    expect(locks.held.size).toBe(0);
  });

  it("without Web Locks, goes by how long ago a session last showed it was alive", async () => {
    // jsdom has no navigator.locks.
    await openSession("a", () => 1000);
    expect((await openSession("b", () => 1000 + STALE_MS - 1)).crashed).toBe(false);
    localStorage.setItem(SESSIONS_KEY, JSON.stringify({ a: 1000 }));
    expect((await openSession("c", () => 1000 + STALE_MS + 1)).crashed).toBe(true);
  });

  it("keeps showing it is alive", async () => {
    vi.useFakeTimers();
    let now = 1000;
    const session = await openSession("a", () => now);
    now = 5000;
    vi.advanceTimersByTime(BEAT_MS);
    expect(stored()).toEqual({ a: 5000 });
    session.close();
    vi.advanceTimersByTime(BEAT_MS * 2);
    expect(stored()).toEqual({});
  });

  it("survives a list someone else broke", async () => {
    localStorage.setItem(SESSIONS_KEY, "{not json");
    expect((await openSession("a")).crashed).toBe(false);
    localStorage.setItem(SESSIONS_KEY, JSON.stringify({ x: "soon", y: null }));
    expect((await openSession("b", () => 1)).crashed).toBe(false);
  });
});
