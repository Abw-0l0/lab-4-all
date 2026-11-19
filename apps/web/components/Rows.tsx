import Link from "next/link";

export interface RowItem {
  key: string;
  title: string;
  blurb: string;
  /** rows with an href are clickable; rows without one are shown as "soon" */
  href?: string;
  /** small text on the right for clickable rows (e.g. "3 labs") */
  meta?: string;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

function Row({ item, index }: { item: RowItem; index: number }) {
  const live = Boolean(item.href);
  const inner = (
    <>
      <span className={`w-7 flex-none text-[12px] tabular-nums ${live ? "text-accent" : "text-[#4a4a4a]"}`}>{pad2(index + 1)}</span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-baseline sm:gap-4">
        <span className={`text-[clamp(16px,1.35vw,20px)] tracking-[-0.015em] whitespace-nowrap ${live ? "font-semibold text-white" : "font-light text-soft"}`}>
          {item.title}
        </span>
        <span className={`truncate text-[13px] ${live ? "text-body" : "text-[#4a4a4a]"}`}>{item.blurb}</span>
      </span>
      {live ? (
        <>
          {item.meta && <span className="hidden flex-none text-[12px] text-muted sm:inline">{item.meta}</span>}
          <span className="arrow flex-none text-soft" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 8h10M9 4l4 4-4 4" />
            </svg>
          </span>
        </>
      ) : (
        <span className="flex-none rounded-full border border-[#1f1f1f] px-2 py-0.5 text-[10px] tracking-[0.14em] text-muted uppercase">soon</span>
      )}
    </>
  );
  const cls = "topic flex items-center gap-4 rounded-[18px] border border-transparent px-4 py-[clamp(8px,1.25vh,14px)] no-underline";

  return (
    <li className="border-b border-line last:border-b-0">
      {item.href ? (
        <Link href={item.href} className={cls} aria-label={`${item.title}: ${item.blurb}`}>
          {inner}
        </Link>
      ) : (
        <div className={cls} aria-disabled="true">
          {inner}
          <span className="sr-only">(coming soon)</span>
        </div>
      )}
    </li>
  );
}

export default function Rows({ items }: { items: RowItem[] }) {
  return (
    <ol className="m-0 list-none p-0">
      {items.map((item, i) => (
        <Row key={item.key} item={item} index={i} />
      ))}
    </ol>
  );
}
