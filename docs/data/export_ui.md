# Exporting Data

There are three ways to get data out of WEBKNOSSOS:

- The [`Download` dialog](#downloading-through-the-web-ui) in the web UI downloads annotations and exports cutouts of image data.
- The [Python library](#downloading-through-python) downloads datasets and annotations from your own scripts.
- [Zarr links](#streaming-through-zarr-links) stream datasets and annotations to other software without downloading them.

## Downloading through the Web UI

The `Download` dialog has three tabs:

- **`Download`**: Download the complete annotation, including all metadata, skeletons (as [NML files](./nml.md)), and volume layers (as Zarr by default). You can skip the volume layers entirely or download them as WKW files instead (not available for n-dimensional volume annotations).
- **`TIFF and OME-Zarr Export`**: Export cutouts of the data as OME-TIFF, TIFF stack, or OME-Zarr. This runs as a [long-running job](../automation/jobs.md).
- **`Python Client`**: Instructions for downloading the data with the [Python library](#downloading-through-python).

To open the `Download` dialog:

1. Click `Menu` in the toolbar.
2. Select `Download`.
3. Select the data you want to download or export.

![The "Download" dialog for exporting and downloading annotations and dataset layers. WEBKNOSSOS offers downloads as TIFF stacks, the native WEBKNOSSOS file formats, and through the Python library.](../images/download_dialog.gif)
/// caption
The `Download` dialog for exporting and downloading annotations and dataset layers. WEBKNOSSOS offers downloads as TIFF stacks, the native WEBKNOSSOS file formats, and through the Python library.
///

To export skeleton trees, nodes, and edges as CSV files, use the Skeleton tab in the right-hand sidebar rather than the `Download` dialog.

### Exporting TIFF / OME-Zarr Cutouts

To export a cutout of your data as a TIFF stack, OME-TIFF, or OME-Zarr:

1. Open the `TIFF and OME-Zarr Export` tab in the `Download` dialog.
2. Pick the layer to export.
3. Choose a bounding box, either one of your user-defined bounding boxes or the full layer.
4. Choose the format (TIFF stack, OME-TIFF, or OME-Zarr) and a magnification.
5. Start the export.

OME-Zarr exports are delivered as a single `.ozx` file, a zipped [OME-Zarr](./zarr.md) store following [NGFF RFC-9](https://ngff.openmicroscopy.org/rfc/9/). It contains the selected magnification plus all coarser ones already available on the layer, and WEBKNOSSOS accepts `.ozx` files as an upload format as well.

TIFF and OME-Zarr exports run as a [long-running job](../automation/jobs.md); you can track progress and download the result from the Jobs Overview page. Maximum volume and edge-length limits apply to the selected bounding box.

## Downloading through Python

The [WEBKNOSSOS Python library](https://docs.webknossos.org/webknossos-py/) downloads and uploads the datasets and annotations of your organization. For guides and examples, see the [Python library documentation](https://docs.webknossos.org/webknossos-py/). The `Python Client` tab of the [`Download` dialog](#downloading-through-the-web-ui) also shows a ready-to-use snippet for the current dataset or annotation.

Install the library with pip. We recommend using a virtual environment, e.g., with [`uv`](https://github.com/astral-sh/uv).

```bash
pip install webknossos
```

### Downloading Annotations
```python
import webknossos as wk

with wk.webknossos_context(
    token="<your_api_token>",
    url="https://webknossos.org"
):
    annotation = wk.Annotation.download("<annotation_id>")
```

### Downloading Datasets

```python
import webknossos as wk

with wk.webknossos_context(token="<your_api_token>", url="https://webknossos.org"):
    # Get a reference to the dataset without downloading it. 
    # Image data will be streamed when being accessed.
    remote_dataset = wk.Dataset.open_remote(
        dataset_id="<dataset_id>",
    )

    # You can access dataset layers via keys and as attributes.
    color_layer = remote_dataset.get_layer("color")
```

To access your data, the Python library needs your API token. You can find it in your [account settings](../users/password.md#authentication-token).

## Streaming through Zarr Links

Third-party software can access any dataset and volume annotation in WEBKNOSSOS through the Zarr streaming interface. WEBKNOSSOS serves the data according to the Zarr spec to any client, so it can replace cloud storage such as AWS S3 or Google Cloud Storage. At the same time, you keep all WEBKNOSSOS features for managing, searching, tagging, and securing datasets according to the FAIR (Findability, Accessibility, Interoperability, and Reuse of digital assets) principles.

This works regardless of the original file format of a dataset or annotation. WEBKNOSSOS converts the data on the fly.

To access and share a dataset through Zarr streaming, follow these steps:

1. Click `Menu` in the toolbar.
2. Select `Zarr Links`.
3. Click `Create Zarr Link` to make the resource available through the Zarr streaming interface. Set the `Expiration Date` as required. By default, links expire after one month.
4. Click the copy button (clipboard icon) to copy the Zarr link. Each layer has its own Zarr link, so copy the link of every layer you need.

![The Zarr Link dialog for sharing a dataset/annotation as a Zarr source for streaming to third-party services.](../images/zarr_links.jpeg)
/// caption
The Zarr Link dialog for sharing a dataset/annotation as a Zarr source for streaming to third-party services.
///

Zarr links are private: each link contains a unique access token, so only the people you give the link to can access the data. This is similar to [sharing annotations through links](../sharing/annotation_sharing.md). Zarr links expire after the chosen date, and you can revoke them at any time to keep control over your data.
