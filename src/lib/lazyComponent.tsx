import { lazy, Suspense, useState } from "react";
import type { ComponentType, ReactNode } from "react";

/**
 * Code the editor doesn't need to start: the big dialogs (Camera Raw, the
 * galleries, Layer Style…) live in files of their own, fetched the first time
 * one opens — or just after startup, while the browser is idle, so that the
 * first opening is usually instant and still works if the connection drops.
 */

type Loader<P> = () => Promise<ComponentType<P>>;

/** Every lazy component's loader, for `preloadLazyComponents`. */
const loaders = new Set<() => Promise<unknown>>();

export type LazyComponent<P> = ComponentType<P> & {
  /** Fetch the component's code now. Resolves once it can render without waiting. */
  preload: () => Promise<void>;
};

/**
 * A component whose code loads on demand. Until it has loaded it renders
 * `fallback` (nothing, by default); once loaded — by a first render or by
 * `preload` — it renders straight away, exactly as if imported normally.
 */
export function lazyComponent<P extends object>(load: Loader<P>, fallback: ReactNode = null): LazyComponent<P> {
  let loaded: ComponentType<P> | null = null;
  let pending: Promise<ComponentType<P>> | null = null;
  const fetch = () => {
    pending ??= load().then(
      (component) => (loaded = component),
      (error) => {
        // A failed download (offline) may succeed next time.
        pending = null;
        throw error;
      }
    );
    return pending;
  };
  const Deferred = lazy(() => fetch().then((component) => ({ default: component }))) as unknown as ComponentType<P>;
  const Wrapper = (props: P) => {
    // Each instance keeps rendering the way it started. Switching an open
    // dialog from the deferred component to the loaded one — when its code
    // arrives mid-life — would mount a different element in its place and
    // drop everything typed into it.
    const [direct] = useState(() => loaded !== null);
    const Loaded = loaded;
    if (direct && Loaded) return <Loaded {...props} />;
    return (
      <Suspense fallback={fallback}>
        <Deferred {...props} />
      </Suspense>
    );
  };
  const preload = () => fetch().then(() => undefined);
  loaders.add(preload);
  return Object.assign(Wrapper, { preload });
}

/** Load every lazy component, one after another. Failures are left for the first real use to retry. */
export const preloadLazyComponents = async (): Promise<void> => {
  for (const load of [...loaders]) {
    try {
      await load();
    } catch {
      // Offline, or a stale deployment: opening the dialog will try again.
    }
  }
};

/** Preload once the page has settled, without competing with startup. */
export const preloadWhenIdle = (): void => {
  const run = () => void preloadLazyComponents();
  if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(run, { timeout: 4000 });
  else window.setTimeout(run, 1500);
};
