# Keyboard & Mouse Shortcuts

The most important shortcuts are always shown in the status bar at the bottom of the screen.
These shortcut hints depend on the active tool and also change when modifiers are pressed to allow easy exploration of available functionality.

A complete listing of all available keyboard & mouse shortcuts for WEBKNOSSOS can be found below.
All shortcuts shown here are the **default bindings**. Keyboard-only shortcuts can be customized per user account (see [Customizing Shortcuts](#customizing-shortcuts) below).

## Customizing Shortcuts

All keyboard shortcuts that do not involve mouse buttons can be freely customized per user account.
Open the shortcut configuration via `Menu` → `Configure Shortcuts` in the toolbar of the annotation or dataset view.

From there you can:

- **View** all current keyboard bindings grouped by category.
- **Edit** any shortcut by clicking the pencil icon next to it and recording a new key combination.
- **Add** additional alternative bindings for any action (useful if you want two different keys or key combinations to trigger the same action).
- **Remove** bindings you never use.
- **Reset** all shortcuts to their defaults at any time, or restore an individual shortcut's default after you removed all of its bindings.
- A few actions ship **without a default binding** and stay inactive until you assign a key yourself. They are marked with `No default binding — set your own` and offer no restore button.
- **Multi-stroke sequences**: Shortcuts can consist of more than one consecutive keystroke. For example, a two-stroke binding like ++ctrl+k++ followed by ++b++ is recorded just like any other shortcut — press and release the first chord, then the second. The recorder captures the full sequence automatically.

Shortcut changes are saved to your user account and persist across devices and browsers.

!!! info "Key labels for special symbol keys (++plus++, ++bracket-right++, …)"
    Correctly labeling shortcuts that use punctuation or symbol keys (e.g. `+`, `#`, `[`) requires the browser to know your keyboard layout.

    **Chrome and Edge** expose this information via the [Keyboard Layout API](https://developer.mozilla.org/en-US/docs/Web/API/Keyboard_API){target=_blank} and always show the correct character label immediately.

    **Firefox, Safari, and other browsers** do not support this API. WEBKNOSSOS works around this limitation by learning your layout at runtime: The first time you press a symbol key **without any modifier** (no ++shift++, ++ctrl++, etc.), the correct label is detected and stored for your session and future sessions in your browser. Until a key has been pressed at least once this way, it falls back to the US layout label. Regardless of a key being recorded, the shortcut should always be available.

    **If you switch your operating-system keyboard layout** mid-session, the stored labels become stale. Pressing any symbol key unmodified again will clear the old mapping and pick up the new layout automatically.

## General

| Key Binding                                        | Operation                             |
|----------------------------------------------------|---------------------------------------|
| ++ctrl++ / ++cmd++ + ++z++                         | Undo                                  |
| ++ctrl++ / ++cmd++ + ++y++                         | Redo                                  |
| ++ctrl++ / ++cmd++ + ++s++                         | Save                                  |
| ++i++ or ++ctrl++ / ++cmd++ / ++alt++ + Mousewheel | Zoom In                               |
| ++o++ or ++ctrl++ / ++cmd++ / ++alt++ + Mousewheel | Zoom Out                              |
| ++p++                                              | Select Previous Comment               |
| ++n++                                              | Select Next Comment                   |
| ++3++                                              | Toggle Segmentation Opacity           |
| ++h++                                              | Increase the Move Value               |
| ++g++                                              | Decrease the Move Value               |
| ++q++                                              | Download Screenshot(s) of Viewport(s) |
| ++period++                                         | Toggle Viewport Maximization          |
| ++shift++ + ++1++                                  | Switch to Plane (Orthogonal) View Mode |
| ++shift++ + ++2++                                  | Switch to Flight View Mode            |
| ++k++ , ++l++                                      | Toggle left/right Sidebars            |
| ++delete++ / ++backspace++                         | Remove the selected segments from the list (only while the list in the Segments tab has focus) |
| ++ctrl++ / ++cmd++ + ++p++                         | Open the [command palette](./index.md#command-palette) |

!!! info "n-dimensional datasets"
    Datasets with additional axes (e.g., a time axis `t`) can be navigated along their **first additional axis** with the actions `Move Forward Along the First Additional Axis (e.g. Time (t); nD Datasets Only)` and `Move Backward Along the First Additional Axis (e.g. Time (t); nD Datasets Only)`. They work in both plane and flight mode and ship **without a default binding**, so you have to assign your own keys via [Customizing Shortcuts](#customizing-shortcuts) first. Because most single keys are already taken, a combination such as ++shift++ + ++t++ is a good choice. Alternatively, use the coordinate input and its sliders in the action bar.

## Skeleton Annotation Mode

| Key Binding                            | Operation                                                              |
|----------------------------------------|------------------------------------------------------------------------|
| ++m++                                  | Toggle Mode (Orthogonal, Flight; disabled while proofreading) |
| ++1++                                  | Toggle Visibility of all Trees                                         |
| ++2++                                  | Toggle Visibility of Inactive Trees                                    |
| ++shift++ + Mousewheel                 | Change Node Radius                                                     |
| ++ctrl++ / ++cmd++ + ++shift++ + ++f++ | Open Tree Search (if Tree List is visible)                             |
| ++f++ or Mousewheel                    | Move Forward by a Single Slice                                         |
| ++d++ or Mousewheel                    | Move Backward by a Single Slice                                        |

### Orthogonal Mode

Note that skeleton-specific mouse actions and some keyboard shortcuts are only available when the skeleton tool is active.

| Key Binding                                                                                                                      | Operation                                                                |
|----------------------------------------------------------------------------------------------------------------------------------|--------------------------------------------------------------------------|
| Left Mouse Drag or Arrow Keys                                                                                                    | Move In-Plane                                                            |
| ++alt++ + Mouse Move                                                                                                             | Move In-Plane                                                            |
| ++space++                                                                                                                        | Move Forward                                                             |
| ++shift++ + ++up++ / ++down++ / ++left++ / ++right++<br>++alt++ + ++left++ / ++right++                                           | Rotate Planes (see [Rotating the Viewports](./toolbar.md#rotating-the-viewports)) |
| Right-Click Drag (3D View)                                                                                                       | Rotate 3D View                                                           |
| Left Click                                                                                                                       | Create New Node (Skeleton tool)                                          |
| Left Click                                                                                                                       | Select Node (Mark as Active Node) under cursor (Skeleton tool)           |
| Left Drag                                                                                                                        | Move node under cursor (Skeleton tool)                                   |
| Right Click (on node)                                                                                                            | Bring up the context-menu with further actions (Skeleton tool)           |
| ++shift++ + ++alt++ + Left Click                                                                                                 | Merge Two Nodes and Combine Trees (Skeleton tool)                        |
| ++shift++ + ++ctrl++ / ++cmd++ + Left Click                                                                                      | Delete Edge / Split Trees (Skeleton tool)                                |
| ++c++                                                                                                                            | Create New Tree (Skeleton tool)                                          |
| ++ctrl++ / ++cmd++ + Left Click or ++ctrl++ / ++cmd++ + Arrow Keys                                                               | Move the Active Node (Skeleton tool)                                     |
| ++del++                                                                                                                          | Delete Node / Split Trees (Skeleton tool)                                |
| ++b++                                                                                                                            | Mark Node as New Branchpoint (Skeleton tool)                             |
| ++j++                                                                                                                            | Jump to Last Branch Point and Remove Branch Point Status (Skeleton tool) |

The following keyboard shortcuts are available in plane mode regardless of the active tool:

| Key Binding                                                     | Operation                                  |
|-----------------------------------------------------------------|--------------------------------------------|
| ++e++                                                           | Move along annotation direction            |
| ++r++                                                           | Move backward along annotation direction   |
| ++s++                                                           | Center Camera on Active Node               |
| ++ctrl++ / ++cmd++ + ++period++                                 | Navigate to the next Node (Mark as Active) |
| ++ctrl++ / ++cmd++ + ++comma++                                  | Navigate to previous Node (Mark as Active) |
| ++ctrl++ / ++cmd++ + ++i++                                      | Copy Segment ID under Cursor               |

Note that you can enable `Classic Controls` which will behave slightly different and more explicit for the mouse actions:

| Key Binding            | Operation                         |
|------------------------|-----------------------------------|
| Right Click            | Create New Node                   |
| ++shift++ + Left Click | Select Node (Mark as Active Node) |

### Flight Mode

| Key Binding                                 | Operation                                                |
|---------------------------------------------|----------------------------------------------------------|
| Left Click                                  | Select Node (Mark as Active Node) under cursor           |
| Left Mouse Drag or Arrow Keys               | Rotation                                                 |
| ++space++                                   | Move Forward                                             |
| ++ctrl++ / ++cmd++ + ++space++              | Move Backward                                            |
| ++i++ / ++o++                               | Zoom In And Out                                          |
| ++shift++ + Arrow                           | Rotation Around Axis                                     |
| ++r++                                       | Rotate View 180°                                         |
| ++b++                                       | Mark Node as New Branchpoint                             |
| ++j++                                       | Jump to Last Branch Point and Remove Branch Point Status |
| ++s++                                       | Center Active Node                             |
| ++f++                                       | Forward Without Recording Waypoints            |
| ++d++                                       | Backward Without Recording Waypoints           |
| ++del++                                     | Delete Node / Split Trees                      |
| ++shift++ + ++space++                       | Delete Active Node, Recenter Previous Node     |
| ++shift++ + ++alt++ + Left Click            | Merge Two Nodes and Combine Trees              |
| ++shift++ + ++ctrl++ / ++cmd++ + Left Click | Delete Edge / Split Trees                      |

## Volume Mode

| Key Binding                                         | Operation                                                                                         |
|-----------------------------------------------------|---------------------------------------------------------------------------------------------------|
| Left Mouse Drag or Arrow Keys                       | Move (Move Mode) / Add To Current Segment (Trace / Brush Mode)                                    |
| Right Click                                         | Bring up context-menu with further actions                                                        |
| ++shift++ + Left Click                              | Select Active Segment                                                                             |
| ++ctrl++ / ++cmd++ + Left Mouse Drag                | Add Voxels To Current Segment while inverting the overwrite-mode (see toolbar for overwrite-mode) |
| ++ctrl++ / ++cmd++ + ++shift++ + Left Mouse Drag    | Remove Voxels From Segment                                                                        |
| ++alt++ + Mouse Move                                | Move                                                                                              |
| ++c++                                               | Create New Segment                                                                                |
| ++ctrl++ / ++cmd++ + ++i++                          | Copy Segment ID Under Cursor (add ++alt++ to copy the mapped ID)                                  |
| ++shift++ + Mousewheel or ++shift++ + ++i++ / ++o++ | Change Brush Size (Brush Mode)                                                                    |
| ++v++                                               | Interpolate current segment between last labeled and current slice                                |

Note that you can enable `Classic Controls` which won't open a context menu on right-click, but instead erases when the Brush tool or the Trace tool is activated.

| Key Binding                           | Operation                                                                         |
|---------------------------------------|-----------------------------------------------------------------------------------|
| Right Mouse Drag                      | Remove Voxels                                                                     |
| ++ctrl++ / ++cmd++ + Right Mouse Drag | Remove Voxels while inverting the overwrite-mode (see toolbar for overwrite-mode) |

## Proofreading (Only for Paid Plans)

To use proofreading, first activate an agglomerate mapping for the volume layer and then switch to the proofreading tool.

General Shortcuts:

| Key Binding            | Operation                                       |
|------------------------|-------------------------------------------------|
| ++m++                  | Toggle Multi Cut Tool                           |

If Multi Cut Tool is activated, the following shortcuts are available:

| Key Binding                                 | Operation                                   |
|---------------------------------------------|---------------------------------------------|
| ++enter++                                   | Perform Multi Cut                           |
| ++escape++                                  | Clear Partition Selection of Multi Cut Tool |
| ++ctrl++ / ++cmd++ + Left Click             | Add Segment to Partition One for Multi Cut  |
| ++ctrl++ / ++cmd++ + ++shift++ + Left Click | Add Segment to Partition Two for Multi Cut  |

### Orthogonal Viewport

| Key Binding                     | Operation                                                |
|---------------------------------|----------------------------------------------------------|
| Left Click                      | Activate Segment of Agglomerate for Proofreading Actions |
| ++shift++ + Middle Click        | Import Agglomerate Tree of hovered agglomerate           |
| ++shift++ + Left Click          | Merge with Active Segment                                |
| ++ctrl++ / ++cmd++ + Left Click | Split from Active Segment                                |

### 3D Viewport

| Key Binding                     | Operation                                                |
|---------------------------------|----------------------------------------------------------|
| ++ctrl++ / ++cmd++ + Left Click | Activate Segment of Agglomerate for Proofreading Actions |

## Tool Switching Shortcuts

Tool switching is a multi-step shortcut. First press ++ctrl++ / ++cmd++ + ++k++, release the keys, and then press the letter assigned to the tool.  
++ctrl++ / ++cmd++ + ++k++ is not needed for cyclic tool switching via ++w++ / ++shift+w++.

| Key Binding                            | Operation                                                                         |
|----------------------------------------|-----------------------------------------------------------------------------------|
| ++w++                                  | Cycle Through Tools (Move / Skeleton / Trace / Brush / ...)                       |
| ++shift++ + ++w++                      | Cycle Backwards Through Tools (Move / Proofread / Bounding Box / ...)             |
| ++ctrl++ / ++cmd++ + ++k++ , **++m++** | Move Tool                                                                         |
| ++ctrl++ / ++cmd++ + ++k++ , **++s++** | Skeleton Tool                                                                     |
| ++ctrl++ / ++cmd++ + ++k++ , **++b++** | Brush Tool                                                                        |
| ++ctrl++ / ++cmd++ + ++k++ , **++e++** | Brush Erase Tool                                                                  |
| ++ctrl++ / ++cmd++ + ++k++ , **++l++** | Trace Tool                                                                        |
| ++ctrl++ / ++cmd++ + ++k++ , **++r++** | Trace Erase Tool                                                                  |
| ++ctrl++ / ++cmd++ + ++k++ , **++f++** | Fill Tool                                                                         |
| ++ctrl++ / ++cmd++ + ++k++ , **++p++** | Voxel Pipette Tool                                                                |
| ++ctrl++ / ++cmd++ + ++k++ , **++q++** | Quick Select Tool                                                                 |
| ++ctrl++ / ++cmd++ + ++k++ , **++x++** | Bounding Box Tool                                                                 |
| ++ctrl++ / ++cmd++ + ++k++ , **++o++** | Proofreading Tool                                                                 |
| ++ctrl++ / ++cmd++ + ++k++ , **++i++** | Line Measurement Tool                                                             |
| ++ctrl++ / ++cmd++ + ++k++ , **++a++** | Area Measurement Tool                                                             |

### Quick Select Preview

When Quick Select preview mode is enabled:

| Key Binding              | Operation                        |
|--------------------------|----------------------------------|
| ++enter++                | Confirm current Quick Select     |
| ++escape++               | Cancel current Quick Select      |

### Brush Related Shortcuts

Note that you need to first press ++ctrl++ / ++cmd++ + ++k++, release these keys and press the suitable number.

| Key Binding                            | Operation                    |
|----------------------------------------|------------------------------|
| ++ctrl++ / ++cmd++ + ++k++ , **++1++** | Switch to small brush        |
| ++ctrl++ / ++cmd++ + ++k++ , **++2++** | Switch to medium sized brush |
| ++ctrl++ / ++cmd++ + ++k++ , **++3++** | Switch to large brush        |

## Mesh Related Shortcuts

| Key Binding                                             | Operation                               |
|---------------------------------------------------------|-----------------------------------------|
| ++shift++ + Click on a mesh in the 3D viewport          | Move the camera to the clicked position |
| ++ctrl++ / ++cmd++ + Click on a mesh in the 3D viewport | Select the mesh and its segment ID      |

## Agglomerate File Mapping Skeleton

The following binding only works in skeleton/hybrid annotations and if an agglomerate file mapping is activated.

| Key Binding              | Operation                            |
|--------------------------|--------------------------------------|
| ++shift++ + Middle Click | Import Skeleton for Selected Segment |

This video demonstrates an annotation workflow using some keyboard shortcuts:
![youtube-video](https://www.youtube.com/embed/KU8kf5mUTOI)

## Classic Controls

Note that you can enable `Classic Controls` in the left sidebar.
Classic controls are provided for backward compatibility for long-time users and are not recommended for new user accounts.
Hence, Classic controls are disabled by default, and WEBKNOSSOS uses a more intuitive behavior which assigns the most important functionality to the left mouse button (e.g., moving around, selecting/creating/moving nodes). The right mouse button always opens a context-sensitive menu for more complex actions, such as merging two trees.
With classic controls, several mouse controls are modifier-driven and may also use the right-click for actions, such as erasing volume data.
