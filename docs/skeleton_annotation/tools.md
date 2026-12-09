# Skeleton Annotation Tools and Operations

Skeleton annotation in WEBKNOSSOS allows you to create graph-like structures by placing connected nodes in 3D space. This is particularly useful for tracing neurons and other branching structures.

![Skeleton Tool](../ui/images/skeleton-tool.jpg){align=left width="60"}
The **Skeleton tool** enables you to create and edit skeleton annotations:

- Place nodes with precise positioning
- Connect nodes to form tree structures
- Add branches and create complex neural tracings

## Basic Concepts

A skeleton annotation consists of:

- **Nodes**: Individual points placed in 3D space (created with left-click)
- **Edges**: Connections between nodes that form trees
- **Trees**: Collections of connected nodes and edges
- **Branch Points**: Special nodes marking where a structure splits into multiple paths

The active node is always highlighted with a circle and can be moved by dragging.

## Creating Trees and Branch Points

### New Trees

- Select the Skeleton tool from the toolbar.
- Create a new tree using the toolbar button or press ++c++.
- Each tree can represent a different structure or part of your annotation.
- Trees are listed and can be managed in the [Skeleton tab](./trees_list.md) of the right sidebar.

### Branch Points

- Mark any node as a branch point using ++b++ or the right-click menu.
- Branch points are highlighted with a distinct color.
- All branch points are stored in a last-in, first-out (LIFO) stack.
- Press ++j++ to jump to the latest branch point and continue working from there. This also removes the branch point from the stack.

## Tool Modes

When the Skeleton tool is active, the toolbar at the top of the screen offers the following additional modes:

![New Tree Mode](./images/new-tree-modifier.jpg){align=left width="60"}
**Create new Tree**

- Starts a fresh tree structure
- Useful when annotating multiple separate structures

![Single Node Tree Mode](./images/single-node-tree-mode-modifier.jpg){align=left width="60"}
**Single Node Tree Mode**

- When enabled, creates a new tree for each placed node
- Perfect for marking individual objects (e.g., cell nuclei)
- Also known as "soma-clicking mode"

![Merger Mode](./images/merger-mode-modifier.jpg){align=left width="60"}
**Merger Mode**

- Enables using skeletons to merge volume segments
- Useful for correcting over-segmentation
- Learn more about [Merger Mode](../proofreading/merger_mode.md)

![Skeleton Pen Mode](./images/pen-mode-modifier.jpg){align=left width="60"}
**Skeleton Pen Mode**

- When enabled, the Skeleton tool behaves similarly to the Brush tool: holding down the left mouse button and dragging the mouse continuously creates nodes.
- Selecting or moving nodes via drag and drop is disabled in this mode.

## Operations in the Context Menu

Right-click in a viewport to open the context menu. It offers context-sensitive information and most skeleton operations.

![Example of the context menu](../images/skeleton_context_menu.png)
/// caption
Example of the context menu
///

Right-clicking a node lets you, for example, delete it, mark it as a branch point, merge or split trees, extract the shortest path to it, or measure path lengths. Right-clicking elsewhere lets you create a new node or tree. For a full list of items, see the [Context Menu reference](../ui/context_menu.md).

## Merging and Splitting Trees

There are two ways to **split a tree**:

1. **Delete the node** at which to split: Right-click the node and choose `Delete this Node`. With `Classic Controls` enabled, select the node with ++shift++ + Left Click first and then press ++del++.
2. **Delete the edge** between two nodes: Select the first node with a left click, then right-click the second node and choose `Delete Edge to Active Node & Split Tree`. With `Classic Controls` enabled, select the first node with ++shift++ + Left Click and then click the second node with ++shift++ + ++ctrl++ + Left Click.

To **merge two trees**, create a new edge between them: Select a node of the first tree, then right-click a node of the second tree and choose `Create Edge & Merge with this Tree`. With `Classic Controls` enabled, select the second node with ++shift++ + ++alt++ + Left Click instead.

![Trees can be split by deleting the edge between two nodes or deleting a node. Two trees can be merged again by creating a new edge between them.](../images/tracing_ui_tree_merge_split.gif)
/// caption
Trees can be split by deleting the edge between two nodes or deleting a node. Two trees can be merged again by creating a new edge between them.
///

## Comments

You can add a comment to any node, e.g., to mark important positions.
All comments are listed in the Comments tab of the right-hand side panel. There, you can sort them by name or creation time and click a comment to jump to its node.
Press ++n++ and ++p++ to select the next or previous comment.

![Create comments attached to nodes](../images/comments.gif)
/// caption
Create comments attached to nodes
///

## Skeleton Keyboard Shortcuts

The following common keyboard shortcuts are handy for speeding up your annotation workflow:

| Key Binding | Operation                                          |
| ----------- | -------------------------------------------------- |
| Left Click  | Create New Node                                    |
| Left Click  | Select Node (Mark as Active Node) under the cursor |
| Left Drag   | Move around                                        |
| Left Drag   | Move the node under the cursor                     |
| ++s++       | Center Camera on Active Node                       |
| ++del++     | Delete Active Node                                 |
| ++b++       | Create Branch Point                                |
| ++j++       | Jump to Last Branch Point                          |
| ++c++       | Create New Tree                                    |

!!! tip "Keyboard Shortcuts"
    For faster workflows, refer to the [keyboard shortcuts](../ui/keyboard_shortcuts.md) guide.
