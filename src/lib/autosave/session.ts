/**
 * Telling a session that ended properly from one that did not.
 *
 * Every editor tab writes itself into a small list in localStorage when it
 * starts and takes itself out when the page is closed or reloaded. A crash,
 * a killed browser or a power cut never gets to take it out — so an entry
 * whose tab is no longer running is a session that ended badly.
 *
 * "No longer running" is asked of the browser where it can answer: each tab
 * holds a Web Lock for as long as it lives, and the browser lets go of it
 * the instant the tab dies. Where there are no Web Locks, an entry that has
 * not been refreshed for a while is taken as dead.
 */
export const SESSIONS_KEY = "label-number-generator:sessions:v1";
/** How often a running session refreshes its entry. */
export const BEAT_MS = 15_000;
/** Without Web Locks: an entry this old belongs to a session that is gone. */
export const STALE_MS = 3 * BEAT_MS;

const lockName = (id: string) => `label-studio-session:${id}`;

type Sessions = Record<string, number>;

const read = (): Sessions => {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SESSIONS_KEY) ?? "{}");
    const out: Sessions = {};
    if (parsed && typeof parsed === "object") {
      for (const [id, at] of Object.entries(parsed)) if (typeof at === "number") out[id] = at;
    }
    return out;
  } catch {
    return {};
  }
};

const write = (sessions: Sessions) => {
  try {
    localStorage.setItem(SESSIONS_KEY, JSON.stringify(sessions));
  } catch {
    // Storage blocked: every start then looks clean, which is the safe way to be wrong.
  }
};

/** The ids of sessions whose tab is running right now, or null when the browser cannot say. */
const running = async (): Promise<Set<string> | null> => {
  try {
    const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
    if (!locks?.query) return null;
    const { held = [] } = await locks.query();
    const prefix = lockName("");
    return new Set(held.map((l) => l.name ?? "").filter((n) => n.startsWith(prefix)).map((n) => n.slice(prefix.length)));
  } catch {
    return null;
  }
};

export interface Session {
  id: string;
  /** A session before this one ended without closing: a crash, a kill, a power cut. */
  crashed: boolean;
  /** This session is ending properly. */
  close: () => void;
}

/** Start this tab's session, and find out how the ones before it ended. */
export const openSession = async (id: string, now: () => number = Date.now): Promise<Session> => {
  const alive = await running();
  const sessions = read();
  let crashed = false;
  for (const [other, at] of Object.entries(sessions)) {
    if (other === id) continue;
    const dead = alive ? !alive.has(other) : now() - at > STALE_MS;
    if (!dead) continue;
    crashed = true;
    delete sessions[other];
  }
  sessions[id] = now();
  write(sessions);

  // Held until the tab goes away, however it goes.
  let release: (() => void) | null = null;
  try {
    void navigator.locks?.request(lockName(id), () => new Promise<void>((resolve) => (release = resolve)))?.catch(() => undefined);
  } catch {
    // No Web Locks: the heartbeat below is what others go by.
  }
  const beat = window.setInterval(() => {
    const all = read();
    all[id] = now();
    write(all);
  }, BEAT_MS);

  return {
    id,
    crashed,
    close: () => {
      window.clearInterval(beat);
      const all = read();
      delete all[id];
      write(all);
      release?.();
    },
  };
};
