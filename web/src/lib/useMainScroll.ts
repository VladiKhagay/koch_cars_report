import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * Puts a list back where the reader left it when they return to the same
 * history entry (Back from a job, Forward, reload). The shell scrolls `<main
 * id="main">`, not the window, and BrowserRouter has no scroll restoration.
 *
 * The position is read once, as the screen unmounts (a layout-effect cleanup
 * runs before the DOM is swapped), not from a scroll listener: a scroll event
 * fired during the swap would store a clamped value. It is restored once
 * `ready` (real rows on screen), only if the entry's history key matches; a
 * fresh visit starts at the top. Focus is never moved.
 */
export function useMainScrollRestore(ready: boolean): void {
  const location = useLocation();
  const storageKey = scrollStorageKey(location.pathname);
  // `replace` writes mint new keys: store whichever key is current at unmount.
  const keyRef = useRef(location.key);
  keyRef.current = location.key;
  const pending = useRef<number | null>(null);
  const searchAtMount = useRef(location.search);

  useLayoutEffect(() => {
    const main = document.getElementById('main');
    const top = pendingTop(read(storageKey), keyRef.current);
    if (top !== null) pending.current = top;
    else {
      // A fresh visit opens at the top: <main> outlives the route and keeps the last screen's scroll.
      forget(storageKey);
      main?.scrollTo({ top: 0, behavior: 'auto' });
    }
    return () => {
      // Left before the restore happened (or a StrictMode re-mount): keep the target, not the top.
      const top = pending.current ?? main?.scrollTop ?? 0;
      try {
        sessionStorage.setItem(storageKey, JSON.stringify({ key: keyRef.current, top }));
      } catch {
        /* storage blocked: the list just opens at the top */
      }
    };
  }, [storageKey]);

  // A filter or page change before the rows arrived is a new view: don't jump it.
  useEffect(() => {
    if (location.search !== searchAtMount.current) {
      pending.current = null;
      forget(storageKey);
    }
  }, [location.search, storageKey]);

  useLayoutEffect(() => {
    if (!ready || pending.current === null) return;
    document.getElementById('main')?.scrollTo({ top: pending.current, behavior: 'auto' });
    pending.current = null;
    forget(storageKey);
  }, [ready, storageKey]);
}

export interface ScrollEntry {
  key: string;
  top: number;
}

export function scrollStorageKey(pathname: string): string {
  return `scroll:${pathname}`;
}

/** A stored entry, or null for anything malformed (bad JSON, wrong shape or types). */
export function parseEntry(raw: string | null): ScrollEntry | null {
  try {
    const v = JSON.parse(raw ?? 'null') as { key?: unknown; top?: unknown } | null;
    return v && typeof v.key === 'string' && typeof v.top === 'number' && Number.isFinite(v.top)
      ? { key: v.key, top: v.top }
      : null;
  } catch {
    return null;
  }
}

/** The offset to restore: only for the same history entry, else null (a fresh visit). */
export function pendingTop(entry: ScrollEntry | null, currentKey: string): number | null {
  return entry && entry.key === currentKey ? entry.top : null;
}

function read(storageKey: string): ScrollEntry | null {
  try {
    return parseEntry(sessionStorage.getItem(storageKey));
  } catch {
    return null; // storage blocked
  }
}

function forget(storageKey: string): void {
  try {
    sessionStorage.removeItem(storageKey);
  } catch {
    /* storage blocked */
  }
}
