// Runs the simulated cluster network in Node (needs Node 22.18+ so .ts files load without a build step).
import assert from "node:assert/strict";
import { DNS_IP, INGRESS, LAPTOP_IP, NODES, NODE_PORT_RANGE, WEB_LB_IP, endpoints, exec, initial, pick, tick, trace } from "../modules/kubernetes/networking/sim.ts";

const CURL = "kubectl exec client -- curl web";
const svc = (s, name = "web") => s.services.find((x) => x.name === name);
const pods = (s, app = "web") => s.pods.filter((p) => p.app === app);
const client = (s) => pods(s, "client")[0];
const places = (t) => t.hops.map((h) => h.at.replace(/^pod:(web|api)-.*/, "pod:$1"));
/** runs commands that must all work and returns the last result */
const run = (s, ...cmds) => {
  let r = { state: s };
  for (const cmd of cmds) {
    r = exec(r.state, cmd);
    assert.ok(r.ok, `${cmd}: ${r.out}`);
  }
  return r;
};

const start = initial();
assert.deepEqual(start, initial(), "the first state is always the same");
assert.equal(pods(start).length, 3);
assert.deepEqual([...new Set(pods(start).map((p) => p.node))].sort(), ["node-1", "node-2"], "web pods run on both nodes");
assert.equal(new Set(start.pods.map((p) => p.ip)).size, start.pods.length, "every pod has its own IP");

/* ---------- curl by name: DNS, ClusterIP, rewrite, pod, and back ---------- */
{
  const { state, trace: t, out } = run(start, CURL);
  const vip = `${svc(start).clusterIP}:80`;
  const pod = start.pods.find((p) => p.name === t.pod);
  const target = `${pod.ip}:8080`;
  assert.deepEqual(places(t), ["pod:client", "pod:coredns", "pod:client", "rules:node-1", "pod:web", "rules:node-1", "pod:client"]);
  const [ask, answer, send, rewrite, arrive, undo, done] = t.hops;
  assert.deepEqual([ask.src, ask.dst], [client(start).ip, `${DNS_IP}:53`]);
  assert.ok(answer.reply && answer.why.includes(svc(start).clusterIP), "DNS answers with the ClusterIP");
  assert.deepEqual([send.src, send.dst], [client(start).ip, vip], "the client addresses the virtual IP");
  assert.deepEqual([rewrite.wasDst, rewrite.dst], [vip, target], "the client's node swaps port 80 on the ClusterIP for targetPort on a pod");
  assert.deepEqual([rewrite.src, rewrite.wasSrc], [client(start).ip, undefined], "inside the cluster the sender is not changed");
  assert.deepEqual([arrive.src, arrive.dst], [client(start).ip, target]);
  assert.deepEqual([undo.wasSrc, undo.src, undo.dst], [target, vip, client(start).ip], "the reply gets the ClusterIP back as sender");
  assert.equal(done.src, vip);
  assert.ok(t.outcome.ok && t.hops.every((h) => h.ok && h.why && h.title));
  assert.match(out[0], new RegExp(`Hello from ${pod.name}`));
  assert.equal(state.pods.find((p) => p.name === pod.name).hits, 1, "the pod counts its connection");
  assert.deepEqual(trace(start, t.request), t, "the same state gives the same trace");

  // no hop ever visits the Service: it is a rule, not a place
  assert.ok(!t.hops.some((h) => h.at.includes("svc")));
}

// every way to write the name works, and so does the ClusterIP itself (without the DNS hops)
for (const host of ["web.default", "web.default.svc", "http://web.default.svc.cluster.local/", "web:80"]) assert.ok(run(start, `kubectl exec client -- curl ${host}`).trace.outcome.ok, host);
assert.deepEqual(places(run(start, "kubectl exec client -- curl 10.96.40.12").trace), ["pod:client", "rules:node-1", "pod:web", "rules:node-1", "pod:client"]);

/* ---------- spreading ---------- */
{
  const first = run(start, CURL);
  const second = run(first.state, CURL);
  assert.notEqual(second.trace.pod, first.trace.pod, "curl again reaches another pod");
  const picks = Array.from({ length: 20 }, (_, i) => pick(i, 3));
  assert.ok(picks.some((p, i) => i && p === picks[i - 1]), "random-ish: the same pod can come up twice in a row, unlike round robin");
  const loop = run(start, "for i in $(seq 20); do kubectl exec client -- curl -s web; done | sort | uniq -c");
  const hits = pods(loop.state).map((p) => p.hits);
  assert.equal(hits.reduce((a, b) => a + b), 20);
  assert.ok(hits.every((h) => h > 0) && new Set(hits).size > 1, `all pods get some, not evenly: ${hits}`);
  assert.equal(loop.out.length, 3);
}

/* ---------- readiness ---------- */
{
  const down = pods(start)[0];
  const r = run(start, `kubectl exec ${down.name} -- rm /tmp/ready`);
  assert.ok(r.state.pods.some((p) => p.name === down.name), "the unready pod keeps running");
  assert.ok(!endpoints(r.state, svc(r.state)).some((p) => p.name === down.name), "it is not an endpoint");
  let s = r.state;
  for (let i = 0; i < 20; i++) {
    const c = run(s, CURL);
    assert.notEqual(c.trace.pod, down.name, "an unready pod gets no Service traffic");
    s = c.state;
  }
  assert.ok(run(s, `kubectl exec client -- curl ${down.ip}:8080`).trace.outcome.ok, "it still answers on its own address");
  assert.equal(endpoints(run(s, `kubectl exec ${down.name} -- touch /tmp/ready`).state, svc(s)).length, 3, "ready again, back in the list");
  assert.match(run(s, "kubectl describe svc web").out.join("\n"), new RegExp(`Endpoints: +${pods(s)[1].ip}:8080`));

  // all pods unready: same refusal as an empty list, with a different reason
  const none = pods(start).reduce((acc, p) => run(acc, `kubectl exec ${p.name} -- rm /tmp/ready`).state, start);
  const failed = exec(none, CURL);
  assert.equal(failed.trace.outcome.kind, "no-endpoints");
  assert.match(failed.trace.hops.at(-1).why, /none is ready/);
}

/* ---------- failures: each one stops somewhere else ---------- */
const failure = (s, cmd, kind, at, text) => {
  const r = exec(s, cmd);
  const lastHop = r.trace.hops.at(-1);
  assert.equal(r.ok, false, cmd);
  assert.equal(r.trace.outcome.kind, kind, cmd);
  assert.equal(places(r.trace).at(-1), at, `${cmd} stops at`);
  assert.equal(lastHop.ok, false);
  assert.match(r.out.join("\n"), text, cmd);
  return r;
};
failure(start, "kubectl exec client -- curl wbe", "dns", "pod:coredns", /\(6\) Could not resolve host: wbe[\s\S]*exit code 6/);
failure(start, "kubectl exec client -- curl web:8080", "no-port", "rules:node-1", /\(28\).*timed out/i);
failure(start, "curl web", "dns", "laptop", /\(6\) Could not resolve host/);
failure(start, "curl -m 5 http://10.96.40.12", "no-route", "lost", /\(28\) Connection timed out after 5002/);
failure(start, `curl ${pods(start)[0].ip}:8080`, "no-route", "lost", /\(28\)/);
failure(start, "curl http://192.168.1.11:30080", "node-refused", "rules:node-1", /\(7\).*refused/);

const noMatch = exec(start, `kubectl set selector svc web app=webb && ${CURL}`);
assert.equal(noMatch.trace.outcome.kind, "no-endpoints");
assert.deepEqual(noMatch.log.map((l) => l.ok), [true, false], "the change worked, the request failed");
assert.match(noMatch.trace.hops.at(-1).why, /No pod has the label app=webb/);
assert.equal(noMatch.service, "web", "the change names the Service it touched");
assert.match(noMatch.out.join("\n"), /\(7\).*refused/);
assert.equal(pods(noMatch.state).length, 3, "the pods are still running");
assert.ok(run(noMatch.state, `kubectl set selector svc web app=web && ${CURL}`).trace.outcome.ok, "fixing the selector fixes it");

const TARGET = (port) => `kubectl patch svc web -p '{"spec":{"ports":[{"port":80,"targetPort":${port}}]}}'`;
const wrongPort = run(start, TARGET(9090)).state;
assert.equal(endpoints(wrongPort, svc(wrongPort)).length, 3, "the endpoint list looks healthy");
const refused = failure(wrongPort, CURL, "pod-refused", "pod:web", /\(7\).*refused/);
assert.ok(refused.trace.hops.at(-1).dst.endsWith(":9090"));

/* ---------- from outside ---------- */
{
  const np = run(start, `kubectl patch svc web -p '{"spec":{"type":"NodePort"}}'`).state;
  const port = svc(np).nodePort;
  assert.ok(port >= NODE_PORT_RANGE[0] && port <= NODE_PORT_RANGE[1]);
  assert.equal(svc(np).clusterIP, svc(start).clusterIP, "changing the type keeps the ClusterIP");
  for (const node of NODES) {
    const t = run(np, `curl http://${node.ip}:${port}`).trace;
    assert.deepEqual(places(t), ["laptop", `rules:${node.name}`, "pod:web", `rules:${node.name}`, "laptop"], "every node takes the request");
    const [, rewrite, arrive, undo, done] = t.hops;
    assert.deepEqual([rewrite.wasSrc, rewrite.src], [LAPTOP_IP, node.ip], "the node hides the caller behind its own address");
    assert.deepEqual([rewrite.wasDst, arrive.dst.split(":")[1]], [`${node.ip}:${port}`, "8080"]);
    assert.deepEqual([undo.src, undo.dst, done.src], [`${node.ip}:${port}`, LAPTOP_IP, `${node.ip}:${port}`]);
  }
  for (const [bad, text] of [[8080, /range of valid ports is 30000-32767/], [29999, /range/], [32768, /range/], [INGRESS.nodePort, /already allocated/]]) {
    const r = exec(np, `kubectl patch svc web -p '{"spec":{"ports":[{"port":80,"nodePort":${bad}}]}}'`);
    assert.ok(!r.ok && r.state === np);
    assert.match(r.out[0], text);
  }
  assert.ok(run(np, `kubectl patch svc web -p '{"spec":{"ports":[{"port":80,"nodePort":32767}]}}'`, "curl 192.168.1.12:32767").trace.outcome.ok);

  const lb = run(np, `kubectl patch svc web -p '{"spec":{"type":"LoadBalancer"}}'`).state;
  const t = run(lb, `curl http://${WEB_LB_IP}`).trace;
  assert.deepEqual(places(t).map((p) => p.replace(/node-\d/, "node")), ["laptop", "lb", "rules:node", "pod:web", "rules:node", "lb", "laptop"]);
  assert.ok(t.hops[1].dst.endsWith(`:${port}`), "the load balancer forwards to the nodePort");
  assert.equal(t.hops.at(-1).src, `${WEB_LB_IP}:80`);

  const back = run(lb, `kubectl patch svc web -p '{"spec":{"type":"ClusterIP"}}'`).state;
  assert.equal(svc(back).nodePort, undefined);
  failure(back, `curl http://${WEB_LB_IP}`, "no-route", "lost", /timed out/i);
}

/* ---------- Ingress ---------- */
{
  const url = `http://${INGRESS.host}`;
  const app = (path) => run(start, `curl ${url}${path}`).trace.pod.split("-")[0];
  assert.deepEqual(["/", "/cart", "/apiary", "/api", "/api/orders"].map(app), ["web", "web", "web", "api", "api"], "the path picks the Service, on whole path parts");
  const t = run(start, `curl ${url}/api`).trace;
  assert.deepEqual(places(t), ["laptop", "lb", "rules:node-1", "pod:ingress", "pod:api", "pod:ingress", "laptop"]);
  assert.ok(!t.hops.some((h) => h.dst.startsWith(svc(start, "api").clusterIP)), "the controller goes straight to a pod, not to the ClusterIP");
  assert.equal(t.hops[4].src, pods(start, "ingress")[0].ip, "the pod sees the controller as the sender");
  assert.ok(run(start, `curl -H "Host: ${INGRESS.host}" http://${INGRESS.lbIP}/api`).trace.pod.startsWith("api-"));
  failure(start, `curl http://${INGRESS.lbIP}/`, "http-404", "pod:ingress", /404/);
  failure(noMatch.state, `curl ${url}/`, "http-503", "pod:ingress", /503/);
  failure(wrongPort, `curl ${url}/`, "http-502", "pod:ingress", /502/);
}

/* ---------- pods come and go, the ClusterIP stays ---------- */
{
  const old = pods(start)[0];
  const r = run(start, `kubectl delete pod ${old.name}`);
  const fresh = pods(r.state).find((p) => p.starting);
  assert.equal(pods(r.state).length, 3, "the pod is replaced");
  assert.ok(!r.state.pods.some((p) => p.name === old.name || p.ip === old.ip), "old name and old IP are gone");
  assert.equal(svc(r.state).clusterIP, svc(start).clusterIP);
  assert.equal(endpoints(r.state, svc(r.state)).length, 2, "the new pod is not an endpoint until it is ready");
  assert.ok(run(r.state, CURL).trace.outcome.ok, "clients keep working meanwhile");
  const s = tick(r.state);
  assert.ok(endpoints(s, svc(s)).some((p) => p.name === fresh.name));
  assert.equal(tick(s), s, "nothing left to do");
  failure(s, `kubectl exec client -- curl ${old.ip}:8080`, "no-route", "pod:client", /\(28\)/);

  const four = tick(run(s, "kubectl scale deploy/web --replicas=4").state);
  assert.equal(endpoints(four, svc(four)).length, 4);
  assert.ok(NODES.every((n) => four.pods.filter((p) => p.node === n.name).length <= 4), "both nodes still fit the picture");
  const zero = run(s, "kubectl scale deploy/web --replicas=0").state;
  assert.equal(exec(zero, CURL).trace.outcome.kind, "no-endpoints");
}

/* ---------- commands that only look, and commands that are wrong, change nothing ---------- */
const same = (cmd, ok) => {
  const r = exec(start, cmd);
  assert.equal(r.ok, ok, `${cmd}: ${r.out}`);
  assert.equal(r.state, start, `${cmd} leaves the state alone`);
  assert.ok(r.out.length, `${cmd} says something`);
};
for (const cmd of ["help", "kubectl get pods", "kubectl get pods -o wide", "kubectl get pods -A", "kubectl get svc", "kubectl get nodes", "kubectl get ingress", "kubectl get endpoints", "kubectl get endpointslices", "kubectl describe svc/web", "kubectl exec client -- nslookup web"]) same(cmd, true);
for (const cmd of [
  "ls",
  "curl",
  "curl --bogus web",
  "curl http://web:99999",
  "kubectl bogus",
  "kubectl get gizmos",
  "kubectl delete pod nope",
  "kubectl delete pod client",
  "kubectl delete svc web",
  "kubectl scale deploy/web --replicas=9",
  "kubectl scale deploy/web --replicas=",
  "kubectl scale deploy/nope --replicas=1",
  "kubectl set selector svc nope app=web",
  "kubectl set selector svc web app",
  "kubectl exec client",
  "kubectl exec client curl web",
  "kubectl exec nope -- curl web",
  `kubectl exec ${pods(start)[0].name} -- curl web`,
  "kubectl exec client -- nslookup nope",
  "kubectl patch svc web -p '{nope}'",
  "kubectl patch svc web -p '{\"spec\":{\"type\":\"Magic\"}}'",
  "kubectl patch svc web -p '{\"spec\":{\"ports\":[{\"port\":80,\"nodePort\":30080}]}}'",
  "kubectl patch svc web -p '{\"spec\":{\"ports\":[{\"port\":0}]}}'",
  "kubectl patch svc nope -p '{\"spec\":{}}'",
  "kubectl patch svc web -p '{\"spec\"",
  "kubectl get pods 'open",
  "kubectl get pods && ",
  "for i in $(seq 900); do kubectl exec client -- curl web; done",
]) same(cmd, false);

console.log("kube-networking: ok");
