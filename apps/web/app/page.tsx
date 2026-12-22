import type { Metadata } from "next";
import Rows from "@/components/Rows";
import SiteHeader from "@/components/SiteHeader";
import { pageMetadata, siteDescription, siteName } from "@/lib/site";
import { liveLabCount, modules } from "@/modules/registry";
import type { Module } from "@/modules/types";

export const metadata: Metadata = pageMetadata("/", siteName, siteDescription);

const labCount = (m: Module) => {
  const live = liveLabCount(m);
  return live === m.labs.length ? `${live} labs` : `${live} of ${m.labs.length} live`;
};

export default function Home() {
  const items = modules.map((m) => ({
    key: m.slug,
    title: m.title,
    blurb: m.tagline,
    href: `/${m.slug}`,
    meta: labCount(m),
  }));

  return (
    <div className="flex h-dvh w-full flex-col bg-black text-[#e6e6e6]">
      <SiteHeader />

      <main className="no-bar relative grid min-h-0 flex-1 grid-cols-1 content-start gap-x-[clamp(32px,6vw,120px)] gap-y-10 overflow-y-auto px-5 py-8 sm:px-8 lg:grid-cols-[1.05fr_1fr] lg:content-center lg:py-4">
        <section aria-labelledby="home-title" className="flex flex-col">
          <p className="m-0 mb-5 text-[11px] tracking-[0.18em] text-muted uppercase">Learn by watching</p>
          <h1 id="home-title" className="m-0 text-[clamp(64px,10.5vw,184px)] leading-[0.86] font-extralight tracking-[-0.055em] text-white">
            <span className="font-extrabold">Lab</span>
            <br />4 All
          </h1>
          <p className="mt-[clamp(20px,3.5vh,40px)] mb-0 max-w-[40ch] text-[clamp(17px,1.55vw,24px)] leading-[1.4] font-light tracking-[-0.015em] text-body">
            Hands-on, visual labs for the things that are hard to picture. Pick a module, read the short brief, then run the lab.
          </p>
        </section>

        <section aria-labelledby="modules-title" className="flex min-w-0 flex-col">
          <h2 id="modules-title" className="m-0 mb-3 px-4 text-[11px] font-normal tracking-[0.18em] text-muted uppercase">
            Modules
          </h2>
          <Rows items={items} />
        </section>
      </main>
    </div>
  );
}
