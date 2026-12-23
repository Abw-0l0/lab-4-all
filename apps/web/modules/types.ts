import type { StaticImageData } from "next/image";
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
  /** the headline in two parts: the first is set light, the second bold */
  title: [string, string];
  body: string;
  /** the shell command that runs the tool, shown with a copy button */
  command: string;
  /** what you need to run it */
  note: string;
  /** the first link is the main button */
  links: { label: string; href: string }[];
  image: { src: StaticImageData; alt: string };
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
  /** optional promotion of a real tool, shown under the labs */
  callout?: Callout;
  /** order = order in the list */
  labs: Lab[];
}
