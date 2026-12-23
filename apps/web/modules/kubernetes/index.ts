import type { Module } from "../types";
import kubeCanvas from "./kube-canvas.webp";
import { ClusterGraphLab, NetworkingLab, RolloutsLab, SchedulingLab } from "./labs";

export const kubernetes: Module = {
  slug: "kubernetes",
  title: "Kubernetes",
  tagline: "Watch a cluster react when you change it.",
  brief: [
    "Kubernetes keeps what is running in line with what you asked for. Deployments own ReplicaSets, ReplicaSets own pods, and Services find pods by label.",
    "The cluster graph lab draws those relationships and lets you break things on a simulated cluster: scale, delete, re-point a selector, and watch the controllers react. The other labs look closer at one part each: where pods land, how an update replaces them, and how a request reaches one.",
  ],
  howTo: [
    "Pick a lab from the list. Cluster graph is the best place to start.",
    "Type a kubectl command or press a quick action.",
    "Watch the controllers react: pods appear, move and get replaced, and a Service loses its edges when its selector stops matching.",
  ],
  callout: {
    title: ["These labs simulate a cluster.", "kube-canvas shows yours."],
    body: "A free, open-source tool from Lab 4 All. One command opens a live graph of what your own cluster is running, with a terminal below it. Delete a pod and watch its replacement appear.",
    command: "npx kube-canvas",
    note: "Needs Node 20.19+ and a kubeconfig. A local kind cluster works too.",
    links: [
      { label: "View on GitHub", href: "https://github.com/Abw-0l0/lab-4-all/tree/main/packages/kube-canvas" },
      { label: "npm", href: "https://www.npmjs.com/package/kube-canvas" },
    ],
    image: {
      src: kubeCanvas,
      alt: "kube-canvas watching a demo cluster: a Deployment, its ReplicaSet and three pods on two nodes. A red dashed line marks the pod that its Service selects but that is not ready. A terminal sits below the graph.",
    },
  },
  labs: [
    { slug: "cluster-graph", title: "Cluster graph", blurb: "Deployments, ReplicaSets, pods and Services on a simulated cluster.", status: "live", component: ClusterGraphLab },
    { slug: "scheduling", title: "Scheduling", blurb: "How the scheduler picks a node for each pod.", status: "live", component: SchedulingLab },
    { slug: "rollouts", title: "Rolling updates", blurb: "Replace pods gradually without downtime.", status: "live", component: RolloutsLab },
    { slug: "networking", title: "Services & networking", blurb: "How traffic reaches the right pod.", status: "live", component: NetworkingLab },
  ],
};
