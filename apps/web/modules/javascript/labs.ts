"use client";

// Each lab is its own download, so a page only loads the lab it shows. Next.js splits client
// components this way only when dynamic() is called from a client file, hence "use client".
import dynamic from "next/dynamic";

export const AsyncAwaitLab = dynamic(() => import("./async-await/AsyncAwaitLab"));
export const ClosuresLab = dynamic(() => import("./closures/ClosuresLab"));
export const EventLoopLab = dynamic(() => import("./event-loop/EventLoopLab"));
export const GeneratorsLab = dynamic(() => import("./generators/GeneratorsLab"));
export const MemoryLab = dynamic(() => import("./memory/MemoryLab"));
export const ModulesLab = dynamic(() => import("./modules/ModulesLab"));
export const PromisesLab = dynamic(() => import("./promises/PromisesLab"));
export const PrototypesLab = dynamic(() => import("./prototypes/PrototypesLab"));
export const ScopeHoistingLab = dynamic(() => import("./scope-hoisting/ScopeHoistingLab"));
export const ThisLab = dynamic(() => import("./this/ThisLab"));
