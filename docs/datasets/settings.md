# Dataset Settings

You can configure the metadata, permissions, and other properties of a dataset at any time. To make changes, click the `Settings` action next to a dataset in the `Datasets` tab of your dashboard.

Changes to a dataset affect all users in your organization who work with it, e.g., when you remove access rights, add or remove layers, or change the default rendering settings.

Editing these settings requires your account to have sufficient access rights and permissions. [Read more about this.](../users/access_rights.md)

## Data Source Tab

The `Data Source` tab contains the core settings for your dataset.

### General Dataset Settings

- **Name:** The name of the dataset. This is also the name shown in the UI.
- **Dataset ID:** A unique identifier for the dataset (read-only).
- **Voxel Size:** The physical size of a voxel in the configured unit (e.g., `11, 11, 24`).
- **Unit:** The unit of the voxel size (e.g., `nm`).

### Transformations

Transformations can be applied to individual layers or entire datasets, e.g., to rotate or mirror them, or to align one layer with another. There are three transformation modes: `None`, `Simple`, and `Advanced`.

- `None`: There are no transformations. If there were transformations before, they will be removed upon saving.  
- `Simple`: You can rotate the dataset around the X, Y, and Z axes. You can also mirror the axes.  
- `Advanced`: You can define complex transformations per layer with a JSON. See below for the exact format.

To align one layer with another by placing matching landmarks instead of writing the transformations by hand, click `Register Layers` next to the `Transformation Mode` field in the `Data Source` tab. See [Registering Layers](./registering_layers.md).


### JSON Format for Transformations

In `Advanced` mode, the transformations are defined as a JSON array with one object per layer:

- **name** (required, string): The name of the layer to apply the transformations to.
- **coordinateTransformations** (optional, array): A sequence of coordinate transformations to apply.

Each transformation has one of two types:

**Affine transformation**: A 4×4 transformation matrix for linear transformations (rotation, scaling, translation, shearing).

```json
{
  "type": "affine",
  "matrix": [
    [a, b, c, d],
    [e, f, g, h],
    [i, j, k, l],
    [m, n, o, p]
  ]
}
```

**Thin plate spline transformation**: A non-linear warping transformation, defined by corresponding point pairs in the source and target coordinate spaces.

```json
{
  "type": "thin_plate_spline",
  "correspondences": {
    "source": [[x1, y1, z1], [x2, y2, z2], ...],
    "target": [[x1, y1, z1], [x2, y2, z2], ...]
  }
}
```

For example, the JSON for a dataset with the layers `color` and `segmentation` could look like this:

```json
[
  {
    "name": "color",
    "coordinateTransformations": [
      {
        "type": "affine",
        "matrix": [[1, 0, 0, 10], [0, 1, 0, 20], [0, 0, 1, 30], [0, 0, 0, 1]]
      }
    ]
  },
    {
    "name": "segmentation",
    "coordinateTransformations": [
      {
        "type": "affine",
        "matrix": [[1, 0, 0, 10], [0, 1, 0, 20], [0, 0, 1, 30], [0, 0, 0, 1]]
      }
    ]
  }
]
```

In `Advanced` mode, transformations are defined per layer. To transform the whole dataset, either use the `Simple` mode or repeat the transformation for each layer.

### Layer Settings

For each layer in the dataset, you can configure:

- **Name:** The name of the layer.
- **Bounding Box:** The position and extents of the layer in voxel coordinates. The format is `x, y, z, x_size, y_size, z_size`, i.e., `min_x, min_y, min_z, (max_x - min_x), (max_y - min_y), (max_z - min_z)`.
- **Category:** The type of the layer, i.e., `color` for raw microscopy data and `segmentation` for segmentations.
- **Largest Segment ID** (segmentation layers only): The highest ID that is currently used in the segmentation layer.
    - When a user clicks `Create new Segment ID` in the toolbar, the new ID is the largest segment ID plus one.
    - Each annotation stores its own largest segment ID, which starts with the value of the dataset layer.
    - If the largest segment ID is unknown, users cannot create new segment IDs this way. They can still set the active ID to any value, or enter a largest segment ID for their annotation without editing the dataset (which they might not have the permissions for).

![Dataset Editing: Data Source Tab](../images/dataset_settings_datasource.jpeg)
/// caption
Data Source Tab: Configure the core settings for your dataset
///


## Sharing & Permissions Tab

This tab allows you to control who can access your dataset.

- **Make dataset publicly accessible:** By default, a dataset can only be accessed by users from your organization with the correct access permissions. Making a dataset *public* allows anyone to view it with a link, without a WEBKNOSSOS account.
- **Additional team access permissions for this dataset:** Defines which [teams of your organization](../users/teams.md) have permission to work with this dataset.
- **Sharing Link:** A URL to share the dataset with others. Click the `Renew Authorization Token` button to invalidate the old link.
- **Users with access permission to work with this dataset:** A list of all users that have access to the dataset.

Read more in [the Sharing guide](../sharing/dataset_sharing.md).

![Dataset Editing: Sharing Tab](../images/dataset_settings_sharing.jpeg)
/// caption
Sharing Tab: Control who can access your dataset
///


## Metadata Tab

This tab allows you to add descriptive information to your dataset.

- **Publication Date:** The date the dataset was published. This influences the dataset ordering in your dashboard.
- **Description:** A free-text field for providing more information about your dataset, such as authors, paper references, etc. It supports Markdown formatting.

![Dataset Editing: Metadata Tab](../images/dataset_settings_metadata.jpeg)
/// caption
Metadata Tab: Add descriptive information to your dataset
///


## View Configuration Tab

The `View Configuration` tab lets you set the default viewing parameters for this dataset. These defaults will be applied whenever a user opens the dataset for the first time.

- **Position, Zoom, and Rotation:** Set the default camera position, zoom level, and rotation.
- **Rendering Options:** Configure default rendering settings like `Interpolation`, `4 Bit` rendering, and `Blend Mode`.
- **Layer Configuration:** An advanced feature to control the default settings on a per-layer basis using a JSON object. You can configure properties like visibility, opacity, color, and intensity range.

Alternatively, you can set the default view configuration from the main annotation view by clicking the `Save View Configuration as Default` button in the layer settings.

![Dataset Editing: View Configuration Tab](../images/dataset_settings_viewconfig.jpeg)
/// caption
View Configuration Tab: Set the default viewing parameters for this dataset
///

### Applying a View Configuration to a Whole Folder

If several datasets should look the same, you do not have to configure each of them by hand.
Right-click a dataset in the dashboard's dataset table and choose `Apply View Configuration to All Datasets in Folder…` from the `Whole Folder` section of the context menu.
This copies the view configuration of the dataset you clicked on to all other datasets in the same folder, overwriting their current view configuration.
A confirmation dialog tells you how many datasets are affected before anything is changed.

A few things to keep in mind:

- Only datasets that you are allowed to edit are changed. Datasets in subfolders and datasets that currently cannot be loaded are skipped.
- Layer settings are copied on a best-effort basis: they are only applied to layers that carry the same name and belong to the same category (color or segmentation). Layers that exist only in the target dataset keep their current settings.
- The dataset-wide settings, such as position, zoom, rotation, and blend mode, are always copied. Note that the default position may be placed outside of a dataset's bounding box for datasets that have a different size.
- The action affects the datasets' defaults for all users.


## Delete Tab

This tab offers an option to delete the dataset. This action is irreversible and will permanently remove the dataset from WEBKNOSSOS.

Deleting a dataset will not delete any annotations associated with it.

![Dataset Editing: Delete Tab](../images/dataset_settings_delete.jpeg)
/// caption
Delete Tab: Permanently delete a dataset
///