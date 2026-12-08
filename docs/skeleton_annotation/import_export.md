# Importing and Exporting Skeletons

You can import and export skeleton annotations as [NML](../data/nml.md) files and export them as CSV files.

## Export Skeleton Annotations

There are two ways to download your annotations:

1. Select `Menu > Download` in the toolbar at the top of the screen.
    ![Download of skeleton annotations via the ´Download´ button in the toolbar.](../images/tracing_ui_download_toolbar.jpeg)
2. To choose which trees to download, open the `More actions` menu (☰ icon at the end of the toolbar) in the Skeleton tab and select `Download Visible Trees NML` or `Download Visible Trees CSV`. All visible trees (checkmark in front of the name) are downloaded as an NML or CSV file. This is especially useful if you only need a single tree of a much larger annotation.
    ![Skeletons can be exported and downloaded as NML files from the annotation view. Either download all or only selected trees.](../images/tracing_ui_download.jpeg)

NML and CSV export files contain:

- All nodes with their annotation ID and tree ID  
- Position coordinates (x,y,z) and rotation information  
- For ND datasets: Additional dimensional coordinates  
- Technical metadata: magnification, interpolation, radius, bitdepth, and viewport information  
- Timestamp when each node was added  
- Edge data showing how nodes are connected within their respective trees 

## Import Skeleton Annotations

There are two ways to import a skeleton annotation:

1. **Into an open annotation**: Drag and drop an NML file onto the browser window, or use the `Import NML` option next to `Download Visible Trees`. The content of the NML file is merged into the open annotation.
2. **As a new annotation**: Drag and drop the NML file anywhere on your dashboard, or use the `Upload Annotation` button in the `Annotations` tab of the dashboard.

![Skeletons can be imported by drag and drop in the annotation view or from the dashboard](../images/tracing_ui_import.jpeg)
/// caption
Skeletons can be imported by drag and drop in the annotation view or from the dashboard
///

To import or export annotations with Python, use the [WEBKNOSSOS Python library](https://docs.webknossos.org/webknossos-py/).

## Merging Skeleton Annotations

There are two ways to merge annotations:

1. **Import an NML file**: Drag and drop an NML file onto the browser window while an annotation is open. The imported skeleton is merged into the open annotation.
2. **Merge with existing annotations**: Select `Menu > Merge Annotation` in the toolbar. Either enter the ID of an existing explorative annotation or select a whole project to merge with the open annotation. You can create the result as a new explorative annotation or merge it into the open annotation.
    ![Select the Merge operation from the menu](../images/tracing_ui_merge_1.jpeg)
    ![Merging can be done with the whole WEBKNOSSOS project or using the ID of an existing explorative annotation](../images/tracing_ui_merge_2.jpeg)
