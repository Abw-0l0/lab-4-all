import Link from "next/link";
import TopicList from "@/components/TopicList";
import { topics } from "@/data/topics";

const live = topics.filter((t) => t.status === "live").length;

export default function Home() {
  return (
    <div className="flex h-dvh w-full flex-col bg-black text-[#e6e6e6]">
      {/* ================= HEADER ================= */}
      <header className="flex flex-none items-center justify-between px-5 pt-[clamp(16px,3vh,32px)] sm:px-8">
        <span className="text-[20px] font-extralight tracking-[-0.03em] text-white">
          <span className="font-extrabold">JavaScript</span> Lab
        </span>
        <nav aria-label="Main" className="flex items-center gap-6 text-[16px] tracking-[-0.01em]">
          <span className="nav-item font-semibold text-white" data-t="Topics" aria-current="page">
            Topics
          </span>
          <Link href="/event-loop" className="nav-item text-[#5a5a5a]" data-t="Event loop">
            Event loop
          </Link>
        </nav>
      </header>

      {/* ================= MAIN ================= */}
      <main className="no-bar relative grid min-h-0 flex-1 grid-cols-1 content-start gap-x-[clamp(32px,6vw,120px)] gap-y-10 overflow-y-auto px-5 py-8 sm:px-8 lg:grid-cols-[1.05fr_1fr] lg:content-center lg:py-4">
        <section aria-labelledby="js-title" className="flex flex-col">
          <p className="m-0 mb-5 text-[11px] tracking-[0.18em] text-muted uppercase">The language of the web</p>
          <h1 id="js-title" className="m-0 text-[clamp(64px,10.5vw,184px)] leading-[0.86] font-extralight tracking-[-0.055em] text-white">
            Java<span className="font-extrabold">Script</span>
          </h1>
          <p className="mt-[clamp(20px,3.5vh,40px)] mb-0 max-w-[40ch] text-[clamp(17px,1.55vw,24px)] leading-[1.4] font-light tracking-[-0.015em] text-body">
            JavaScript runs in <b className="font-bold text-white">every browser</b> and, through Node.js, on servers too. It is{" "}
            <b className="font-bold text-white">single-threaded</b>: one call stack, plus an <b className="font-bold text-white">event loop</b> that
            handles timers, network and clicks without blocking. Functions are values, objects inherit through prototypes, and types are decided
            while the code runs.
          </p>
          <div className="mt-[clamp(24px,4vh,44px)] flex flex-wrap items-center gap-3">
            <Link href="/event-loop" className="pill primary">
              Start with the event loop
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 8h10M9 4l4 4-4 4" />
              </svg>
            </Link>
            <span className="text-[13px] text-muted">Each lab runs your code step by step and shows what the engine does.</span>
          </div>
        </section>

        <section aria-labelledby="topics-title" className="flex flex-col">
          <h2 id="topics-title" className="m-0 mb-3 px-4 text-[11px] font-normal tracking-[0.18em] text-muted uppercase">
            Topics — {String(topics.length).padStart(2, "0")}
          </h2>
          <TopicList topics={topics} />
        </section>
      </main>

      {/* ================= FOOTER ================= */}
      <footer className="relative flex flex-none items-center justify-center px-5 py-5 text-[11px] text-muted sm:px-8">
        <span>01 / topics</span>
        <span className="absolute right-8 hidden sm:block">
          {topics.length} topics · {live} live
        </span>
      </footer>
    </div>
  );
}
