# Uploading Datasets

You can upload datasets [through the web UI](#uploading-through-the-web-ui) or [with the Python library](#uploading-through-python).
To use data that is already hosted elsewhere without copying it, [stream it from a remote server or the cloud](./streaming.md) instead.

## Uploading through the Web UI

The easiest way to get started is to upload your dataset directly in the browser:

1. From the `Datasets` tab in the user dashboard, click the `Add Dataset` button.
2. Drag and drop your data (a folder, a zip archive or image files) into the upload section, or use `Choose folder` / `Choose files`.
   WEBKNOSSOS recognizes the format of your data from its file names and tells you whether it is ready to view or will be converted after the upload.
   Click `How should my folder look?` to see the expected folder structure for each format.
3. Check the dataset details, which are filled in automatically:
    - the *name* (proposed from the folder, archive or file names)
    - the target *folder*
    - additional *teams* that should have access to the dataset
    - the *voxel size* and its *unit* (e.g., nanometers), only if your data needs to be converted
4. Click the `Upload` button.

![youtube-video](https://www.youtube.com/embed/ZvUJrv86w8w?start=17)

### Supported File Formats

Internally, WEBKNOSSOS uses the [Zarr3](./zarr.md) format by default to display your data.
If your data is already in [WKW](./wkw.md), [Zarr, or Zarr3](./zarr.md) format, drag your folder (or a ZIP archive of that folder) into the upload view.

If your data is in another format, you can either:

- **Upload it as is**, and WEBKNOSSOS converts it automatically ([webknossos.org](https://webknossos.org) only).
  Depending on the size of the dataset, the conversion takes some time.
  You can check the progress on the [`Jobs`](../automation/jobs.md) page or in the `Datasets` tab of the dashboard, and WEBKNOSSOS sends you an email when it is done.
- **Convert it yourself**, for example with:
    - the [WEBKNOSSOS CLI](https://docs.webknossos.org/cli/), which converts many formats, or
    - the [WEBKNOSSOS Python library](https://docs.webknossos.org/webknossos-py/) for custom conversion scripts.

The following file formats are supported for uploading (and conversion):

- [WKW dataset](./wkw.md)
- [OME-Zarr datasets](./zarr.md)
- [Image file sequence](./image_stacks.md#single-layer-image-file-sequence) in one folder (TIFF, JPEG, PNG, DM3, DM4)
- [Multi Layer file sequence](./image_stacks.md#multi-layer-image-file-sequence) containing multiple folders with image sequences that are interpreted as separate layers
- [Single-file images](./image_stacks.md#single-file-images) (OME-TIFF, TIFF, PNG, CZI, RAW, etc.)
- [Neuroglancer Precomputed datasets](./neuroglancer_precomputed.md)
- [N5 datasets](./n5.md)

### Supported Data Types

The following table lists the supported data types for color and segmentation layers:

|   dtype    | Color Layers  |       Segmentation Layers   |
|------------|------------|------------|
|   uint8    |       ✓     |   ✓                       |
|   uint16   |       ✓     |   ✓                       |
|   uint24  rgb  |       ✓   |   does not apply        |
|   uint32   |       ✓     |   ✓                       |
|   uint64   |       ✗     |  ✓                        |
|   |  |  |
|    int8    |       ✓     |        ✓  (ids should¹ still be positive) |
|    int16   |       ✓     |        ✓  (ids should¹ still be positive) |
|    int32   |       ✓     |        ✓  (ids should¹ still be positive) |
|    int64   |       ✗     |        ✓  (ids should¹ still be positive) |
|   |  |  |
|    float   |       ✓     |        ✗                   |
|    double  |       ✗     |        ✗                   |

¹ Negative segment IDs are rendered, but you can only interact with (and annotate) segments with positive IDs.

Once the data is uploaded (and converted, if necessary), you can configure the dataset's [settings](../datasets/settings.md), e.g., to double-check layer properties, fine-tune access rights, or set default values for rendering.

## Uploading through Python

To automate dataset uploads, use the [WEBKNOSSOS Python library](https://docs.webknossos.org/webknossos-py/). It lets you create, manage, and upload datasets.

The following example creates a dataset from a folder of images, optimizes it, and uploads it to WEBKNOSSOS:

```python
from pathlib import Path

import webknossos as wk


def main() -> None:
    # Log in using your API token from https://webknossos.org/account/token
    wk.login(token="YOUR_API_TOKEN")

    dataset = wk.Dataset.from_images(
        Path("./testdata/tiff"),
        "tiff_dataset_upload",
        voxel_size=(12, 12, 12),
    )
    dataset.compress()
    dataset.downsample()

    remote_dataset = dataset.upload()
    url = remote_dataset.url
    print(f"Successfully uploaded {url}")


if __name__ == "__main__":
    main()
```

Uploading requires authentication with an API token; you can find it in your [user profile settings](../users/password.md#authentication-token). For more examples, refer to the [Python library documentation](https://docs.webknossos.org/webknossos-py/index.html).
