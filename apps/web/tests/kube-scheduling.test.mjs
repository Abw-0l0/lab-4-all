// Runs the simulated kube-scheduler in Node (needs Node 22.18+ so .ts files load without a build step).
import assert from "node:assert/strict";
import { exec, filterNode, fixes, parked, podsOn, requested, settle, start, tick } from "../modules/kubernetes/scheduling/sim.ts";

const run = (s, cmd) => {
  const r = exec(s, cmd);
  assert.ok(r.ok, `${cmd}: ${r.out.join(" ")}`);
  return r.state;
};
const pod = (s, name) => s.pods.find((p) => p.name === name);
const of = (s, owner) => s.pods.filter((p) => p.owner === owner);
const nodesOf = (s, owner) => of(s, owner).map((p) => p.node).sort();
const reasons = (s) => Object.fromEntries(s.cycle.verdicts.map((v) => [v.node, v.reasons.map((r) => r.text)]));

/* one cycle, phase by phase */
const s0 = start();
assert.deepEqual(start(), s0, "the starting cluster is deterministic");
assert.equal(s0.queue.length, 2, "two api pods wait");
let s = tick(s0);
assert.equal(s.cycle.phase, "pick");
assert.equal(s.cycle.pod, s0.queue[0], "the oldest pod goes first");
s = tick(s);
assert.equal(s.cycle.phase, "filter");
assert.deepEqual(reasons(s), { "node-1": [], "node-2": [], "node-3": ["node(s) had untolerated taint {dedicated: batch}"] });
s = tick(s);
assert.equal(s.cycle.phase, "score");
// node-1: cpu (2000-1000)/2000 = 50, memory (4096-1536)/4096 = 62, average 56; node-2: 50 and 50
assert.deepEqual(s.cycle.verdicts.map((v) => v.score), [{ cpu: 50, mem: 62, total: 56 }, { cpu: 50, mem: 50, total: 50 }, null]);
assert.equal(s.cycle.winner, "node-1");
assert.equal(pod(s, s.cycle.pod).node, null, "scoring does not bind");
s = tick(s);
assert.equal(s.cycle.phase, "bind");
assert.equal(pod(s, s.cycle.pod).node, "node-1");
assert.equal(pod(s, s.cycle.pod).phase, "Creating", "binding does not start the container");
s = tick(s);
assert.equal(s.cycle.phase, "run");
assert.equal(pod(s, s.cycle.pod).phase, "Running");

/* the second pod sees the requests of the first, so it goes to the other node */
const base = settle(s0);
assert.equal(tick(base), base, "settled means tick returns the same state");
assert.deepEqual(nodesOf(base, "api"), ["node-1", "node-2"]);
assert.deepEqual(requested(base, "node-1"), { cpu: 1000, mem: 1536 });

/* ties go to the first node */
let tie = settle(run(base, "kubectl scale deploy/cache --replicas=0"));
tie = run(tie, "kubectl scale deploy/web --replicas=2");
tie = run(settle(tie), "kubectl run even --image=nginx --requests=cpu=100m,memory=100Mi");
tie = tick(tick(tick(tie)));
assert.equal(tie.cycle.verdicts[0].score.total, tie.cycle.verdicts[1].score.total);
assert.equal(tie.cycle.winner, "node-1");
assert.match(tie.note, /tie at/);

/* nothing fits: Pending, with the real message, and no retry until something changes */
const big = settle(run(base, "kubectl apply -f big.yaml"));
assert.equal(pod(big, "big").phase, "Pending");
assert.equal(pod(big, "big").failed, "0/3 nodes are available: 1 node(s) had untolerated taint {dedicated: batch}, 2 Insufficient cpu.");
assert.equal(big.cycle.phase, "failed");
assert.equal(tick(big), big);
assert.match(exec(big, "kubectl describe pod big").out.join("\n"), /Warning {2}FailedScheduling {2}0\/3 nodes/);
assert.deepEqual(parked(run(big, "kubectl run small --image=nginx --requests=cpu=100m")).map((p) => p.name), ["big"], "a new pod does not wake a failed one");

/* each suggested fix really works */
const ways = fixes(big, pod(big, "big"));
assert.deepEqual(ways, ["kubectl taint node node-3 dedicated-", "add-node", "kubectl scale deploy/web --replicas=1"]);
for (const cmd of ways) {
  const fixed = settle(run(big, cmd));
  assert.equal(pod(fixed, "big").phase, "Running", cmd);
  assert.equal(pod(fixed, "big").failed, null);
}
assert.equal(pod(settle(run(big, "add-node")), "big").node, "node-4");

/* deleting pods gives the requests back only once they are gone */
let freed = run(big, "kubectl scale deploy/api --replicas=0");
assert.equal(requested(freed, "node-1").cpu, 1000, "a terminating pod still counts");
freed = tick(freed);
assert.equal(requested(freed, "node-1").cpu, 500);
assert.deepEqual(freed.queue, ["big"], "a deleted pod wakes the failed one");
assert.equal(pod(settle(freed), "big").node, "node-1", "1500m fits in 1500m exactly");

/* two resources can be short at once, and both are counted */
const huge = settle(run(base, "kubectl run huge --image=nginx --requests=cpu=9,memory=20Gi"));
assert.equal(pod(huge, "huge").failed, "0/3 nodes are available: 1 node(s) had untolerated taint {dedicated: batch}, 2 Insufficient cpu, 2 Insufficient memory.");
assert.deepEqual(fixes(huge, pod(huge, "huge")), []);

/* requests count, live use does not: a pod without requests fits on a full node */
let full = settle(run(base, "kubectl run a --image=nginx --requests=cpu=1,memory=1Gi"));
full = settle(run(full, "kubectl run b --image=nginx --requests=cpu=1,memory=1Gi"));
assert.equal(requested(full, "node-1").cpu, 2000);
assert.equal(requested(full, "node-2").cpu, 2000);
assert.equal(pod(settle(run(full, "kubectl run c --image=nginx --requests=cpu=1m")), "c").phase, "Pending");
assert.equal(pod(settle(run(full, "kubectl run d --image=nginx")), "d").phase, "Running");

/* node selector: one feasible node, so scoring is skipped */
let ssd = run(base, "kubectl apply -f ssd.yaml");
ssd = tick(tick(ssd));
assert.deepEqual(reasons(ssd)["node-1"], ["node(s) didn't match Pod's node affinity/selector"]);
assert.deepEqual(reasons(ssd)["node-3"], ["node(s) had untolerated taint {dedicated: batch}"], "the taint filter runs before the selector filter");
ssd = tick(ssd);
assert.equal(ssd.cycle.phase, "bind");
assert.equal(pod(ssd, "db").node, "node-2");
ssd = settle(run(settle(ssd), "kubectl label node node-2 disk-"));
assert.equal(pod(ssd, "db").node, "node-2", "a selector is not checked again after placing");
let noSsd = settle(run(run(base, "kubectl label node node-2 disk-"), "kubectl apply -f ssd.yaml"));
assert.equal(pod(noSsd, "db").failed, "0/3 nodes are available: 1 node(s) had untolerated taint {dedicated: batch}, 2 node(s) didn't match Pod's node affinity/selector.");
noSsd = settle(run(noSsd, "kubectl label node node-1 disk=ssd"));
assert.equal(pod(noSsd, "db").node, "node-1");

/* toleration: the tainted node becomes feasible and then has to win on score */
const etl = settle(run(base, "kubectl apply -f batch.yaml"));
assert.equal(pod(etl, "etl").node, "node-3");
const busy = run(run(base, "kubectl apply -f batch.yaml"), "add-node");
assert.equal(pod(settle(busy), "etl").node, "node-4", "a toleration does not attract: the empty node wins");

/* cordon: running pods stay, new ones skip the node */
const cordoned = settle(run(run(base, "kubectl cordon node-1"), "kubectl scale deploy/api --replicas=4"));
assert.equal(podsOn(cordoned, "node-1").length, podsOn(base, "node-1").length);
assert.deepEqual(nodesOf(cordoned, "api"), ["node-1", "node-2", "node-2", "node-2"]);
const stuck = settle(run(cordoned, "kubectl scale deploy/api --replicas=5"));
assert.equal(parked(stuck)[0].failed, "0/3 nodes are available: 1 Insufficient cpu, 1 node(s) had untolerated taint {dedicated: batch}, 1 node(s) were unschedulable.");
assert.equal(parked(settle(run(stuck, "kubectl uncordon node-1"))).length, 0);

/* drain: evicts, the ReplicaSets recreate elsewhere, the node stays cordoned */
const old = podsOn(base, "node-1").map((p) => p.name);
const drained = settle(run(base, "kubectl drain node-1"));
assert.equal(podsOn(drained, "node-1").length, 0);
assert.equal(drained.nodes[0].cordoned, true);
assert.deepEqual([of(drained, "web").length, of(drained, "api").length], [3, 2]);
assert.ok(!drained.pods.some((p) => old.includes(p.name)), "evicted pods are replaced, not moved");
assert.ok(drained.pods.every((p) => p.phase === "Running"));

/* drain refuses pods without a controller, but the cordon has already happened */
const bare = settle(run(base, "kubectl run solo --image=nginx --requests=cpu=100m"));
const home = pod(bare, "solo").node;
const refused = exec(bare, `kubectl drain ${home}`);
assert.equal(refused.ok, false);
assert.match(refused.out.join("\n"), /declare no controller \(use --force to override\): default\/solo/);
assert.deepEqual(refused.state.pods, bare.pods);
assert.equal(refused.state.nodes.find((n) => n.name === home).cordoned, true);
assert.equal(pod(settle(run(bare, `kubectl drain ${home} --force`)), "solo"), undefined);

/* taints: NoSchedule leaves running pods alone, NoExecute evicts them */
const soft = settle(run(base, "kubectl taint node node-1 maintenance=true:NoSchedule"));
assert.equal(podsOn(soft, "node-1").length, 3);
const hard = settle(run(base, "kubectl taint node node-1 maintenance=true:NoExecute"));
assert.equal(podsOn(hard, "node-1").length, 0);
assert.equal(podsOn(hard, "node-2").length, 6);
assert.equal(podsOn(settle(run(base, "kubectl taint node node-3 dedicated=batch:NoExecute")), "node-3").length, 0, "tolerating NoSchedule does not cover NoExecute");
assert.deepEqual(run(hard, "kubectl taint nodes node-1 maintenance:NoExecute-").nodes[0].taints, []);

/* deleting a pod: a ReplicaSet replaces it, a bare pod is just gone */
const victim = of(base, "web")[0].name;
const replaced = settle(run(base, `kubectl delete pod ${victim}`));
assert.equal(of(replaced, "web").length, 3);
assert.equal(pod(replaced, victim), undefined);
assert.equal(pod(settle(run(big, "kubectl delete -f big.yaml")), "big"), undefined);

/* a change in the middle of a cycle starts it over with a fresh look at the nodes */
let mid = tick(tick(tick(s0)));
assert.equal(mid.cycle.winner, "node-1");
mid = run(mid, "kubectl cordon node-1");
assert.equal(mid.cycle, null);
assert.equal(mid.queue.length, 2);
assert.deepEqual(nodesOf(settle(mid), "api"), ["node-2", "node-2"]);
let gone = run(tick(tick(s0)), `kubectl delete pod ${s0.queue[0]}`);
assert.equal(of(settle(gone), "api").length, 2);

/* no nodes at all */
const none = settle(["node-1", "node-2", "node-3"].reduce((c, n) => run(c, `kubectl delete node ${n}`), base));
assert.ok(parked(none).length > 0);
assert.equal(parked(none)[0].failed, "no nodes available to schedule pods");

/* names stay unique and nodes are never overbooked, whatever happens */
let walk = base;
for (const cmd of ["kubectl scale deploy/api --replicas=6", "kubectl drain node-2", "add-node", "kubectl uncordon node-2", "kubectl scale deploy/web --replicas=1", "kubectl taint node node-4 x=y:NoExecute", "kubectl delete node node-1", "kubectl create deployment idle --image=nginx --replicas=3"]) {
  walk = settle(run(walk, cmd));
  assert.equal(new Set(walk.pods.map((p) => p.name)).size, walk.pods.length, cmd);
  for (const n of walk.nodes) {
    const used = requested(walk, n.name);
    assert.ok(used.cpu <= n.cpu && used.mem <= n.mem, `${cmd}: ${n.name} is overbooked`);
  }
  for (const p of parked(walk)) assert.ok(walk.nodes.every((n) => filterNode(walk, p, n).length), `${cmd}: ${p.name} should have been placed`);
}

/* errors do not change the state */
for (const bad of [
  "kubectl cordon node-9",
  "kubectl drain nope",
  "kubectl taint node node-1 broken",
  "kubectl taint node node-1 a=b:Nope",
  "kubectl taint node node-1 missing-",
  "kubectl taint node node-3 dedicated=batch:NoSchedule",
  "kubectl label node node-2 disk=hdd",
  "kubectl label node node-9 disk=ssd",
  "kubectl apply -f nope.yaml",
  "kubectl apply -f constructor",
  "kubectl run big",
  "kubectl run big --image=nginx --requests=cpu=lots",
  "kubectl run Big --image=nginx",
  "kubectl scale deploy/api --replicas=99",
  "kubectl scale deploy/nope --replicas=1",
  "kubectl delete pod nope",
  "kubectl delete banana x",
  "kubectl get pods --wat",
  "kubectl bogus",
  "sudo reboot",
]) {
  const r = exec(base, bad);
  assert.equal(r.ok, false, bad);
  assert.equal(r.state, base, bad);
  assert.ok(r.out.length, bad);
}
for (const look of ["help", "ls", "cat ssd.yaml", "kubectl get pods -o wide", "kubectl get nodes --show-labels", "kubectl get events", "kubectl describe node node-3", "kubectl get deploy"]) {
  const r = exec(base, look);
  assert.ok(r.ok && r.out.length, look);
  assert.equal(r.state, base, look);
}

console.log("kube-scheduling: ok");
