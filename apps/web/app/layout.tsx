import type { Metadata, Viewport } from "next";
// Fonts are self-hosted (as in the portfolio), so the build needs no network access to Google Fonts.
import "@fontsource-variable/hanken-grotesk/wght.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import "@fontsource/ibm-plex-mono/latin-600.css";
import "./globals.css";
import { GoogleAnalytics } from "../components/GoogleAnalytics";

export const metadata: Metadata = {
  title: { default: "Lab 4 All", template: "%s · Lab 4 All" },
  applicationName: "Lab 4 All",
  description: "Hands-on, visual labs for hard-to-picture topics: JavaScript, Kubernetes and more.",
};

export const viewport: Viewport = {
  themeColor: "#000000",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <GoogleAnalytics />
        {children}
      </body>
    </html>
  );
}
