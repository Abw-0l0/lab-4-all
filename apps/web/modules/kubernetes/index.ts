import type { Module } from "../types";
import ClusterGraphLab from "./cluster-graph/ClusterGraphLab";

export const kubernetes: Module = {
  slug: "kubernetes",
  title: "Kubernetes",
  tagline: "Watch a cluster react when you change it.",
  brief: [
    "Kubernetes keeps what is running in line with what you asked for. Deployments own ReplicaSets, ReplicaSets own pods, and Services find pods by label.",
    "The cluster graph lab draws those relationships and lets you break things on a simulated cluster: scale, delete, re-point a selector, and watch the controllers react.",
  ],
  howTo: [
    "Open the cluster graph lab.",
    "Type a kubectl command or press a quick action.",
    "Watch pods appear, terminate and get replaced, and edges go stale when a selector stops matching.",
  ],
  callout: {
    title: "Run it on your own cluster",
    body: "The simulator needs nothing installed. kube-canvas is the real tool: it watches a live cluster and gives you a terminal next to the graph. Needs Node 20.11+ and a kubeconfig (kind works).",
    code: ["kind create cluster --name demo", "npx kube-canvas --namespace default"],
    link: { label: "kube-canvas source", href: "https://github.com/Abw-0l0/lab-4-all/tree/main/packages/kube-canvas" },
  },
  labs: [
    { slug: "cluster-graph", title: "Cluster graph", blurb: "Deployments, ReplicaSets, pods and Services on a simulated cluster.", status: "live", component: ClusterGraphLab },
    { slug: "scheduling", title: "Scheduling", blurb: "How the scheduler picks a node for each pod.", status: "soon" },
    { slug: "rollouts", title: "Rolling updates", blurb: "Replace pods gradually without downtime.", status: "soon" },
    { slug: "networking", title: "Services & networking", blurb: "How traffic reaches the right pod.", status: "soon" },
  ],
};
