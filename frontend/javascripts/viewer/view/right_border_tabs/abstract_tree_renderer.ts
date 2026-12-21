import messages from "messages";
import type { Tree } from "viewer/model/types/tree_types";

const NODE_RADIUS = 2;
const MAX_NODE_DISTANCE = 100;
const CLICK_THRESHOLD = 6;

export type NodeListItem = { id: number; x: number; y: number };
type LayoutNode = NodeListItem & {
  children: LayoutNode[];
  // A collapsed chain spans two rows. Highlight its dashes if it hides the active node.
  chain?: "collapsed" | "active";
};

function createNode(id: number, row: number): LayoutNode {
  return { id, x: 0, y: row, children: [] };
}

// Lay out the tree in leaf columns and depth rows before scaling to CSS pixels.
// A null result indicates a cycle. Use an explicit stack even for heavily
// commented paths, where every node needs to be drawn.
function layoutTree(
  tree: Tree,
  comments: Set<number>,
  activeId: number,
  width: number,
  height: number,
): LayoutNode[] | null {
  const neighbors = new Map<number, number[]>();
  let root = Infinity;
  for (const id of tree.nodes.keys()) {
    root = Math.min(root, id);
    neighbors.set(id, []);
  }
  if (!neighbors.size) return [];

  // Skeleton edges can point either way, particularly after merging trees.
  // Skip edges to unknown nodes, which the traversal would mistake for a cycle.
  for (const { source, target } of tree.edges.values()) {
    const sourceNeighbors = neighbors.get(source);
    const targetNeighbors = neighbors.get(target);
    if (!sourceNeighbors || !targetNeighbors) continue;
    sourceNeighbors.push(target);
    targetNeighbors.push(source);
  }

  const nodes: LayoutNode[] = [];
  const stack: Array<{ node: LayoutNode; from?: number }> = [{ node: createNode(root, 0) }];
  let leaves = 0;
  let maxRow = 0;
  while (stack.length) {
    const { node, from } = stack.pop()!;
    const adjacent = neighbors.get(node.id);
    if (!adjacent) return null;
    neighbors.delete(node.id);
    const children = adjacent.filter((id) => id !== from);
    nodes.push(node);
    maxRow = Math.max(maxRow, node.y);

    if (children.length === 0) {
      node.x = leaves + 0.5;
      leaves++;
    } else if (children.length > 1) {
      node.children = children.map((id) => createNode(id, node.y + 1));
      // Visit the leftmost subtree first, preserving sibling order.
      for (let i = node.children.length - 1; i >= 0; i--) {
        stack.push({ node: node.children[i], from: node.id });
      }
    } else {
      // Stop at the next leaf, branch or comment. A two-edge path still
      // shows its middle node. Longer paths use a dashed connector.
      let previous = node.id;
      let end = children[0];
      let length = 1;
      let hidesActive = false;
      while (!comments.has(end)) {
        const next = neighbors.get(end);
        if (next?.length !== 2) break;
        neighbors.delete(end);
        hidesActive ||= end === activeId;
        const following = next[0] === previous ? next[1] : next[0];
        previous = end;
        end = following;
        length++;
      }
      const child = createNode(end, node.y + Math.min(length, 2));
      if (length === 2) {
        const middle = createNode(previous, node.y + 1);
        node.children.push(middle);
        middle.children.push(child);
        nodes.push(middle);
      } else {
        if (length > 2) node.chain = hidesActive ? "active" : "collapsed";
        node.children.push(child);
      }
      stack.push({ node: child, from: previous });
    }
  }

  // Children now have their leaf columns. Center each parent over its outermost children.
  for (let i = nodes.length - 1; i >= 0; i--) {
    const { children } = nodes[i];
    if (children.length) nodes[i].x = (children[0].x + children[children.length - 1].x) / 2;
  }
  const spacing = Math.min(height / (maxRow + 2), MAX_NODE_DISTANCE);
  for (const node of nodes) {
    node.x = NODE_RADIUS + (node.x * (width - 2 * NODE_RADIUS)) / leaves;
    node.y = (node.y + 0.5) * spacing;
  }
  return nodes;
}

function drawEdge(ctx: CanvasRenderingContext2D, parent: LayoutNode, child: LayoutNode) {
  ctx.beginPath();
  ctx.moveTo(parent.x, parent.y);
  if (parent.chain) {
    const quarter = (child.y - parent.y) / 4;
    const start = parent.y + quarter;
    const dash = (2 * quarter) / 7;
    ctx.lineTo(parent.x, start);
    ctx.stroke();
    ctx.beginPath();
    ctx.lineWidth = parent.chain === "active" ? 4 : 1;
    for (let i = 1; i < 7; i += 2) {
      ctx.moveTo(parent.x, start + i * dash);
      ctx.lineTo(parent.x, start + (i + 1) * dash);
    }
    ctx.stroke();
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(child.x, child.y - quarter);
  }
  ctx.lineTo(child.x, child.y);
  ctx.stroke();
}

export function drawTree(
  canvas: HTMLCanvasElement,
  tree: Tree | null | undefined,
  activeId: number | null | undefined,
  colors: { foreground: string; comment: string },
  pixelRatio: number,
  { width, height }: Pick<DOMRectReadOnly, "width" | "height">,
): NodeListItem[] {
  const ctx = canvas.getContext("2d");
  if (!ctx) return [];
  // Resizing clears the backing store and resets the transform.
  canvas.width = Math.round(width * pixelRatio);
  canvas.height = Math.round(height * pixelRatio);
  if (!tree || activeId == null) return [];
  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  ctx.fillStyle = ctx.strokeStyle = colors.foreground;
  const comments = new Set(tree.comments.map((c) => c.nodeId));
  const nodes = layoutTree(tree, comments, activeId, width, height);
  if (!nodes) {
    ctx.font = "16px serif";
    ctx.fillText(messages["tracing.tree_viewer_no_cyclic_trees"], 10, 50);
    return [];
  }
  // Paint nodes last so edges never cover the active or commented nodes.
  for (const node of nodes) {
    for (const child of node.children) drawEdge(ctx, node, child);
  }
  for (const { id, x, y } of nodes) {
    ctx.beginPath();
    ctx.fillStyle = comments.has(id) ? colors.comment : colors.foreground;
    ctx.arc(x, y, id === activeId ? 2 * NODE_RADIUS : NODE_RADIUS, 0, 2 * Math.PI);
    ctx.fill();
  }
  return nodes;
}

export function getIdFromPos(x: number, y: number, nodes: NodeListItem[]) {
  // Several nodes can fall inside the click target on a dense tree.
  let nearest: number | undefined;
  let bestDistance = Infinity;
  for (const node of nodes) {
    const dx = x - node.x;
    const dy = y - node.y;
    if (Math.abs(dx) > CLICK_THRESHOLD || Math.abs(dy) > CLICK_THRESHOLD) continue;
    const distance = dx * dx + dy * dy;
    if (distance < bestDistance) {
      nearest = node.id;
      bestDistance = distance;
    }
  }
  return nearest;
}
