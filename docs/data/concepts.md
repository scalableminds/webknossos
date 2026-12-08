# High-Level Concepts

This page explains how WEBKNOSSOS organizes image data: datasets, layers, magnifications, segmentations, and the metadata that describes them.
For the file format of skeleton annotations, see [NML File Format](./nml.md).

## Datasets, Cubes, and Buckets

A *dataset* consists of [one or more layers](#layers).
Since WEBKNOSSOS deals with 3D imagery, the data is organized in *cubes*.
WKW cubes are 1024^3 voxels in size by default, and each cube is stored as one file on disk.
Each cube contains multiple *buckets* of 32^3 voxels.
Buckets are the unit in which data is streamed to the browser.

![Datasets, Cubes, and Buckets](../images/cubes-and-buckets.jpeg)
/// caption
The relationship between datasets, cubes, and buckets.
///

## Layers

A dataset consists of one or more layers.

For microscopy/CT/MRI data, there is usually a `color` layer that holds the raw grayscale image data.
Additionally, there may be one or more `segmentation` layers that hold manually or automatically generated volume annotations (one ID per voxel).

A WEBKNOSSOS dataset can contain several `color` and `segmentation` layers, which can be rendered individually or on top of each other. The maximum number of visible layers depends on your GPU, typically 16 layers.

![Color and Segmentation Layers](../images/datalayers.jpeg)
/// caption
Color layers contain the microscopy data and segmentation layers contain (volume) annotations or masks.
///

## Magnification Steps and Downsampling

To enable zooming within huge datasets in WEBKNOSSOS, dataset layers usually contain multiple magnification steps (also called mags, mipmaps or resolutions).
`1` is the magnification step with the finest resolution, i.e., the original data.
`2` is downsampled by a factor of two in all dimensions and is therefore only an eighth of the size of the original data.
Downsampling is done in power-of-two steps: `1, 2, 4, 8, 16, 32, 64, …`

WEBKNOSSOS also supports non-uniform (anisotropic) downsampling. For example, `[2, 2, 1]` is downsampled in the `x` and `y` dimensions, but not in `z`.

![Downsampling the data to improve zooming](../images/downsampling.jpeg)
/// caption
Downsampling the data to improve zooming
///


## Segmentation

Segmentations in WEBKNOSSOS are represented by ID maps.
Every segment has its own ID.
These IDs are stored as the voxel values, just like the grayscale values in a color layer.
`0` is usually interpreted as a missing or empty value.
The underlying data type limits the maximum number of IDs:

| Data Type | Maximum ID                 |
| --------- | -------------------------- |
| `uint8`   | 255                        |
| `uint16`  | 65,535                     |
| `uint32`  | 4,294,967,295              |
| `uint64`  | 18,446,744,073,709,551,615 |


## Dataset Metadata

For each dataset, we store metadata in a `datasource-properties.json` file.
See below for the [full specification](#dataset-metadata-specification).
This is an example:

```json
{
  "id" : {
    "name" : "great_dataset",
    "team" : "<unknown>"
  },
  "dataLayers" : [ {
    "name" : "color",
    "category" : "color",
    "boundingBox" : {
      "topLeft" : [ 0, 0, 0 ],
      "width" : 1024,
      "height" : 1024,
      "depth" : 1024
    },
    "mags" : [
        { "mag": [1, 1, 1], "path": "my_team/great_dataset/color/1" },
        { "mag": [2, 2, 1], "path": "my_team/great_dataset/color/2" },
        { "mag": [4, 4, 1], "path": "my_team/great_dataset/color/4" },
        { "mag": [8, 8, 1], "path": "my_team/great_dataset/color/8" },
        { "mag": [16, 16, 2], "path": "my_team/great_dataset/color/16" }
      ],
    "elementClass" : "uint8",
    "dataFormat" : "wkw"
  }, {
    "name" : "segmentation",
    "category" : "segmentation",
    "boundingBox" : {
      "topLeft" : [ 0, 0, 0 ],
      "width" : 1024,
      "height" : 1024,
      "depth" : 1024
    },
    "mags" : [
      { "mag" : [1, 1, 1], "path": "my_team/great_dataset/segmentation/1" },
      { "mag" : [2, 2, 1], "path": "my_team/great_dataset/segmentation/2" }
    ],
    "elementClass" : "uint32",
    "largestSegmentId" : 1000000000,
    "dataFormat" : "wkw"
  } ],
  "scale" : { "factor": [ 11.24, 11.24, 28 ], "unit": "nanometer" }
}
```

Note that the `mag` property within the elements of `mags` is always an array of length 3, denoting the scaling factor for x, y, and z. The `path` property specifies the location of the data for each magnification step.
The term "magnifications" is used synonymously for mags throughout the UI.
At the moment, WEBKNOSSOS guarantees correct rendering of data with non-uniform mag factors only if the z-component between two mags changes by a factor of 1 or 2.

Most users do not create these metadata files manually.
The [WEBKNOSSOS CLI](https://docs.webknossos.org/cli/) generates them automatically. Alternatively, you can create and edit WEBKNOSSOS datasets using the [WEBKNOSSOS Python library](https://github.com/scalableminds/webknossos-libs/).
During the data import process, WEBKNOSSOS will ask for the necessary properties.

### Dataset Metadata Specification

WEBKNOSSOS requires several metadata properties for each dataset to properly display it. We refer to this as a WEBKNOSSOS `datasource`, in reference to the `datasource-properties.json` file for local datasets.

- `id`: This section contains information about the name and corresponding team of the dataset. However, this information is not used by WEBKNOSSOS because it will be replaced by more accurate runtime information.
  + `id.name`: Name of the dataset. Just for reference purposes. Will be inferred/overwritten by the folder name.
  + `id.team`: Team to which this dataset belongs. Just for reference purposes. Will be inferred/overwritten by WEBKNOSSOS.

- `dataLayers`: This array contains information about the layers of the dataset.
  + `dataLayers.name`: Name of the layer. Can be an arbitrary string, but needs to correspond to the folder in the file system. Needs to be unique within the dataset. Usually is either `color`, `segmentation` or `color_0`.
  + `dataLayers.category`: Either `color` for raw data or `segmentation` for segmentation layers.
  + `dataLayers.boundingBox`: The position and size of the data that is contained in this layer. `topLeft` holds the `min_x,min_y,min_z` position, `width` is `max_x - min_x`, `height` is `max_y - min_y` and `depth` is `max_z - min_z`.

  + `dataLayers.mags`: Holds information about the available magnification steps of the layer.
    * `dataLayers.mags.mag`: A 3-tuple (e.g., `[1, 1, 1]`, `[2, 2, 1]`) for uniform or non-uniform magnifications.
    * `dataLayers.mags.path`: The path to the directory containing the data for this magnification step.

  + `dataLayers.elementClass`: The underlying datatype of the layer. Supported values: `uint8`, `uint16`, `uint24` (rgb), `uint32`, `uint64`, `int8`, `int16`, `int32`, `int64`, `float` (32-bit) or `double` (64-bit).
  + `dataLayers.dataFormat`: The storage format of the layer data. Supported values: `wkw`, `zarr`, `zarr3`, `n5`, `neuroglancerPrecomputed`.
  + `dataLayers.largestSegmentId`: The highest ID that is currently used in the respective segmentation layer. This is required for volume annotations where new objects with incrementing IDs are created. Only applies to segmentation layers.
  + `dataLayers.mappings` *(optional)*: A set of pre-computed agglomerate mapping names available for this segmentation layer. Only applies to segmentation layers.
  + `dataLayers.defaultViewConfiguration` *(optional)*: A key-value map of default rendering settings for this layer (e.g., color, opacity, intensity range). Overridden by `adminViewConfiguration`.
  + `dataLayers.coordinateTransformations` *(optional)*: An array of coordinate transformations to apply to this layer, e.g., the result of a [layer registration](../datasets/registering_layers.md). Each transformation has:
    * `type`: Either `"affine"` or `"thin_plate_spline"`.
    * `matrix` *(for affine)*: A 4×4 row-major transformation matrix as a list of 4 lists of 4 doubles.
    * `correspondences` *(for thin_plate_spline)*: An object with `source` and `target` arrays of `[x, y, z]` control points.
  + `dataLayers.additionalAxes` *(optional)*: Defines additional coordinate axes beyond x, y, z for n-dimensional datasets. Each axis has:
    * `name`: A string identifier for the axis (e.g., `"t"` for time, `"c"` for channel).
    * `bounds`: A 2-element array `[lowerBound, upperBound]` where lower is inclusive and upper is exclusive.
    * `index`: An integer ordering index used for sorting.
  + `dataLayers.attachments` *(optional)*: Pre-computed attachment files associated with this layer. Each attachment has a `name`, `path`, `dataFormat` (`hdf5`, `json`, `zarr3`, or `neuroglancerPrecomputed`), and optional `credentialId`. Attachment collections:
    * `meshes`: Array of pre-computed mesh files.
    * `agglomerates`: Array of agglomerate mapping files.
    * `segmentIndex` *(single)*: A segment index file for fast segment lookup.
    * `connectomes`: Array of connectome files.
    * `cumsum` *(single)*: A cumulative sum file used together with agglomerate mappings.

- `scale`: The real-world size of a single voxel at magnification 1. Can be specified as:
  + An object `{ "factor": [x, y, z], "unit": "<unit>" }` where `unit` is a physical length unit string (e.g., `"nanometer"`, `"micrometer"`, `"millimeter"`). Common SI prefixes from yoctometer to yottameter are supported, as well as `angstrom`, `inch`, `foot`, `yard`, `mile`, and `parsec`. Defaults to `"nanometer"`.
  + A plain array `[x, y, z]` (legacy format, interpreted as nanometers).

- `defaultViewConfiguration` *(optional)*: A key-value map of default rendering settings for the entire dataset (e.g., default position, zoom level).

## ID Mapping Files

WEBKNOSSOS supports [dynamic, on-demand remapping of segment IDs](../proofreading/segmentation_mappings.md), so you can quickly switch between different agglomeration strategies for a segmentation layer. These mapping files, also known as agglomerate files, need to be precomputed.

Mapping files can be stored as HDF5 files or in a zarr3-based format, either locally or on remote object storage.
HDF5 files placed in the `agglomerates` directory of the segmentation layer are detected automatically.
Zarr3-based or remote mapping files need to be listed in the `attachments` of the layer in `datasource-properties.json` (see `dataLayers.attachments` above).

For example:

```
my_dataset                      # Dataset root
├─ segmentation                 # Dataset layer name (e.g., color, segmentation)
│  ├─ agglomerates         # parent directory for all mappings
│  │  ├─ my_mapping_file.hdf5   # one or more mapping files
│  │  ├─ different_mapping.hdf5 # one mapping file per pre-computed mapping strategy
```

Note that JSON mappings are deprecated and support will be removed in a future version.
