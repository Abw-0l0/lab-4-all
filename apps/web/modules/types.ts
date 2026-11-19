import type { ComponentType } from "react";

export interface Lab {
  /** URL segment: the lab lives at /<module.slug>/<slug> */
  slug: string;
  title: string;
  blurb: string;
  /** "live" labs have a component and are clickable; "soon" labs are listed only */
  status: "live" | "soon";
  /** the full-screen lab; required when status is "live" */
  component?: ComponentType;
}

export interface Callout {
  title: string;
  body: string;
  /** optional shell commands shown in a code block */
  code?: string[];
  link?: { label: string; href: string };
}

export interface Module {
  /** URL segment: the module lives at /<slug> */
  slug: string;
  title: string;
  /** one line, shown on the landing page */
  tagline: string;
  /** short paragraphs shown on the module page */
  brief: string[];
  /** numbered steps: how to use the labs in this module */
  howTo: string[];
  /** optional extra box on the module page (e.g. a local tool) */
  callout?: Callout;
  /** order = order in the list */
  labs: Lab[];
}
