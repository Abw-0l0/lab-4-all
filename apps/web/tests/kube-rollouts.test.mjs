// Runs the simulated Deployment controller in Node (needs Node 22.18+ so .ts files load without a build step).
import assert from "node:assert/strict";
import { DEADLINE, bounds, currentSet, demo, exec, settle, start, status, tick } from "../modules/kubernetes/rollouts/sim.ts";

const run = (s, cmd) => {
  const res = exec(s, cmd);
  assert.ok(res.ok, `${cmd}: ${res.out.join(" ")}`);
  return res.state;
};
const patch = (s, strategy) => run(s, `kubectl patch deploy/web -p '${JSON.stringify({ spec: { strategy } })}'`);
/** every state from now until nothing changes */
const play = (s, max = 300) => {
  const seen = [];
  for (let cur = s; ; ) {
    const next = tick(cur);
    if (next === cur) return seen;
    seen.push(next);
    cur = next;
    assert.ok(seen.length < max, "the controller settles");
  }
};
const last = (list) => list[list.length - 1];
const bySet = (s, image) => s.replicaSets.find((r) => r.image === image);

/** both bounds, the pod counts of every ReplicaSet and the traffic must agree in one state */
function check(s, label) {
  const { max, min } = bounds(s);
  const st = status(s);
  assert.ok(st.total <= max, `${label} step ${s.step}: ${st.total} pods, at most ${max}`);
  assert.ok(st.ready >= min, `${label} step ${s.step}: ${st.ready} ready, at least ${min}`);
  for (const r of s.replicaSets) assert.equal(s.pods.filter((p) => p.owner === r.name && p.phase !== "terminating").length, r.replicas, `${label}: ${r.name} has the pods it wants`);
  const serving = new Set(s.pods.filter((p) => p.phase === "ready").map((p) => p.image.slice(4)));
  for (const a of last(s.traffic).answers) assert.ok(serving.size ? serving.has(a) : a === null, `${label}: only ready pods answer`);
}

// percentages: surge rounds up, unavailable rounds down, both 0 means one pod may be unavailable
const limits = (replicas, maxSurge, maxUnavailable) => {
  const { surge, unavailable } = bounds({ replicas, strategy: { type: "RollingUpdate", maxSurge, maxUnavailable } });
  return [surge, unavailable];
};
assert.deepEqual(limits(4, "25%", "25%"), [1, 1]);
assert.deepEqual(limits(10, "25%", "25%"), [3, 2]);
assert.deepEqual(limits(3, "25%", "25%"), [1, 0]);
assert.deepEqual(limits(3, 0, "25%"), [0, 1]);
assert.deepEqual(limits(2, 0, 5), [0, 2]);

// the bounds hold at every tick: a good update, a bad image, an undo, and an update on top of an unfinished one
let ticks = 0;
for (const replicas of [1, 2, 3, 4, 7, 10]) {
  for (const maxSurge of [0, 1, 3, "25%", "100%"]) {
    for (const maxUnavailable of [0, 1, 2, "25%", "50%", "100%"]) {
      if (maxSurge === 0 && maxUnavailable === 0) continue;
      const label = `replicas ${replicas}, surge ${maxSurge}, unavailable ${maxUnavailable}`;
      const ready = settle(run(patch(start(), { rollingUpdate: { maxSurge, maxUnavailable } }), `kubectl scale deploy/web --replicas=${replicas}`));
      assert.equal(status(ready).ready, replicas, label);

      const good = play(run(ready, "kubectl set image deploy/web web=web:v2"));
      good.forEach((s) => check(s, label));
      assert.deepEqual(status(last(good)), { total: replicas, updated: replicas, ready: replicas }, label);
      if (bounds(ready).min > 0) assert.equal(last(good).failed, 0, `${label}: no request fails`);

      const bad = play(run(last(good), "kubectl set image deploy/web web=web:v99"));
      bad.forEach((s) => check(s, label));
      assert.equal(last(bad).progress, "exceeded", label);
      const back = play(run(last(bad), "kubectl rollout undo deploy/web"));
      back.forEach((s) => check(s, label));
      assert.deepEqual(status(last(back)), { total: replicas, updated: replicas, ready: replicas }, label);

      for (const wait of [1, 2, 3, 4]) {
        let mid = run(last(good), "kubectl set image deploy/web web=web:bug");
        for (let i = 0; i < wait; i++) mid = tick(mid);
        const over = play(run(mid, "kubectl set image deploy/web web=web:v3"));
        over.forEach((s) => check(s, `${label}, rollover`));
        assert.equal(status(last(over)).updated, replicas, label);
        ticks += over.length;
      }
      ticks += good.length + bad.length + back.length;
    }
  }
}
assert.ok(ticks > 5000, "enough states were checked");

// a good update makes a second ReplicaSet and keeps the old one at 0
let s = run(start(), "kubectl set image deploy/web web=web:v2");
assert.equal(s.replicaSets.length, 1, "the controller acts on the next tick, not in kubectl");
s = tick(s);
assert.deepEqual(s.replicaSets.map((r) => [r.image, r.revision, r.replicas]), [["web:v1", 1, 4], ["web:v2", 2, 1]]);
const mixed = play(s);
assert.ok(mixed.some((x) => new Set(last(x.traffic).answers).size === 2), "both versions answer during the rollout");
s = last(mixed);
assert.deepEqual(s.replicaSets.map((r) => [r.image, r.revision, r.replicas]), [["web:v1", 1, 0], ["web:v2", 2, 4]]);
assert.equal(s.progress, "available");
assert.equal(tick(s), s, "a settled state comes back unchanged");

// no old pod is removed before a new one is ready when maxUnavailable is 0
let strict = patch(start(), { rollingUpdate: { maxSurge: 1, maxUnavailable: 0 } });
for (const x of play(run(strict, "kubectl set image deploy/web web=web:v2"))) {
  const fresh = x.pods.filter((p) => p.image === "web:v2" && p.phase === "ready").length;
  assert.ok(bySet(x, "web:v1").replicas >= 4 - fresh, "readiness gates every step");
}

// bad image and failing probe: the rollout stalls, old pods keep serving, nothing rolls back by itself
for (const [image, phase] of [["web:v99", "pullerr"], ["nginx:1.27", "pullerr"], ["web:bug", "probefail"]]) {
  const states = play(run(s, `kubectl set image deploy/web web=${image}`));
  const stuck = last(states);
  assert.equal(stuck.progress, "exceeded", image);
  assert.equal(stuck.image, image, "the Deployment keeps the bad template");
  assert.ok(stuck.pods.filter((p) => p.image === image).every((p) => p.phase === phase));
  assert.equal(status(stuck).ready, 3, "old pods keep serving");
  assert.equal(stuck.failed, 0, "users notice nothing");
  assert.ok(states.filter((x) => x.idle > 0).length >= DEADLINE - 1);
  const st = exec(stuck, "kubectl rollout status deploy/web");
  assert.deepEqual([st.ok, st.out[0]], [false, 'error: deployment "web" exceeded its progress deadline']);

  // undo uses the old ReplicaSet again, under a new revision number
  const v2 = bySet(stuck, "web:v2");
  const undone = last(play(run(stuck, "kubectl rollout undo deploy/web")));
  assert.equal(undone.image, "web:v2");
  assert.equal(undone.replicaSets.length, stuck.replicaSets.length, "no ReplicaSet is added");
  assert.equal(currentSet(undone).name, v2.name);
  assert.deepEqual([v2.revision, currentSet(undone).revision, currentSet(undone).past], [2, 4, [2]]);
  assert.equal(undone.progress, "available");
  assert.deepEqual(exec(undone, "kubectl rollout history deploy/web").out.slice(2).map((l) => l.split(" ")[0]), ["1", "3", "4"], "revision 2 became revision 4");
}

// --to-revision, and undo twice goes back and forth
let u = last(play(run(s, "kubectl set image deploy/web web=web:v3")));
u = last(play(run(u, "kubectl rollout undo deploy/web --to-revision=1")));
assert.deepEqual([u.image, currentSet(u).revision], ["web:v1", 4]);
u = last(play(run(u, "kubectl rollout undo deploy/web")));
assert.deepEqual([u.image, currentSet(u).revision], ["web:v3", 5]);
const same = exec(u, "kubectl rollout undo deploy/web --to-revision=5");
assert.equal(same.state, u);
assert.match(same.out[0], /skipped rollback/);

// unhealthy old pods are cleaned up first: after an undo the broken pods leave before any healthy one
const broken = settle(run(s, "kubectl set image deploy/web web=web:v99"));
const first = tick(run(broken, "kubectl rollout undo deploy/web"));
assert.equal(bySet(first, "web:v99").replicas, 0);
assert.equal(status(first).ready, 3);

// scaling and changing the strategy make no revision
for (const cmd of ["kubectl scale deploy/web --replicas=6", "kubectl scale deploy web --replicas 2", "kubectl scale deploy/web --replicas=0", `kubectl patch deploy/web -p '{"spec":{"strategy":{"rollingUpdate":{"maxSurge":2}}}}'`]) {
  const x = settle(run(s, cmd));
  assert.deepEqual(x.replicaSets.map((r) => r.revision), [1, 2], cmd);
  assert.equal(status(x).ready, x.replicas, cmd);
}

// scaling in the middle of a rollout shares the difference between the ReplicaSets and still finishes
let mid = settle(run(patch(start(), { rollingUpdate: { maxSurge: 3, maxUnavailable: 2 } }), "kubectl scale deploy/web --replicas=6"));
mid = settle(run(mid, "kubectl set image deploy/web web=web:v99"));
assert.deepEqual(mid.replicaSets.map((r) => r.replicas), [4, 5]);
mid = tick(run(mid, "kubectl scale deploy/web --replicas=10"));
assert.deepEqual(mid.replicaSets.map((r) => r.replicas), [6, 7], "13 pods allowed, shared in proportion");
assert.equal(status(settle(run(mid, "kubectl rollout undo deploy/web"))).updated, 10);

// pause stops replacing pods, collects changes, and blocks undo; resume finishes in one new revision
let p = run(s, "kubectl rollout pause deploy/web");
p = settle(run(p, "kubectl set image deploy/web web=web:v3"));
p = settle(run(p, "kubectl set image deploy/web web=web:v4"));
assert.equal(p.replicaSets.length, 2, "a paused Deployment starts no rollout");
assert.equal(status(p).ready, 4);
assert.equal(settle(run(p, "kubectl scale deploy/web --replicas=5")).pods.length, 5, "scaling still works while paused");
assert.equal(exec(p, "kubectl rollout undo deploy/web").ok, false);
assert.equal(exec(p, "kubectl rollout pause deploy/web").ok, false);
p = last(play(run(p, "kubectl rollout resume deploy/web")));
assert.deepEqual(p.replicaSets.map((r) => r.image), ["web:v1", "web:v2", "web:v4"], "two changes became one revision");
assert.equal(p.progress, "available");
const half = settle(run(demo(), "kubectl rollout pause deploy/web"));
assert.ok(half.replicaSets.every((r) => r.replicas > 0), "a pause half way keeps both versions");
assert.ok(status(half).total <= bounds(half).max);
assert.notEqual(half.progress, "exceeded", "the deadline does not run while paused");
assert.equal(settle(run(half, "kubectl rollout resume deploy/web")).progress, "available");

// Recreate: all old pods stop first, so there is a moment without any pod
const re = play(run(patch(s, { type: "Recreate", rollingUpdate: null }), "kubectl set image deploy/web web=web:v3"));
assert.ok(re.some((x) => status(x).ready === 0), "Recreate has a gap");
assert.ok(last(re).failed > 0, "requests fail in the gap");
for (const x of re) {
  const live = new Set(x.pods.filter((q) => q.phase !== "terminating").map((q) => q.image));
  assert.ok(live.size <= 1, "Recreate never runs two versions together");
}
assert.deepEqual(status(last(re)), { total: 4, updated: 4, ready: 4 });
const down = last(play(run(last(re), "kubectl set image deploy/web web=web:v99")));
assert.deepEqual([down.progress, status(down).ready], ["exceeded", 0], "with Recreate a bad image takes everything down");
assert.equal(patch(last(re), { type: "RollingUpdate" }).strategy.maxSurge, "25%");

// ReplicaSets beyond the history limit are removed
let h = start();
for (const v of [2, 3, 4, 5, 6, 7, 8, 9]) h = settle(run(h, `kubectl set image deploy/web web=web:v${v}`));
for (const image of ["a", "b", "c", "d"]) h = settle(run(h, `kubectl set image deploy/web web=${image}`));
h = settle(run(h, "kubectl set image deploy/web web=web:v9"));
assert.equal(h.replicaSets.length, 11, "the current ReplicaSet and 10 old ones");

// the opening state is the same every time and shows a rollout half way
assert.deepEqual(demo(), demo());
assert.ok(demo().replicaSets.every((r) => r.replicas > 0));
assert.equal(settle(demo()).progress, "available");

// commands that only read, and commands that fail, leave the state unchanged
for (const cmd of ["help", "kubectl", "kubectl get pods", "kubectl get rs", "kubectl get deploy", "kubectl rollout status deploy/web", "kubectl rollout history deployment web --revision=1", "kubectl set image deploy/web web=web:v2"]) {
  const res = exec(s, cmd);
  assert.ok(res.ok && res.out.length > 0, cmd);
  assert.equal(res.state, s, cmd);
}
for (const cmd of [
  "kubectl bogus",
  "kubectl get nodes",
  "kubectl get",
  "kubectl set image deploy/web",
  "kubectl set image deploy/web api=web:v3",
  "kubectl set image deploy/web web=web:v3 web=web:v4",
  "kubectl set image deploy/shop web=web:v3",
  "kubectl set image pod/web web=web:v3",
  "kubectl set image deploy/web web=WEB:v3",
  "kubectl set env deploy/web A=1",
  "kubectl scale deploy/web",
  "kubectl scale deploy/web --replicas=-1",
  "kubectl scale deploy/web --replicas=11",
  "kubectl scale deploy/web --replicas=two",
  "kubectl scale deploy/web --count=2",
  "kubectl rollout",
  "kubectl rollout restart deploy/web",
  "kubectl rollout resume deploy/web",
  "kubectl rollout undo deploy/web --to-revision=9",
  "kubectl rollout undo deploy/web --to-revision=x",
  "kubectl rollout undo",
  "kubectl rollout history deploy/web --revision=9",
  "kubectl patch deploy/web",
  "kubectl patch deploy/web -p '{oops}'",
  "kubectl patch deploy/web -p '{\"spec\":{\"paused\":true}}'",
  "kubectl patch deploy/web -p '{\"spec\":{\"strategy\":{\"type\":\"Recreate\"}}}'",
  "kubectl patch deploy/web -p '{\"spec\":{\"strategy\":{\"type\":\"BlueGreen\"}}}'",
  "kubectl patch deploy/web -p '{\"spec\":{\"strategy\":{\"rollingUpdate\":{\"maxSurge\":0,\"maxUnavailable\":0}}}}'",
  "kubectl patch deploy/web -p '{\"spec\":{\"strategy\":{\"rollingUpdate\":{\"maxSurge\":\"0%\",\"maxUnavailable\":0}}}}'",
  "kubectl patch deploy/web -p '{\"spec\":{\"strategy\":{\"rollingUpdate\":{\"maxSurge\":\"2\"}}}}'",
  "kubectl patch deploy/web -p '{\"spec\":{\"strategy\":{\"rollingUpdate\":{\"maxUnavailable\":\"120%\"}}}}'",
  "kubectl patch deploy/web -p '{\"spec\":",
]) {
  const res = exec(s, cmd);
  assert.equal(res.ok, false, cmd);
  assert.ok(res.out[0], cmd);
  assert.equal(res.state, s, cmd);
}
assert.equal(exec(start(), "kubectl rollout undo deploy/web").out[0], 'error: no rollout history found for deployment "web"');

console.log("kube-rollouts: ok");
