import { javascript } from "./javascript";
import { kubernetes } from "./kubernetes";
import type { Lab, Module } from "./types";

/**
 * The one place modules are registered. Order = order on the landing page.
 * Add a module: create modules/<slug>/index.ts and add it here.
 * Remove a module: delete its folder and its line here.
 */
export const modules: Module[] = [javascript, kubernetes];

export const getModule = (slug: string): Module | undefined => modules.find((m) => m.slug === slug);

export const getLab = (moduleSlug: string, labSlug: string): { module: Module; lab: Lab } | undefined => {
  const module = getModule(moduleSlug);
  const lab = module?.labs.find((l) => l.slug === labSlug && l.status === "live" && l.component);
  return module && lab ? { module, lab } : undefined;
};

export const liveLabCount = (m: Module) => m.labs.filter((l) => l.status === "live").length;
