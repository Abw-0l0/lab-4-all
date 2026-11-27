"use client";

import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { GA_ENABLED } from "../lib/analytics";

// Sends a GA4 page_view on first load and on every client-side route change.
export function GoogleAnalyticsPageViews() {
  const pathname = usePathname();
  const search = useSearchParams().toString();

  useEffect(() => {
    if (!GA_ENABLED || typeof window.gtag !== "function") return;
    window.gtag("event", "page_view", {
      page_path: search ? `${pathname}?${search}` : pathname,
      page_location: window.location.href,
      page_title: document.title,
    });
  }, [pathname, search]);

  return null;
}
