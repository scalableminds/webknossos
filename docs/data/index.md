# Data Sources and Upload / Download

WEBKNOSSOS uses several file formats for reading large-scale volumetric image data and storing skeleton and volume annotations. This section provides technical background on these formats, lists examples, and explains how to get data into and out of WEBKNOSSOS:

- [High-level concepts](./concepts.md) of datasets, layers, and magnifications
- [Uploading datasets](./upload_ui.md) through the web UI or Python
- [Streaming datasets](./streaming.md) from remote servers and the cloud
- [Exporting data](./export_ui.md) through the web UI, Python, or Zarr links
- The [NML file format](./nml.md) for skeleton annotations

WEBKNOSSOS natively supports loading and streaming data in the following formats:

- [WEBKNOSSOS-wrap (WKW)](./wkw.md)
- [OME-Zarr / NGFF](./zarr.md)
- [Neuroglancer precomputed](./neuroglancer_precomputed.md)
- [N5](./n5.md)
- [Image Stacks (through Conversion)](./image_stacks.md)

WEBKNOSSOS uses Zarr3 for all internal voxel data, both for the raw (microscopy) image data and for segmentations. Skeleton annotations are saved as NML files.

Datasets uploaded to webknossos.org are automatically converted to Zarr3 if their file format is supported. Alternatively, you can manually convert your datasets using the [WEBKNOSSOS CLI tool](https://docs.webknossos.org/cli/) or use a custom script based on the [WEBKNOSSOS Python library](https://docs.webknossos.org/webknossos-py/).

Read more about configuring datasets in the [dataset settings](../datasets/settings.md).
