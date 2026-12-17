# Merger Mode

With `Merger Mode`, you combine ("merge") individual segments, e.g., from an over-segmentation, to refine a segmentation and fix split errors.

To use the `Merger Mode`:

1. In the toolbar, switch to the Skeleton tool.
2. In the toolbar, enable the `Merger Mode` modifier (double arrow icon).
3. Left-click to place nodes in the segments that belong together. This creates a skeleton annotation. All segments connected through the same tree are merged.

`Merger Mode` is a lightweight correction workflow. WEBKNOSSOS does not directly modify the underlying segmentation while you trace. Instead, corrections are applied in real time based on the current skeleton annotation. Disabling `Merger Mode` shows the original segmentation; re-enabling it reapplies your corrections.

![youtube-video](https://www.youtube.com/embed/Sq4AuWanK14)

`Merger Mode` cannot be enabled while an editable mapping is active or while a mapping is locked.

## Materializing the Result

When you have finished proofreading, you can apply the merges to a new dataset with the same layers. Click the `Materialize` button next to the Merger Mode button in the toolbar to start a [background job](../automation/jobs.md). As this is a worker-based (paid) feature, the `Materialize` button only appears for admins and managers when a suitable job worker is available.

![Button to open the Merger mode long-running job dialog](../images/start_merger_mode_job_modal_button.jpg)
/// caption
Button to open the Merger mode long-running job dialog
///
![Dialog to start the Merger mode long-running job](../images/start_merger_mode_job_modal.jpg)
/// caption
Dialog to start the Merger mode long-running job
///
