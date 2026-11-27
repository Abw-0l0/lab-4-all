import { Suspense } from "react";
import Script from "next/script";
import { GA_ENABLED, GA_MEASUREMENT_ID } from "../lib/analytics";
import { GoogleAnalyticsPageViews } from "./GoogleAnalyticsPageViews";

// Google Analytics 4. Render once, in the root layout. Renders nothing unless this is a
// production build with a valid NEXT_PUBLIC_GA_MEASUREMENT_ID.
//
// "beforeInteractive" makes Next.js inject the scripts into the server-rendered <head>.
// send_page_view is off because GoogleAnalyticsPageViews sends page_view for the first
// load and for every client-side route change, so no view is counted twice.
export function GoogleAnalytics() {
  if (!GA_ENABLED) return null;
  return (
    <>
      <Script
        id="ga4-src"
        src={`https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`}
        strategy="beforeInteractive"
      />
      <Script id="ga4-init" strategy="beforeInteractive">
        {`window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','${GA_MEASUREMENT_ID}',{send_page_view:false});`}
      </Script>
      {/* useSearchParams needs a Suspense boundary so the rest of the page can still prerender. */}
      <Suspense fallback={null}>
        <GoogleAnalyticsPageViews />
      </Suspense>
    </>
  );
}
