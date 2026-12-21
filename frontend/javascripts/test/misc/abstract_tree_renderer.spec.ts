import generateDummyTrees from "viewer/model/helpers/generate_dummy_trees";
import { createTreeMapFromTreeArray } from "viewer/model/reducers/skeletontracing_reducer_helpers";
import type { Tree } from "viewer/model/types/tree_types";
import { drawTree, getIdFromPos } from "viewer/view/right_border_tabs/abstract_tree_renderer";
import { expect, it, vi } from "vitest";

function render(tree: Tree, active = 1) {
  const strokes: number[] = [];
  const dots: { radius: number; color: string }[] = [];
  const ctx = {
    lineWidth: 1,
    fillStyle: "",
    beginPath() {},
    moveTo() {},
    lineTo() {},
    fill() {},
    stroke() {
      strokes.push(this.lineWidth);
    },
    arc(_x: number, _y: number, radius: number) {
      dots.push({ radius, color: this.fillStyle });
    },
    fillText: vi.fn(),
    setTransform: vi.fn(),
  };
  const canvas = { getContext: () => ctx } as unknown as HTMLCanvasElement;
  const nodes = drawTree(canvas, tree, active, { foreground: "black", comment: "red" }, 2, {
    width: 400,
    height: 600,
  });
  return { nodes, ctx, strokes, dots, canvas };
}

it("shows every child when a branch has more than two children", () => {
  const [tree] = generateDummyTrees(1, 4);
  const edges = [2, 3, 4].map((target) => ({ source: 1, target }));
  const { nodes } = render(createTreeMapFromTreeArray([{ ...tree, edges }]).getOrThrow(1));
  expect(nodes.map((n) => n.id)).toEqual([1, 2, 3, 4]);
  const [root, left, middle, right] = nodes;
  expect(left.x).toBeLessThan(middle.x);
  expect(right.x).toBeGreaterThan(middle.x);
  expect(root.x).toBeCloseTo(middle.x);
});

it("follows edges pointing toward the root", () => {
  const { nodes } = render(createTreeMapFromTreeArray(generateDummyTrees(1, 3)).getOrThrow(1));
  expect(nodes.map((n) => n.id).sort()).toEqual([1, 2, 3]);
});

it("highlights a hidden active node and paints each comment once", () => {
  const tree = createTreeMapFromTreeArray(generateDummyTrees(1, 6)).getOrThrow(1);
  const { nodes, strokes, dots } = render(
    { ...tree, comments: [{ nodeId: 4, content: "checkpoint" }] },
    2,
  );
  expect(nodes.map((n) => n.id)).toEqual([1, 4, 5, 6]);
  expect(strokes).toEqual([1, 4, 1, 1, 1]);
  expect(dots.map((dot) => dot.color)).toEqual(["black", "red", "black", "black"]);
});

it("warns about a cycle without leaving clickable nodes", () => {
  const tree = createTreeMapFromTreeArray(generateDummyTrees(1, 3)).getOrThrow(1);
  const { nodes, ctx } = render({ ...tree, edges: tree.edges.addEdge({ source: 1, target: 3 }) });
  expect(nodes).toEqual([]);
  expect(ctx.fillText).toHaveBeenCalledOnce();
});

it("ignores edges to nodes that are not in the tree", () => {
  const tree = createTreeMapFromTreeArray(generateDummyTrees(1, 3)).getOrThrow(1);
  const { nodes, ctx } = render({ ...tree, edges: tree.edges.addEdge({ source: 3, target: 99 }) });
  expect(nodes.map((n) => n.id).sort()).toEqual([1, 2, 3]);
  expect(ctx.fillText).not.toHaveBeenCalled();
});

it("lays out deep commented trees without recursion and selects the nearest node in CSS pixels", () => {
  const count = 12000;
  const tree = createTreeMapFromTreeArray(generateDummyTrees(1, count)).getOrThrow(1);
  const comments = Array.from(tree.nodes.keys(), (nodeId) => ({ nodeId, content: "note" }));
  const { nodes, canvas, dots } = render({ ...tree, comments }, count);
  expect(nodes).toHaveLength(count);
  expect(canvas.width).toBe(800);
  expect(canvas.height).toBe(1200);
  const last = nodes[count - 1];
  expect(last.x).toBe(200);
  expect(last.y).toBeLessThan(600);
  expect(dots[count - 1].radius).toBe(4);
  expect(getIdFromPos(last.x, last.y, nodes)).toBe(count);
  expect(getIdFromPos(last.x + 10, last.y, nodes)).toBeUndefined();
});
