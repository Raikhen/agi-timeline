"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Pictures that failed to load, by event slug.
 *
 * The cloud loads a few hundred thumbnails at once. Most ship with the site
 * (lib/thumbs.ts); any that still come from the image bucket can be turned
 * away when they aren't in its CDN's cache (HTTP 429 on part of a burst).
 * Such failures are transient, so a failed picture is fetched again in the
 * background, a little later each time; until it arrives — or for good, if
 * it never does — the event is drawn as if it had no picture.
 */

// Wait before each background attempt (ms), each jittered ±25% so the
// retries of one burst don't arrive as a second burst.
const RETRY_MS = [800, 2500, 6000];

export function usePictureFallback() {
  const [missing, setMissing] = useState<ReadonlySet<string>>(() => new Set());
  // Slugs already being handled (retrying, recovered once, or given up on):
  // a picture gets one round of retries, never a loop.
  const seen = useRef(new Set<string>());
  const timers = useRef(new Set<number>());

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach((id) => window.clearTimeout(id));
  }, []);

  /** An <img> for this event's picture failed to load. */
  const onPictureError = useCallback((slug: string, url: string) => {
    setMissing((prev) => (prev.has(slug) ? prev : new Set(prev).add(slug)));
    if (seen.current.has(slug)) return;
    seen.current.add(slug);

    const attempt = (n: number) => {
      if (n >= RETRY_MS.length) return; // stays missing
      const id = window.setTimeout(
        () => {
          timers.current.delete(id);
          const probe = new Image();
          probe.onload = () =>
            setMissing((prev) => {
              const next = new Set(prev);
              next.delete(slug);
              return next;
            });
          probe.onerror = () => attempt(n + 1);
          probe.src = url;
        },
        RETRY_MS[n] * (0.75 + Math.random() * 0.5),
      );
      timers.current.add(id);
    };
    attempt(0);
  }, []);

  return { missing, onPictureError };
}
