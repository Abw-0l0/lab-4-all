import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/site";
import { modules } from "@/modules/registry";

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: siteUrl },
    ...modules.flatMap((m) => [
      { url: `${siteUrl}/${m.slug}` },
      ...m.labs.filter((l) => l.status === "live").map((l) => ({ url: `${siteUrl}/${m.slug}/${l.slug}` })),
    ]),
  ];
}
