# Layers and Settings

The left-hand side panel contains a list of all data and annotation layers as well as settings to fine-tune WEBKNOSSOS.
All settings are automatically saved. When viewing a dataset without an annotation, settings are saved as part of your user profile. When viewing an annotation, layer visibility and other display settings are saved per user per annotation, so each collaborator maintains their own independent view.

## Layers Tab

Each dataset consists of one or more data and annotation layers. A dataset typically has at least one `color` layer that contains the raw image data, e.g., from a microscope. Additional layers can include segmentations as well as skeleton and volume annotations. Each layer has several settings to adjust how it is displayed:

### Histogram & General Layer Properties

- `Histogram`: The histogram displays sampled color values of the dataset on a logarithmic scale. Use the slider below the histogram to adjust the dynamic range of the displayed values:
    - To increase the contrast, narrow the range. To decrease the contrast, widen it.
    - To increase the brightness, move the range to the left. To decrease the brightness, move it to the right.

  The three-dot menu above the histogram offers more options to adjust the histogram or interact with the layer:

      - `Edit histogram range`: Manipulate the min/max value of the histogram range. Clips values above/below these limits.
      - `Clip histogram`: Automatically adjust the histogram for best contrast and brightness. Contrast estimation is based on the data currently available in your viewport. This is especially useful for light microscopy datasets saved as `float` values.
      - `Reload from server`: Reload the layer data from the server. Useful if the raw data has changed on disk and you want to refresh your current session.
      - `Jump to data`: Moves the camera to the center of the data of this layer. This is especially useful for small layers, often segmentations, that don't cover the whole dataset and are hard to find manually.
      - `Edit layer transforms`: Opens the live transform editor for the layer. See [Live Layer Transform Editor](#live-layer-transform-editor) below.
      - `Register Layers…`: Opens the [layer registration](../datasets/registering_layers.md) page in a new tab, where you register the layers of the dataset to one of them by placing matching landmarks. Only shown if the dataset has at least two layers.

- `Opacity`: Increase or decrease the opacity of a layer. 0% opacity makes a layer invisible, 100% makes it fully opaque. Useful for overlaying several layers.
- `Gamma Correction`: Increase or decrease the luminance, brightness and contrast of a layer through a non-linear gamma correction. Low values darken the image, high values increase the perceived brightness. (Color layers only.)
- `Visibility`: Use the toggle to the left of the layer name to show or hide the layer. Hiding layers is often the quickest way to get an overview. The shortcut ++3++ toggles the visibility of the segmentation layer.
  Hidden layers are unloaded from your GPU, which can make viewing large datasets faster. Depending on your GPU, there is also an upper limit for how many layers can be displayed at the same time (typically 16 or more, a WebGL limitation). Hide layers as needed to stay below it.

This video explains how to use the histogram settings to efficiently view your data: 
![youtube-video](https://www.youtube.com/embed/4IB6jNGa3Rs)

### Color and Segmentation Layers

In addition to the general layer properties mentioned above, `color` and `segmentation` layers come with a number of other settings:

- `Color`: Every `color` layer can be re-colored to make it easily identifiable. By default, all layers are white, showing the raw grayscale data. Click the square color indicator to choose a color from your system's color picker. The icon button next to it inverts all color values of the layer.
- `Pattern Opacity`: Adjust the visibility of the pattern on each segment. To make segments easier to tell apart, each segment has a pattern in addition to its base color. 0% hides the pattern, 100% makes it very prominent. Useful for increasing the visual contrast between segments.
- `Selective Visibility`: When activated, only the active and the hovered segment are shown.
- `ID Mapping`: Apply a precomputed agglomeration (grouping) of segment IDs to a segmentation layer. This lets you explore and compare different segmentation strategies. Mappings need to be precomputed and stored together with the dataset. Read more about [segmentation mappings](../proofreading/segmentation_mappings.md).


### Skeleton Annotation Layer

The skeleton annotation layer contains any trees that you add to your dataset. You can quickly toggle the visibility of all skeleton annotations by enabling/disabling this layer.

- `Node Radius`: Controls the size of the active node. Each node can have a different size, which is useful for annotations where node sizes encode a meaning.
- `Particle Size`: Controls the minimum size of all nodes. Nodes with a smaller radius are rendered with this size. Used together with the `Override Node Radius` setting below.
- `Edge Width`: Controls the width of the skeleton edges in screen pixels, independent of the zoom level. Edges keep this width with and without `HiDPI Rendering`, but are never thinner than one pixel of the display. So with `HiDPI Rendering` on a high-density display, 0.5 gives the thinnest edges. Edges that are more than one display pixel wide (e.g., 1 with `HiDPI Rendering`, or above 1 without it) are rendered differently and can reduce rendering performance for skeletons with many trees. In that case, a warning icon is shown next to the setting; reduce the edge width if rendering becomes slow.
- `Clipping Distance`: The distance between 3D structures and the camera used for hiding ("clipping") structures. Use it to reduce the number of visible nodes in the viewports and declutter your screen. The value has no effect if `Only Show Nodes of Current Section` is enabled (see next setting).
- `Only Show Nodes of Current Section`: When enabled, only skeleton nodes and edges that lie exactly on the currently visible section are rendered, regardless of the clipping distance setting. Edges that cross a section boundary are rendered only for the portion that falls within the current section. This is especially useful for dense skeletons where you want to see only what is directly visible in the current slice. This option is only available when neither the camera nor the dataset is rotated or transformed; otherwise it is automatically disabled and the clipping distance setting is used instead.
- `Override Node Radius`: When enabled, overrides all individual node sizes, so that you can adjust the size of all nodes at once with the `Particle Size` setting.
- `Auto-center Nodes`: By default, the viewport centers on each new node that you place. Disable this setting if you don't want the viewport to move while placing nodes.
- `Highlight Commented Nodes`: When enabled, nodes with a comment are rendered with a slight border. This helps to quickly identify important nodes.

### Live Layer Transform Editor

The live transform editor lets you interactively adjust the spatial alignment of any color or segmentation layer without leaving the viewer. Open it via `··· menu -> Edit layer transforms` in the layer header.
To compute the transform from matching landmarks in two layers instead of adjusting it by hand, use [layer registration](../datasets/registering_layers.md).

The editor exposes three groups of controls, each with a slider, a numeric input, and a per-axis reset button:

- **Translation** – shifts the layer along X, Y, or Z. The slider is relative: its handle rests in the center, and dragging it changes the translation by up to about one viewport extent in either direction. On release, the handle snaps back to the center, so you can keep dragging to move further. Type a value into the numeric input to set an exact translation.
- **Rotation** – rotates the layer around each axis independently (0 – 359.9°). Each rotation row also has a **flip** button that mirrors the layer along that axis. An axis that is currently flipped is highlighted by the flip button being shown in the primary color.
- **Scaling** – scales the layer per axis. The slider is relative as well and reaches from a tenth of the current size up to ten times it. A **lock** button next to each axis makes all locked axes scale together and keep their proportions. All axes are locked by default, so scaling is uniform unless you unlock an axis. The displayed value is always positive; flip state (sign) is controlled via the rotation-row flip buttons.

Rotation and scaling are applied around the center of the layer, so a layer rotates and scales in place.

Every per-axis reset button restores that single value to the **stored default** — the transform that is saved on the server for this layer.

Two actions at the bottom of the popover apply to all three transform groups at once:

- **Reset to Stored Default** – reverts all three components (translation, rotation, scale) to the server-side values.
- **Store as Default** – persists the current live transform as the new server-side default, making it visible to all users of the dataset.

Changes made in the editor are applied immediately in the viewer but are not automatically saved. Use `Store as Default` to make them permanent.

The editor is only available for layers whose transform is in the compatible 7-matrix SRT format (translation, scale, rotX, rotY, rotZ, translation, translation). Layers with other transform formats (e.g., thin-plate spline, arbitrary affine JSON, or the affine transforms applied by a [layer registration](../datasets/registering_layers.md)) will show an informational message instead, with instructions to clear the transforms in the [dataset settings](../datasets/settings.md#transformations) to unlock editing. The editor is also disabled while a layer is in native (untransformed) rendering mode — disable native rendering first by clicking the transform icon button to the left of the layer's `···` menu.

## Settings Tab

Not all settings are available in every annotation mode.

### Controls

- `Keyboard delay (ms)`: The delay before a held-down key repeats its operation. A low value repeats the operation almost immediately, a high value waits longer. This prevents an operation from being executed several times by accident, e.g., for movement.

- `Move Value`: A high value speeds up movement through the dataset, e.g., when holding down ++space++. A low value slows it down for more precision. This setting is especially useful in `Flight mode`.

- `d/f-Switching`: If d/f switching is disabled, moving through the dataset with `f` will always go *f*orward by _increasing_ the coordinate orthogonal to the current slice. Correspondingly, `d` will move backwards by decreasing that coordinate. If d/f switching is enabled, the meaning of "forward" and "backward" changes depending on how you create nodes. For example, if you place a node at z = 100 and then another one at z = 90, going forward _decreases_ z.

- `Classic Controls`: Disabled by default to provide the best WEBKNOSSOS user experience. When enabled, several keyboard shortcuts and mouse interactions change to maintain backward compatibility for long-time users. See also the section on [Classic Keyboard Controls](../ui/keyboard_shortcuts.md#classic-controls).

### Viewport Options / Flight Options

- `Zoom`: The zoom factor for viewing the dataset. A low value moves the camera close to the data and shows many details. A high value shows more of the dataset with fewer details, which is great for getting an overview or moving around quickly.
- `Show Crosshairs`: Shows or hides the crosshair overlay over the viewports. The crosshair lines mark the current position and where the other orthogonal planes intersect the viewport. Disable this setting to hide them, e.g., for an unobstructed view of the data.
- `Show Scalebars`: Shows or hides the scale bar in the lower-right corner of each viewport.
- `Mouse Rotation`: The rotation speed when rotating with the mouse. A low value rotates the camera slower for more precise movements, a high value rotates it faster.
- `Keyboard Rotation`: The rotation speed when rotating with the arrow keys. A low value rotates the camera slower for more precise movements, a high value rotates it faster.
- `Crosshair Size`: Controls the size of the crosshair in flight mode.
- `Sphere Radius`: In flight mode, the data is projected on the inside of a sphere with the camera located at the center of the sphere. This option controls the radius of the sphere. A high value causes less curvature and shows the data with more detail and less distortion. A low value shows more data along the edges of the viewport.
- `Logo in Screenshots`: Enable or disable the WEBKNOSSOS logo in the lower-left corner of [screenshots](./toolbar.md). Disabling the logo requires the Team plan or higher.

### Data Rendering

- `Hardware Utilization`: Adjusts the quality level used for rendering data. This setting influences how much data is downloaded from the server and how much load is put on your graphics card. Tune this value to your network connection and hardware. A higher setting can result in poor performance. You need to be logged in to change this setting, and the page has to be reloaded for it to take effect.
- `Loading Strategy`: Choose between two loading strategies:
    - `Best quality first` loads the highest quality right away, so it takes a bit longer until you see data.
    - `Progressive quality` improves the quality while loading, so you see data sooner, but it takes longer until the best quality is shown.
- `Blend Mode`: Choose how color layers are blended:
    - `Additive` (default) sums up the color values of all visible color layers.
    - `Cover` renders the color layers on top of each other, so the topmost layer covers the layers below.
    - `Cover (black as transparent)` behaves like `Cover`, but treats black voxels as transparent.

  The two `Cover` modes are especially useful for datasets with layers from different imaging modalities. Here is an example of such a dataset published by Bosch et al. [^1]:

|Additive Blend Mode        | &nbsp;&nbsp;&nbsp;&nbsp;Cover Blend Mode &nbsp; &nbsp;|
|:-------------------------:|:-------------------------:|
|![](../images/blend-mode-example-additive-bosch-et-al.png)|![](../images/blend-mode-example-cover-bosch-et-al.png)|

- `4 Bit`: Downloads data from the server with only 4 bit instead of 8 bit per voxel. Use this to reduce the required bandwidth, e.g., for showcasing data on the go over cellular networks.
- `Interpolation`: When interpolation is enabled, bilinear filtering is applied while rendering pixels between two voxels. As a result, data may look "smoother" (or blurry when being zoomed in very far). Without interpolation, data may look more "crisp" (or pixelated when being zoomed in very far). Interpolation can reduce rendering performance.
- `Antialiasing`: Smooths jagged edges of rendered lines and surfaces. Disabled by default because it can reduce rendering performance. You need to be logged in to change this setting, and the page has to be reloaded for it to take effect.
- `HiDPI Rendering`: Renders the viewports at the full resolution of high-density displays (e.g., Retina displays), which makes data, meshes and skeletons look sharper. Displays with more than 2 device pixels per CSS pixel are rendered at twice the regular resolution. Disabled by default because it renders up to 4 times as many pixels and can reduce rendering performance. Takes effect immediately. Lines such as bounding boxes, crosshairs and skeleton edges keep their visual width (see the skeleton layer's `Edge Width` setting for thinner edges).
- `Render Missing Data Black`: If a dataset does not contain data at a specific position, WEBKNOSSOS can either render these voxels black or try to render data from another magnification. Disabled by default, so WEBKNOSSOS falls back to downsampled magnifications. Enable it to see exactly where data is missing in the currently rendered magnification.

This video explains how to work with blend modes and how to reorder layers (especially relevant for fluorescence microscopy data):
![youtube-video](https://www.youtube.com/embed/_nSw4nywhLU)

[^1]: Bosch, C., Ackels, T., Pacureanu, A. et al. Functional and multiscale 3D structural investigation of brain tissue through correlative in vivo physiology, synchrotron microtomography and volume electron microscopy. Nat Commun 13, 2923 (2022). https://doi.org/10.1038/s41467-022-30199-6
