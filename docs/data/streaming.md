# Streaming from Remote Servers and the Cloud

WEBKNOSSOS supports loading and remotely streaming [Zarr](https://zarr.dev), [Neuroglancer precomputed format](https://github.com/google/neuroglancer/tree/master/src/neuroglancer/datasource/precomputed), and [N5](https://github.com/saalfeldlab/n5) datasets from remote sources (for example, cloud storage such as S3/GCS or an HTTP server).
WEBKNOSSOS supports loading Zarr datasets according to the [OME NGFF v0.4 spec](https://ngff.openmicroscopy.org/specifications/0.4/index.html) and [OME NGFF v0.5 spec](https://ngff.openmicroscopy.org/specifications/0.5/index.html).

WEBKNOSSOS can load several remote sources and assemble them into one dataset with multiple layers, for example one Zarr source for `color` and one for `segmentation`.
If you create the remote Zarr dataset with the [WEBKNOSSOS Python library](https://docs.webknossos.org/api/webknossos/dataset/dataset.html), all layers will be automatically detected. 
With other converters, you may need to add the layers separately.

1. From the `Datasets` tab in the user dashboard, click the `Add Dataset` button.
2. Select the `Add Remote Dataset` tab.
3. For each layer, provide:
    - a URL or domain/collection identifier to locate the dataset on the remote service (supported protocols are HTTPS, Amazon S3, and Google Cloud Storage),
    - credentials for accessing the remote service (optional).
4. Click the `Add Layer` button.
5. WEBKNOSSOS infers as many dataset properties (voxel size, bounding box, etc.) as possible and shows a preview of the [WEBKNOSSOS `datasource` configuration](../data/concepts.md#dataset-metadata-specification) for you to review.
   Consider setting the dataset `name` property and double-check all other properties.
6. Click `Import` to finish.

WEBKNOSSOS can also import URIs from [Neuroglancer](https://github.com/google/neuroglancer). When viewing a dataset on a Neuroglancer instance in the browser,
copy the URI from the address bar and paste it into the `Add Remote Dataset` tab to view the dataset in WEBKNOSSOS.

Keep in mind:

- WEBKNOSSOS does **not** download or copy remote datasets. Any data you view is streamed read-only from the remote source.
- Remote datasets don't count against your storage quota on WEBKNOSSOS.
- Annotations, access rights, and other WEBKNOSSOS data are stored in WEBKNOSSOS and don't affect the remote source.
- Streaming may incur costs or count against usage limits of the third-party service. Check with the service provider or dataset owner.

![youtube-video](https://www.youtube.com/embed/43dvqqAg_MQ)
