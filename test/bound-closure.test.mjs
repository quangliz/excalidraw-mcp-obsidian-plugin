import { it } from "node:test";
import assert from "node:assert/strict";
import { collectBoundElementClosure } from "../src/plugin/ea-adapter.ts";

/** The previous O(V · N) implementation, kept as the reference. */
function referenceClosure(elements, seedIds) {
  const byId = new Map();
  for (const el of elements) if (!el.isDeleted) byId.set(el.id, el);
  const visited = new Set();
  const queue = [];
  for (const id of seedIds) {
    if (byId.has(id) && !visited.has(id)) {
      visited.add(id);
      queue.push(id);
    }
  }
  while (queue.length > 0) {
    const currentId = queue.shift();
    const current = byId.get(currentId);
    if (!current) continue;
    for (const ref of current.boundElements ?? []) {
      if (byId.has(ref.id) && !visited.has(ref.id)) {
        visited.add(ref.id);
        queue.push(ref.id);
      }
    }
    for (const candidate of byId.values()) {
      if (visited.has(candidate.id)) continue;
      if (candidate.containerId === currentId) {
        visited.add(candidate.id);
        queue.push(candidate.id);
      } else if (current.type === "frame" && candidate.frameId === currentId) {
        visited.add(candidate.id);
        queue.push(candidate.id);
      }
    }
  }
  return visited;
}

function randomScene(seed, count) {
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed / 2 ** 31;
  };
  const pick = () => `e${Math.floor(rand() * count)}`;
  return Array.from({ length: count }, (_, i) => {
    const el = { id: `e${i}`, type: rand() < 0.1 ? "frame" : "rectangle" };
    if (rand() < 0.3) el.containerId = pick();
    if (rand() < 0.3) el.frameId = pick();
    if (rand() < 0.2) el.boundElements = [{ id: pick(), type: "arrow" }];
    if (rand() < 0.05) el.isDeleted = true;
    return el;
  });
}

it("matches the reference closure, including its visiting order", () => {
  for (let seed = 1; seed <= 30; seed++) {
    const scene = randomScene(seed, 200);
    const seeds = [`e${seed % 200}`, `e${(seed * 7) % 200}`];
    assert.deepEqual(
      [...collectBoundElementClosure(scene, seeds)],
      [...referenceClosure(scene, seeds)],
    );
  }
});

it("handles a frame holding thousands of elements in linear time", () => {
  const scene = [{ id: "frame", type: "frame" }];
  for (let i = 0; i < 5000; i++) {
    scene.push({ id: `r${i}`, type: "rectangle", frameId: "frame", boundElements: [{ id: `t${i}`, type: "text" }] });
    scene.push({ id: `t${i}`, type: "text", containerId: `r${i}`, frameId: "frame" });
  }
  const start = performance.now();
  const closure = collectBoundElementClosure(scene, ["frame"]);
  const ms = performance.now() - start;
  assert.equal(closure.size, scene.length);
  assert.ok(ms < 100, `closure took ${ms.toFixed(1)} ms`);
});
