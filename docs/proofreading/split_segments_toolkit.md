# Split Segments Toolkit

As explained in the [Toolkits](../ui/toolbar.md#toolkits) section, there is a dedicated toolkit for splitting segments in your volume annotation.
With this toolkit activated, you can draw a curved 3D surface to split a segment into two along this interface.

## Workflow

To split a segment:

1. Use the bounding box tool to create a box around the merge error you want to correct. This step is optional, but relabeling large parts of a segment can be compute-intensive and limited by your machine's performance. For large-scale corrections, consider the [proofreading tool](../proofreading/proofreading_tool.md). For ground-truth curation, local corrections are often sufficient.
2. Go to the first z slice of the bounding box.
3. Create a new skeleton tree and place nodes on the boundary that should split the segment into two. Consider enabling the skeleton tool's `Pen` mode to draw nodes quickly by dragging the mouse.
4. Go to the last z slice of the bounding box and repeat the previous step.
5. Inspect the slices in between. Each slice shows a smooth spline curve interpolated from the adjacent slices. To correct the interpolation, create new nodes on a slice. WEBKNOSSOS then computes a new spline curve from these points and updates the interpolation.
6. Once you are satisfied with the (interpolated) boundary, switch to the fill tool and relabel one side, which splits the segment into two. Make sure to enable both the 3D mode and the `Restrict to Bounding Box` mode.

## Troubleshooting

- **The fill relabels the entire segment:** This usually happens when the 3D surface does not cut completely through the segment but only comes very close to its edge. The flood fill can then leak past that edge and relabel everything (see image below). Undo the fill operation and double-check the surface. To avoid this, draw the splitting surface a bit larger than the segment.
- **Multiple spline curves appear per slice:** Adjust the clipping distance in the left sidebar (`Layers` → `Skeleton`).

![A visualization of a floodfill operation "bleeding" across the boundary because the boundary is not precise enough](../images/splitting-floodfill-visualization.png)
/// caption
A visualization of a floodfill operation "bleeding" across the boundary because the boundary is not precise enough
///

## Impact of `Split Segments` Toolkit

The workflow above relies on the `Split Segments` toolkit, which changes how WEBKNOSSOS behaves:

- The active tree is rendered without edges. Instead, WEBKNOSSOS draws a spline curve through the nodes of each slice that contains multiple nodes.
- From these curves, WEBKNOSSOS generates an interpolated 3D surface. The surface can be seen in the 3D viewport.
- The fill tool does not cross the splitting surface.
