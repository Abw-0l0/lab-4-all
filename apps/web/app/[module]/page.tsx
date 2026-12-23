import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Rows from "@/components/Rows";
import SiteHeader from "@/components/SiteHeader";
import ToolCallout from "@/components/ToolCallout";
import { pageMetadata } from "@/lib/site";
import { getModule, modules } from "@/modules/registry";

type Props = { params: Promise<{ module: string }> };

export const dynamicParams = false;

export function generateStaticParams() {
  return modules.map((m) => ({ module: m.slug }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const m = getModule((await params).module);
  return m ? pageMetadata(`/${m.slug}`, m.title, m.tagline) : {};
}

export default async function ModulePage({ params }: Props) {
  const m = getModule((await params).module);
  if (!m) notFound();

  const items = m.labs.map((l) => ({
    key: l.slug,
    title: l.title,
    blurb: l.blurb,
    href: l.status === "live" && l.component ? `/${m.slug}/${l.slug}` : undefined,
  }));

  return (
    <div className="flex h-dvh w-full flex-col bg-black text-[#e6e6e6]">
      <SiteHeader current={m.slug} />

      <main className="no-bar relative grid min-h-0 flex-1 grid-cols-1 content-start gap-x-[clamp(32px,6vw,120px)] gap-y-10 overflow-y-auto px-5 py-8 sm:px-8 lg:grid-cols-[1fr_1fr] lg:py-8">
        <section aria-labelledby="module-title" className="flex flex-col">
          <p className="m-0 mb-5 text-[11px] tracking-[0.18em] text-muted uppercase">Module</p>
          <h1 id="module-title" className="m-0 text-[clamp(48px,7vw,120px)] leading-[0.9] font-extralight tracking-[-0.05em] text-white">
            {m.title}
          </h1>
          <div className="mt-8 flex max-w-[52ch] flex-col gap-4 text-[clamp(16px,1.3vw,19px)] leading-[1.5] font-light text-body">
            {m.brief.map((p) => (
              <p key={p} className="m-0">
                {p}
              </p>
            ))}
          </div>

          <h2 className="m-0 mt-10 mb-3 text-[11px] font-normal tracking-[0.18em] text-muted uppercase">How to use it</h2>
          <ol className="m-0 flex max-w-[52ch] list-none flex-col gap-2 p-0 text-[15px] text-body">
            {m.howTo.map((s, i) => (
              <li key={s} className="flex gap-4">
                <span className="w-5 flex-none text-[12px] leading-[1.9] text-accent tabular-nums">{i + 1}</span>
                <span>{s}</span>
              </li>
            ))}
          </ol>
        </section>

        <div className="flex min-w-0 flex-col gap-8">
          <section aria-labelledby="labs-title" className="flex min-w-0 flex-col">
            <h2 id="labs-title" className="m-0 mb-3 px-4 text-[11px] font-normal tracking-[0.18em] text-muted uppercase">
              Labs
            </h2>
            <Rows items={items} />
          </section>

          {m.callout && <ToolCallout callout={m.callout} />}
        </div>
      </main>
    </div>
  );
}
