import { expect, test, type Page } from '@playwright/test';

/**
 * The flow that matters: delete a pod, and assert the replacement appears under
 * the same ReplicaSet.
 *
 * That is the one behaviour where a name-keyed graph, a rebuild-on-delta canvas,
 * or a broken ownerReference walk would all still *look* fine in a screenshot
 * while being wrong. So the assertions go through the graph the client actually
 * holds, reading it from the live Cytoscape instance rather than from the DOM.
 */

interface CanvasProbe {
  nodes: { id: string; kind: string; name: string; parent?: string }[];
  edges: { id: string; source: string; target: string; classes: string }[];
}

declare global {
  interface Window {
    __kcProbe?: () => CanvasProbe;
  }
}

async function probe(page: Page): Promise<CanvasProbe> {
  return page.evaluate(() => {
    const probeFn = window.__kcProbe;
    if (!probeFn) throw new Error('canvas probe is not installed');
    return probeFn();
  });
}

async function waitForGraph(page: Page): Promise<void> {
  await expect
    .poll(async () => (await probe(page)).nodes.length, { message: 'graph never arrived' })
    .toBeGreaterThan(0);
}

/** uid of the ReplicaSet that owns `podId`, via the ownership edge. */
function ownerOf(graph: CanvasProbe, podId: string): string | undefined {
  return graph.edges.find((e) => e.classes.includes('ownership') && e.target === podId)?.source;
}

test.describe('live graph', () => {
  test('a deleted pod is replaced under the same ReplicaSet', async ({ page }) => {
    await page.goto('/');
    await waitForGraph(page);

    const before = await probe(page);
    const doomed = before.nodes.find((n) => n.kind === 'Pod' && n.name === 'web-7d9b-aaaa');
    expect(doomed, 'the fixture pod should be on the canvas').toBeTruthy();

    const replicaSet = ownerOf(before, doomed!.id);
    expect(replicaSet, 'the pod should have an ownership edge from its ReplicaSet').toBeTruthy();

    // the ReplicaSet is itself owned by the Deployment — the chain, not a shortcut
    const deploymentEdge = before.edges.find(
      (e) => e.classes.includes('ownership') && e.target === replicaSet,
    );
    expect(deploymentEdge, 'Deployment -> ReplicaSet edge should exist').toBeTruthy();
    expect(
      before.edges.some((e) => e.source === deploymentEdge!.source && e.target === doomed!.id),
      'there must be no shortcut edge straight from the Deployment to the pod',
    ).toBe(false);

    // delete it, and let the controller create a replacement
    await page.request.post('/__fixture/delete-pod', { data: { name: 'web-7d9b-aaaa' } });
    await expect
      .poll(async () => (await probe(page)).nodes.some((n) => n.id === doomed!.id))
      .toBe(false);

    await page.request.post('/__fixture/replace-pod', {
      data: { name: 'web-7d9b-cccc', node: 'node-a' },
    });

    await expect
      .poll(async () => (await probe(page)).nodes.some((n) => n.name === 'web-7d9b-cccc'), {
        message: 'the replacement pod never appeared',
      })
      .toBe(true);

    const after = await probe(page);
    const replacement = after.nodes.find((n) => n.name === 'web-7d9b-cccc');
    expect(replacement).toBeTruthy();

    // the actual assertion: same ReplicaSet, new uid
    expect(ownerOf(after, replacement!.id)).toBe(replicaSet);
    expect(replacement!.id).not.toBe(doomed!.id);

    // and it landed inside the node that hosts it, not floating
    const nodeContainer = after.nodes.find((n) => n.kind === 'Node' && n.name === 'node-a');
    expect(replacement!.parent).toBe(nodeContainer!.id);
  });

  test('a Service selecting a pod with no endpoint shows a stale edge', async ({ page }) => {
    await page.goto('/');
    await waitForGraph(page);

    // the fixture removes the endpoint along with the pod, so adding a pod back
    // without an endpoint entry is exactly the stale case
    await page.request.post('/__fixture/replace-pod', {
      data: { name: 'web-7d9b-dddd', node: 'node-b' },
    });

    await expect
      .poll(async () => {
        const graph = await probe(page);
        const pod = graph.nodes.find((n) => n.name === 'web-7d9b-dddd');
        if (!pod) return false;
        return graph.edges.some(
          (e) => e.target === pod.id && e.classes.includes('selection-stale'),
        );
      }, { message: 'the stale selection edge never appeared' })
      .toBe(true);
  });
});
