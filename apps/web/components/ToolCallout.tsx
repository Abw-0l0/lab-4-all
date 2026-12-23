import Image from "next/image";
import type { Callout } from "@/modules/types";
import CopyCommand from "./CopyCommand";

/** the promotion of a real tool on a module page: what it does, the command to run it, and a picture of it */
export default function ToolCallout({ callout }: { callout: Callout }) {
  const [light, bold] = callout.title;
  return (
    <aside aria-labelledby="callout-title" className="overflow-hidden rounded-[18px] border border-line bg-card">
      <div className="flex flex-col p-5 sm:p-7">
        <h2 id="callout-title" className="m-0 text-[clamp(28px,2.6vw,46px)] leading-[1.05] font-extralight tracking-[-0.04em] text-balance text-white">
          {light} <span className="block font-extrabold">{bold}</span>
        </h2>
        <p className="mt-4 mb-0 max-w-[58ch] text-[15px] leading-[1.5] text-body">{callout.body}</p>
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <CopyCommand command={callout.command} />
          {callout.links.map((l, i) => (
            <a key={l.href} href={l.href} target="_blank" rel="noreferrer" className={`pill ${i === 0 ? "primary" : ""}`}>
              {l.label}
            </a>
          ))}
        </div>
        <p className="mt-4 mb-0 text-[13px] text-soft">{callout.note}</p>
      </div>
      <Image
        src={callout.image.src}
        alt={callout.image.alt}
        loading="eager"
        sizes="(min-width: 1024px) 48vw, (min-width: 640px) 94vw, 150vw"
        className="block h-auto w-[160%] max-w-none border-t border-line sm:w-full"
      />
    </aside>
  );
}
