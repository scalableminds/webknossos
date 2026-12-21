# Volume Annotation Tools

Volume annotation in WEBKNOSSOS lets you label and segment 3D structures in your dataset. This page summarizes the available tools and practical usage tips.

## Tools

![Trace Tool](../ui/images/trace-tool.jpg){align=left width="60"}
**Trace Tool**: Draw outlines around structures to label them precisely. This tool is particularly useful when accuracy is crucial. For added precision, consider using a [pen input device](./pen_tablets.md).
![Adding labels with the Trace tool](../images/volume_trace.gif)

![Brush Tool](../ui/images/brush-tool.jpg){align=left width="60"} 
**Brush Tool**: Paint directly onto the dataset to mark regions of interest. The brush size is adjustable using ++shift++ + _Mousewheel_. Drawing around objects in one continuous motion will automatically fill the inside area.
![Adding labels with the Brush tool](../images/volume_brush.gif)

![Eraser (Trace/Brush)](../ui/images/eraser-tool.jpg){align=left width="60"} 
**Eraser (Trace/Brush)**: Remove existing labels by drawing over them. Works like the Trace tool and the Brush tool. Adjust the size with ++shift++ + _Mousewheel_.
![Removing labels with the Eraser tool](../images/volume_delete.gif)

![Fill Tool](../ui/images/fill-tool.jpg){align=left width="60"} 
**Fill Tool**: Fill regions with volume annotations up to segment boundaries or viewport edges. Useful for:

- Filling holes in segments
- Relabeling segments with different IDs/colors
- Quick corrections of small areas

The fill behavior can be modified with the 2D/3D fill modifiers (see below). The Fill tool only considers existing labels, not the underlying image intensities. For fast annotation of unlabeled structures, use the [Quick Select tool](#quick-select-tool).

![Quick Select Tool](../ui/images/quickselect-tool.jpg){align=left width="60"} 
**Quick Select**: Automatically annotate segments using either:

- Threshold-based selection
- AI-based segmentation (if AI Quick Select is available in your deployment), which works across many imaging modalities

See the [Quick Select tool](#quick-select-tool) section for detailed usage.

![Proofreading Tool](../ui/images/proofreading-tool.jpg){align=left width="60"} 
**Proofreading**: Fix merge and split errors in automated segmentations using the underlying supervoxel graph by combining and breaking apart segments. Read more about [proofreading](../proofreading/proofreading_tool.md).

The [Segments tab](./segments_list.md) in the right-hand side panel lists the segments of your annotation. You can rename and organize them as needed.

The ID of the segment under the cursor is shown in the [status bar](../ui/index.md#status-bar) at the bottom of the screen and in the context menu when right-clicking.

!!! tip "Keyboard Shortcuts"
    For faster workflows, refer to the [keyboard shortcuts](../ui/keyboard_shortcuts.md) guide.


## Tool Modes and Extras

The following modes and actions are available in the toolbar when working with some of the volume annotation tools:

![Create New Segment ID Button](./images/new-segment-modifier.jpg){align=left width="60"} 
**Create New Segment ID**: Creates a new segment ID, so that you can label a new segment with a different color. New segments are added to the [segments list](./segments_list.md) automatically.

![Change Brush Size](./images/brush-size-modifier.jpg){align=left width="60"} 
**Change Brush Size**: Changes the size of the Brush tool. There are presets for small, medium, and large brush sizes, which you can adjust to suit your workflow. ![youtube-video](https://www.youtube.com/embed/JkpSTKuNZKg)

![Overwrite Everything Modifier](./images/overwrite-everything-modifier.jpg){align=left width="60"} 
**Overwrite Everything**: The Brush tool and the Trace tool label every voxel, regardless of whether it already belongs to another segment. This allows you to draw over existing segments.

![Overwrite Empty Voxels Modifier](./images/overwrite-empty-modifier.jpg){align=left width="60"} 
**Only Overwrite Empty Areas**: The Brush tool and the Trace tool only label voxels without any segment ID ("empty areas"). This avoids accidental overwrites when annotating segments that touch each other. When erasing, only the active segment ID is removed. Both modes share one toggle button in the toolbar: its icon shows the current mode and the button is highlighted while `Only Overwrite Empty Areas` is active. Holding ++ctrl++ / ++cmd++ temporarily switches to the other mode.

![Interpolation Button](./images/interpolation-modifier.jpg){align=left width="60"} 
**Interpolation**: Annotate a segment, skip a few slices, and annotate the same segment again. Then, fill in the slices in between automatically. Read more about [interpolation](#volume-interpolation) below.

![2D Fill Modifier](./images/2d-modifier.jpg){align=left width="60"} 
![3D Fill Modifier](./images/3d-modifier.jpg){align=left width="60"} 
**2D/3D Fill**: Switches the Fill tool between 2D (in-plane only) and 3D (volumetric fill/relabeling). 3D flood fill is constrained to a small, regional bounding box for performance reasons. Read more about [flood fills](#volume-flood-fills) below.

![Restrict Fill](./images/icon_restricted_floodfill.jpg){align=left width="60"} 
**Restrict Fill by Bounding Box**: When enabled, the fill operation is restricted to the smallest bounding box that encloses the clicked position. This is useful when correcting a segmentation in a small bounding box (e.g., when curating training data).

## Brushing Transformed Layers and Rotated Viewports

!!! info "Experimental"
    Brushing on transformed segmentation layers and in rotated viewports is experimental. Check the painted voxels, especially for rotations that aren't multiples of 90°.

The Brush and the Eraser (Brush) also work in two cases in which the other volume tools are disabled:

- **Transformed segmentation layer:** The segmentation layer is shown with an affine transform, e.g., translated, scaled or rotated (see the [Live Layer Transform Editor](../ui/layers.md#live-layer-transform-editor)). You don't need to render the layer natively to brush. The brush paints in the plane that the viewport shows and labels the voxels of the layer that this plane cuts through. For rotations by multiples of 90°, the brush and its preview snap to the voxels of the layer. For other rotations, the voxels of the layer are tilted against the viewport. Then, the painted voxels form a staircase, and the preview only roughly matches them.
- **Rotated viewports:** While the viewports are [rotated](../ui/toolbar.md#rotating-the-viewports), the brush is a round disk in the viewport plane and doesn't snap to the voxels. It labels the voxels whose centers lie within the disk and that the viewport plane cuts through. So, the edge of the painted area is less smooth than the preview.

In both cases, the following limitations apply:

- Drawing around an object in one continuous motion doesn't fill the inside area.
- Brush strokes aren't registered for [volume interpolation](#volume-interpolation), and the `Interpolate` button is disabled.
- If the transform of the layer or the rotation of the viewports changes during a stroke, the stroke ends.
- Layers with a thin plate spline transform can't be brushed.

To use the other volume tools, render the segmentation layer natively via the transform icon to the left of the layer's `···` menu, and reset the rotation to 0, 0, 0.

## Annotating in Different Magnifications

Like the image data, a volume annotation layer is stored in several [magnifications](../terminology.md) (mags): `1-1-1` is full resolution, `4-4-4` is downsampled by a factor of 4 in each dimension, and so on. When you zoom out, WEBKNOSSOS switches to a coarser mag, and the volume tools label voxels in the mag that is currently shown.

You don't need to keep the magnifications in sync yourself. Every edit is automatically written to all magnifications of the layer:

- **Coarser magnifications** are derived by downsampling. Your labels show up right away when you zoom out.
- **Finer magnifications** are derived by upsampling. Each coarse voxel is copied into the block of fine voxels it covers. For example, a voxel labeled in `4-4-4` becomes a 4×4×4 cube in `1-1-1`, so a single brush stroke in `4-4-4` labels 4 slices at full resolution.

Labeling while zoomed out is therefore a quick way to annotate large structures, but the result is coarser: at full resolution, its outlines may show blocky steps from the mag you painted in. Zoom in to annotate fine details and precise boundaries.

### Zoom Limits of the Tools

Because each edit is also written to the finer magnifications, a single stroke while zoomed out can change a very large number of voxels. To keep WEBKNOSSOS responsive, some tools are disabled when you zoom out too far. The limit is relative to the finest magnification of your volume layer:

| Tool | Usable in |
|---|---|
| Brush, Eraser (Brush) | the finest mag of the layer and mags up to 8× coarser |
| Trace, Eraser (Trace), Fill | the finest mag of the layer and mags up to 2× coarser |

For a layer whose finest mag is `1-1-1`, the brush works up to `8-8-8`, while the Trace tool and the Fill tool only work in `1-1-1` and `2-2-2`. If the layer doesn't contain `2-2-2`, the Trace tool and the Fill tool only work in `1-1-1`. When a tool is disabled, its toolbar button shows a hint to zoom in. [Interpolation](#volume-interpolation) follows the limit of the active tool.

!!! tip
    If you want to annotate large structures while zoomed out, create the volume layer with [restricted magnifications](#restricting-magnifications). If the finest mag of the layer is `4-4-4`, all tools work in `4-4-4` and coarser mags within their limits, and annotating is much faster because no full-resolution data needs to be written.

### Restricting Magnifications

By default, a volume layer contains every magnification of the dataset, and each edit is written to all of them. When you label large structures, most of this work goes into the finest magnification, which may make the tools slower and brushing less responsive on some machines.

Restricting a volume layer to a range of magnifications means that labels are only stored in those magnifications. This is useful when:

- **You annotate large structures** such as nuclei, cell bodies or organelles, which don't need full-resolution outlines. Excluding `1-1-1` (or the two finest mags) reduces the data that has to be updated and uploaded with each stroke, so the brush stays responsive and the annotation stays small.
- **You want to annotate while zoomed out.** The volume tools can only be used [up to a certain zoom level](#zoom-limits-of-the-tools), counted from the finest magnification of the layer. If the finest mag of the layer is `4-4-4`, the Trace tool and the Fill tool as well as interpolation work in `4-4-4` instead of being disabled.

WEBKNOSSOS also suggests restricting magnifications when you annotate a large area in a fine magnification.

Keep in mind:

- Choose the finest magnification to match the level of detail you need. Labels can't be more detailed than the finest mag of the layer. If you zoom in further, you still annotate in that mag and the labels may look blocky.
- The restriction is set when the volume layer is created and can't be changed afterwards. If you need a different range later, add a new volume annotation layer.
- If the layer is based on an existing segmentation (a fallback layer), you can only choose among the magnifications of that segmentation.

You can restrict the magnifications in two places:

- **When creating an annotation**: On the dataset dashboard, click the three-dot menu next to `New Annotation` for the dataset you want to annotate. Use the `Restrict Volume Magnifications` setting to choose the range of magnifications. For example, skipping `1-1-1` or the two finest magnifications is a common choice for large structures.
- **When adding a new volume annotation layer**: In an open annotation, go to the Layers tab on the left sidebar and click `Add Volume Annotation Layer` at the bottom of the layer list. The same setting is available there.

## Quick Select Tool

The Quick Select tool supports two modes: AI-based segmentation and threshold-based segmentation. Draw a selection around your target structure, and WEBKNOSSOS generates a segment proposal.

### Operating Modes

**AI Mode** (Default, if available)

- Activate the `AI` button in the toolbar
- Works across various imaging modalities
- Segments structures based on machine learning

**Threshold Mode**

- Disable the `AI` button
- Uses intensity-based segmentation
- Fills from the center of your selection

If AI Quick Select is not available in your deployment, Quick Select runs in threshold mode.

### Usage Steps

1. Select the Quick Select tool from the toolbar.
2. Choose your preferred mode (AI or threshold).
3. Click the settings icon to configure:
    - the number of sections to process (AI mode only),
    - the preview mode for adjusting parameters in real time.
4. Draw a rectangle around your target structure or click on it directly.
5. If preview mode is enabled, refine the preview and confirm with ++enter++ (or cancel with ++escape++).
6. WEBKNOSSOS segments the structure across your selected sections.

![youtube-video](https://www.youtube.com/embed/FnIor77Dg8s)

## Volume Interpolation

Volume interpolation speeds up your annotation by filling in the slices between two labeled slices automatically:

1. Label your structure in one slice (e.g., at z=10) with the Brush tool, the Trace tool, or the Quick Select tool.
2. Skip several slices and label the same segment again (e.g., at z=14).
3. Click the `Interpolate` button in the toolbar or press ++v++ to generate labels for the slices in between.

WEBKNOSSOS gradually blends the shape from the first labeled slice into the shape of the second one. The interpolated labels get the active segment ID. Interpolation fills in one segment at a time; it does not blend between two different segments.

Things to keep in mind:

- **Same segment:** Both slices need to be labeled with the active segment ID. Interpolation always starts from the last slice on which you labeled that segment.
- **Distance:** The two labeled slices must be at least 2 and at most 100 slices apart. The slices are counted in the magnification you are annotating in. While zoomed out in `4-4-4`, 100 slices cover 400 slices at full resolution.
- **Any viewport:** Interpolation works in the XY, YZ and XZ viewports. It fills along the viewport's depth direction.
- **Visible area:** Only the part of the segment that is visible in the viewport is interpolated.
- **Zoom:** Interpolation is available at the same zoom levels as the selected tool (see [zoom limits](#zoom-limits-of-the-tools)). When used while zoomed out, the interpolated labels are written to all magnifications like any other edit.
- **Overwrite mode:** With [Only Overwrite Empty Areas](#tool-modes-and-extras) enabled, interpolation does not overwrite other segments.

Interpolation works best when the shape changes gradually between the two slices. If a structure branches, splits or changes its shape a lot, label more slices with smaller gaps in between.

!!! tip
    When working with [tasks](../tasks_projects/tasks.md), this feature needs to be explicitly enabled by the task creator.

!!! warning
    Always review the interpolated slices, as the automated results are based on heuristics and may require adjustments.

## Volume Flood Fills

WEBKNOSSOS supports volumetric (3D) flood fills to relabel a segment with a new ID, so you don't have to relabel it slice by slice. This allows you to fix both split and merge errors:

- **Split errors**: Combine two segments by relabeling one segment with the ID of the other. Since this operation can be compute-intensive, [Merger Mode](../proofreading/merger_mode.md) may be the better choice.
- **Merge errors**: First, split the two segments manually at their border, e.g., a cell boundary: Use the eraser brush to cut through the segment on every slice, so that the two parts no longer touch. Then, create a new segment ID in the toolbar and fill one of the two parts with it. For a curved cut through many slices, the [Split Segments toolkit](../proofreading/split_segments_toolkit.md) can help.

!!! note "Performance Consideration"
    For performance reasons, 3D flood fills only work in a small, local bounding box. For large-scale modifications, consider using the [proofreading tool](../proofreading/proofreading_tool.md) instead, as it's optimized for handling large volumes.
