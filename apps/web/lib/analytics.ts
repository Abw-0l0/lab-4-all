// Google Analytics 4 helpers. NEXT_PUBLIC_GA_MEASUREMENT_ID is a build-time value
// (inlined by Next.js), so it must be set when `next build` runs, not only at runtime.
// Analytics is on only in production builds with a valid ID, so local dev sends nothing.
export const GA_MEASUREMENT_ID = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID?.trim() ?? "";

// A GA4 measurement ID looks like G-XXXXXXXXXX. Anything else is ignored.
export const GA_ENABLED =
  process.env.NODE_ENV === "production" && /^G-[A-Z0-9]{6,}$/.test(GA_MEASUREMENT_ID);

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

type EventParams = Record<string, string | number | boolean | undefined>;

/**
 * Send a custom GA4 event, e.g. trackEvent("sign_up", { method: "email" }).
 * Safe to call anywhere on the client: it does nothing when analytics is off or not loaded yet.
 * Not wired to anything yet. Enhanced Measurement already covers scroll, outbound clicks and downloads.
 */
export function trackEvent(name: string, params: EventParams = {}): void {
  if (!GA_ENABLED || typeof window === "undefined" || typeof window.gtag !== "function") return;
  window.gtag("event", name, params);
}
