import type { Metadata } from "next";

export const siteUrl = "https://learn.kodefull.com";
export const siteName = "Lab 4 All";
export const siteDescription = "Hands-on, visual labs for hard-to-picture topics: JavaScript, Kubernetes and more.";

/** Metadata for one page. `path` is resolved against metadataBase (set in app/layout.tsx). */
export const pageMetadata = (path: string, title: string, description: string): Metadata => ({
  title,
  description,
  alternates: { canonical: path },
  openGraph: { title, description, url: path, siteName, type: "website" },
  twitter: { card: "summary", title, description },
});
