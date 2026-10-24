import type { Metadata, Viewport } from "next";
// Fonts are self-hosted (as in the portfolio), so the build needs no network access to Google Fonts.
import "@fontsource-variable/hanken-grotesk/wght.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import "@fontsource/ibm-plex-mono/latin-600.css";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "JavaScript Lab", template: "%s · JavaScript Lab" },
  applicationName: "JavaScript Lab",
  description: "Animated, step-by-step labs for how JavaScript really runs: the event loop, closures, scope, promises and more.",
};

export const viewport: Viewport = {
  themeColor: "#000000",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
