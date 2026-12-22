"use client";

// Each lab is its own download, so a page only loads the lab it shows. Next.js splits client
// components this way only when dynamic() is called from a client file, hence "use client".
import dynamic from "next/dynamic";

export const ClusterGraphLab = dynamic(() => import("./cluster-graph/ClusterGraphLab"));
export const NetworkingLab = dynamic(() => import("./networking/NetworkingLab"));
export const RolloutsLab = dynamic(() => import("./rollouts/RolloutsLab"));
export const SchedulingLab = dynamic(() => import("./scheduling/SchedulingLab"));
