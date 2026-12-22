import type { DetailStep, HeapView } from "../runtime";

export const find = (step: DetailStep | null | undefined, id: string | null | undefined) => (id ? step?.heap.find((h) => h.id === id) : undefined);

/** what the code calls this object: its variable, or the property that holds it ("house.room") */
export function codeName(step: DetailStep, obj: HeapView, depth = 0): string | undefined {
  if (obj.name || depth > 3) return obj.name;
  for (const h of step.heap) {
    const e = h.builtin || h === obj ? undefined : h.entries.find((x) => x.value.ref === obj.id && !x.hidden && !x.internal);
    const owner = e && (h.isPrototype ? h.label : codeName(step, h, depth + 1));
    if (owner) return h.kind === "array" ? `${owner}[${e.key}]` : `${owner}.${e.key}`;
  }
  return undefined;
}

/** short name for a sentence or a card title */
export function nameOf(step: DetailStep, obj: HeapView): string {
  if (obj.isPrototype || obj.kind === "function" || obj.kind === "class") return obj.label;
  const own = codeName(step, obj);
  if (own) return own;
  if (obj.kind === "array") return obj.text.length <= 14 ? obj.text : "the array";
  return obj.kind === "object" ? (obj.label ? `new ${obj.label}` : "unnamed object") : obj.label || obj.kind;
}
