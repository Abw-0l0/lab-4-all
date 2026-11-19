import Link from "next/link";
import { modules } from "@/modules/registry";

/** brand on the left, one link per module on the right; `current` is the active module slug (none on the landing page) */
export default function SiteHeader({ current }: { current?: string }) {
  return (
    <header className="flex flex-none items-center justify-between gap-4 px-5 pt-[clamp(16px,3vh,32px)] sm:px-8">
      <Link href="/" className="text-[20px] font-extralight tracking-[-0.03em] whitespace-nowrap text-white no-underline" aria-label="Lab 4 All home">
        <span className="font-extrabold">Lab</span> 4 All
      </Link>
      <nav aria-label="Modules" className="flex items-center gap-6 text-[16px] tracking-[-0.01em]">
        {modules.map((m) => {
          const active = m.slug === current;
          return (
            <Link key={m.slug} href={`/${m.slug}`} className={`nav-item ${active ? "font-semibold text-white" : "text-[#5a5a5a]"}`} data-t={m.title} aria-current={active ? "page" : undefined}>
              {m.title}
            </Link>
          );
        })}
      </nav>
    </header>
  );
}
