// Runs the simulated Kubernetes control plane in Node (needs Node 22.18+ so .ts files load without a build step).
import assert from "node:assert/strict";
import { endpoints, exec, settle, shop } from "../modules/kubernetes/cluster-graph/sim.ts";

const running = (c, prefix) => c.pods.filter((p) => p.name.startsWith(prefix) && p.phase === "Running");

let c = settle(shop());
assert.equal(c.replicaSets.length, 2, "one ReplicaSet per Deployment");
assert.equal(running(c, "web-").length, 3, "web pods become Running");
assert.equal(c.pods.filter((p) => p.phase === "CrashLoop").length, 2, "the broken api never becomes ready");
assert.equal(endpoints(c, c.services.find((s) => s.name === "web")).length, 3, "svc/web selects the 3 web pods");
assert.equal(endpoints(c, c.services.find((s) => s.name === "ghost")).length, 0, "svc/ghost selects nothing");

// scale up and down
let r = exec(c, "kubectl scale deploy/web --replicas=5");
assert.ok(r.ok);
c = settle(r.cluster);
assert.equal(running(c, "web-").length, 5);
c = settle(exec(c, "kubectl scale deploy/web --replicas=1").cluster);
assert.equal(running(c, "web-").length, 1);
assert.equal(c.pods.filter((p) => p.phase === "Terminating").length, 0, "terminating pods are removed once settled");

// delete a pod: the ReplicaSet replaces it under the same owner
c = settle(exec(c, "kubectl scale deploy/web --replicas=3").cluster);
const victim = running(c, "web-")[0];
r = exec(c, `kubectl delete pod ${victim.name}`);
assert.ok(r.ok);
c = settle(r.cluster);
assert.equal(running(c, "web-").length, 3);
assert.ok(!c.pods.some((p) => p.name === victim.name), "the deleted pod is gone");

// re-point a selector: the Service loses its endpoints
c = settle(exec(c, "kubectl set selector svc/web app=nope").cluster);
assert.equal(endpoints(c, c.services.find((s) => s.name === "web")).length, 0);

// delete a Deployment: its ReplicaSet and pods go away
c = settle(exec(c, "kubectl delete deploy web").cluster);
assert.equal(c.pods.filter((p) => p.name.startsWith("web-")).length, 0);
assert.equal(c.replicaSets.filter((s) => s.owner === "web").length, 0);

// errors do not change the cluster
for (const bad of ["kubectl scale deploy/web --replicas=2", "kubectl delete pod nope", "kubectl scale deploy/api --replicas=99", "kubectl bogus"]) {
  const res = exec(c, bad);
  assert.equal(res.ok, false, bad);
  assert.equal(res.cluster, c, bad);
}

console.log("kube-sim: ok");
