import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { ScratchPrefs } from "../workspace";
import type { DiskBackend, ServerDisks } from "./store";
import { BROWSER_DISK, BrowserDisk, ScratchStore, ServerDisk, ServerScratchApi } from "./store";

const GB = 1024 ** 3;

/** One row of the scratch-disk list. */
export interface DiskView {
  id: string;
  kind: "browser" | "server";
  label: string;
  /** The folder scratch files go in (server disks). */
  path: string | null;
  total: number | null;
  free: number | null;
  /** Can be switched on right now. */
  available: boolean;
  /** Why not, when it can't. */
  reason: string | null;
  enabled: boolean;
  /** Position among the switched-on disks (0 = filled first). */
  order: number | null;
  /** What this tab keeps there. */
  used: number;
  full: boolean;
  custom: boolean;
}

/**
 * Keeps the scratch store, the browser disk and the AI server's scratch
 * configuration in step with the user's settings, and lists the disks for
 * the Memory dialog.
 */
export const useScratch = (store: ScratchStore, prefs: ScratchPrefs, aiOnline: boolean, endpoint: string) => {
  const api = useMemo(() => new ServerScratchApi(endpoint), [endpoint]);
  const reserveBytes = Math.round(prefs.reserveGb * GB);
  const reserveRef = useRef(reserveBytes);
  reserveRef.current = reserveBytes;

  const browser = useMemo(
    () => (BrowserDisk.available() ? new BrowserDisk(store.session, () => reserveRef.current) : null),
    [store]
  );
  useEffect(() => {
    if (!browser) return;
    // A page kept in the back/forward cache comes back to life: keep its data then.
    const close = (e: PageTransitionEvent) => {
      if (!e.persisted) void browser.close();
    };
    window.addEventListener("pagehide", close);
    return () => window.removeEventListener("pagehide", close);
  }, [browser]);

  const [serverDisks, setServerDisks] = useState<ServerDisks | null>(null);
  const [browserSpace, setBrowserSpace] = useState<{ total: number; free: number } | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [nonce, setNonce] = useState(0);

  // Re-render when the store's usage or disk problems change.
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => store.subscribe(bump), [store]);

  const disksKey = prefs.disks.join("\n");
  const customKey = prefs.custom.join("\n");
  useEffect(() => {
    let cancelled = false;
    const disks = disksKey ? disksKey.split("\n") : [];
    const custom = customKey ? customKey.split("\n") : [];
    const apply = (server: ServerDisks | null) => {
      const onServer = new Set(server?.disks.filter((d) => d.enabled).map((d) => d.id) ?? []);
      const backends: DiskBackend[] = [...(browser ? [browser] : []), ...[...onServer].map((id) => new ServerDisk(id, api))];
      store.configure(
        disks.filter((id) => (id === BROWSER_DISK ? !!browser : onServer.has(id))),
        backends,
        prefs.keepRecent
      );
    };
    void BrowserDisk.space().then((s) => !cancelled && setBrowserSpace(s));
    if (!aiOnline) {
      setServerDisks(null);
      setSyncError(null);
      apply(null);
      return;
    }
    setBusy(true);
    (async () => {
      try {
        const listed = await api.disks();
        const known = new Set([...listed.disks.map((d) => d.id), ...custom]);
        const result = await api.configure({
          enabled: disks.filter((id) => id !== BROWSER_DISK && known.has(id)),
          custom,
          reserveBytes,
        });
        if (cancelled) return;
        setServerDisks(result);
        setSyncError(null);
        apply(result);
      } catch (e) {
        if (cancelled) return;
        setSyncError(e instanceof Error ? e.message : "The AI server refused the scratch-disk settings.");
        // Keep using whatever the server still has switched on.
        const current = await api.disks().catch(() => null);
        if (cancelled) return;
        setServerDisks(current);
        apply(current);
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [aiOnline, api, browser, store, disksKey, customKey, reserveBytes, prefs.keepRecent, nonce]);

  /** Re-read free space everywhere and give disks marked full another chance. */
  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  // A write to a server disk failed for some other reason than space — most
  // often the server restarted and forgot its settings. Push them again, at
  // most once a minute; writes go to the next disk meanwhile.
  const lastResync = useRef(0);
  const serverFailing = aiOnline && store.active().some((id) => id !== BROWSER_DISK && store.problem(id) === "error");
  useEffect(() => {
    if (!serverFailing || Date.now() - lastResync.current < 60_000) return;
    lastResync.current = Date.now();
    refresh();
  }, [serverFailing, refresh]);

  /** Check a folder on the AI server's computer can hold scratch files, before adding it. */
  const checkFolder = useCallback(
    async (path: string): Promise<string | null> => {
      try {
        const enabled = (serverDisks?.disks ?? []).filter((d) => d.enabled).map((d) => d.id);
        const result = await api.configure({
          enabled: [...enabled, path],
          custom: [...prefs.custom, path],
          reserveBytes,
        });
        setServerDisks(result);
        return null;
      } catch (e) {
        return e instanceof Error ? e.message : "The AI server could not use that folder.";
      }
    },
    [api, prefs.custom, reserveBytes, serverDisks]
  );

  // Cheap, and it must follow the store's usage, so it is worked out every render.
  const usage = store.usage();
  const views = ((): DiskView[] => {
    const rows: DiskView[] = [];
    const order = (id: string) => (prefs.disks.includes(id) ? prefs.disks.indexOf(id) : null);
    const browserFull =
      store.problem(BROWSER_DISK) === "full" ||
      (!!browserSpace && browserSpace.free < Math.min(reserveBytes, browserSpace.total / 10));
    rows.push({
      id: BROWSER_DISK,
      kind: "browser",
      label: "Browser storage",
      path: null,
      total: browserSpace?.total ?? null,
      free: browserSpace?.free ?? null,
      available: !!browser,
      reason: !browser
        ? "This browser does not offer storage for scratch files."
        : store.problem(BROWSER_DISK) === "error"
          ? "The last write failed; the next disk took it."
          : null,
      enabled: prefs.disks.includes(BROWSER_DISK),
      order: order(BROWSER_DISK),
      used: usage[BROWSER_DISK] ?? 0,
      full: browserFull,
      custom: false,
    });
    for (const d of serverDisks?.disks ?? []) {
      rows.push({
        id: d.id,
        kind: "server",
        label: d.custom ? d.path : d.home ? `${d.mount} — home folder drive` : d.mount,
        path: d.path,
        total: d.total,
        free: d.free,
        available: d.writable,
        reason: !d.writable
          ? "You don't have permission to write there."
          : store.problem(d.id) === "error"
            ? "The last write failed; the next disk took it. Press Refresh to try again."
            : null,
        enabled: prefs.disks.includes(d.id),
        order: order(d.id),
        used: usage[d.id] ?? 0,
        full: d.full || store.problem(d.id) === "full",
        custom: d.custom,
      });
    }
    // Switched on but not there right now: the server is off, or the drive is gone.
    for (const id of [...prefs.disks, ...prefs.custom]) {
      if (rows.some((r) => r.id === id)) continue;
      rows.push({
        id,
        kind: "server",
        label: id,
        path: id,
        total: null,
        free: null,
        available: false,
        reason: aiOnline
          ? "Not found — the drive may be disconnected."
          : "Start the AI server to use drives on this computer.",
        enabled: prefs.disks.includes(id),
        order: order(id),
        used: usage[id] ?? 0,
        full: false,
        custom: prefs.custom.includes(id),
      });
    }
    return rows.sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9));
  })();

  return { api, views, syncError, busy, refresh, checkFolder };
};

export type ScratchApi = ReturnType<typeof useScratch>;
