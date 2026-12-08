# Image Stacks

WEBKNOSSOS works with a wide range of modern bio-imaging formats and image stacks:

- [Image file sequence](#single-layer-image-file-sequence) in one folder (TIFF, JPEG, PNG, DM3, DM4, etc.)
- [Multi layer file sequence](#multi-layer-image-file-sequence) containing multiple folders with image sequences that are interpreted as separate layers
- [Single-file images](#single-file-images) (OME-TIFF, TIFF, PNG, CZI, RAW, etc.)

Image stacks need to be converted to [Zarr](./zarr.md) or [WKW](./wkw.md) datasets for WEBKNOSSOS. The web upload on [webknossos.org](https://webknossos.org) does this automatically, or you can [convert them manually](#manual-conversion).

## Single-Layer Image File Sequence

When you upload multiple image files, they are sorted numerically, and each file is interpreted as a single section (slice) of a 3D dataset.
You can also upload the files bundled in a single folder (or ZIP archive).

As an example, the following file structure would create a dataset with one layer which has a z-depth of 3:

```
dataset_name/
├── image_1.tif
├── image_2.tif
├── image_3.tif
└── ...
```

## Multi-Layer Image File Sequence

Several of the image file sequences explained above can be combined into multiple [layers](./concepts.md#layers) of a single dataset.
For example, the following file structure (note the additional hierarchy level) would create a dataset with two layers (named `color` and `segmentation`):

```
dataset_name/
├── color
│ ├── image_1.tif
│ ├── image_2.tif
│ └── ...
└── segmentation
  └── ...
```

## Single-File Images

WEBKNOSSOS can import and convert most modern bio-imaging file formats. It works particularly well with:

- OME-TIFF
- TIFF
- PNG
- JPEG
- CZI
- RAW
- DM3
- DM4


## Manual Conversion

You can manually convert image stacks through:

- [WEBKNOSSOS CLI](https://docs.webknossos.org/cli/)
- [WEBKNOSSOS Python library](https://docs.webknossos.org/webknossos-py/)

### Conversion with the CLI

You can convert image stacks manually with the WEBKNOSSOS CLI.
The CLI tool expects all image files in a single folder with numbered file names.
After installing, you can convert image stacks to Zarr3 datasets with the following command:

```shell
pip install webknossos

webknossos convert \
  --voxel-size 11.24,11.24,25 \
  --name my_dataset \
  data/source data/target
```

This snippet converts the image stack in the directory `data/source` into a Zarr3 dataset at `data/target`.
The dataset has a `color` layer that contains your raw grayscale or color images.
The supplied `--voxel-size` is specified in nanometers.

Read the full documentation at [WEBKNOSSOS CLI](https://docs.webknossos.org/cli/).

### Conversion with Python

You can use the free [WEBKNOSSOS Python library](https://docs.webknossos.org/webknossos-py/) to convert image stacks to Zarr v3 or integrate the conversion as part of an existing workflow. 

```python
import webknossos as wk

def main() -> None:
    """Convert a folder of image files to a WEBKNOSSOS dataset."""
    dataset = wk.Dataset.from_images(
        input_path=INPUT_DIR,
        output_path=OUTPUT_DIR,
        voxel_size=(11, 11, 11),
        layer_category=wk.COLOR_CATEGORY,
        compress=True,
    )

    print(f"Saved {dataset.name} at {dataset.path}.")

    with wk.webknossos_context(token="..."):
        dataset.upload()


if __name__ == "__main__":
    main()
```

Read the full example in the WEBKNOSSOS [Python library documentation](https://docs.webknossos.org/webknossos-py/examples/create_dataset_from_images.html).

---

[Please contact us](mailto:support@webknossos.org) or [write a post in our support forum](https://forum.image.sc/tag/webknossos), if you have any issues with converting your datasets.
