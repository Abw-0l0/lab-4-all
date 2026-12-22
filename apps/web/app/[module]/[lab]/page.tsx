import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { pageMetadata } from "@/lib/site";
import { getLab, modules } from "@/modules/registry";

type Props = { params: Promise<{ module: string; lab: string }> };

export const dynamicParams = false;

export function generateStaticParams() {
  return modules.flatMap((m) => m.labs.filter((l) => l.status === "live").map((l) => ({ module: m.slug, lab: l.slug })));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { module, lab } = await params;
  const found = getLab(module, lab);
  return found ? pageMetadata(`/${found.module.slug}/${found.lab.slug}`, found.lab.title, found.lab.blurb) : {};
}

export default async function LabPage({ params }: Props) {
  const { module, lab } = await params;
  const found = getLab(module, lab);
  if (!found?.lab.component) notFound();
  const Lab = found.lab.component;
  return <Lab />;
}
