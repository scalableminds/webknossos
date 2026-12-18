# Composing Datasets

You can compose a new dataset from the layers of existing datasets.
If the datasets are not in the same coordinate system, you can optionally define transforms during composition.
There are three ways to compose a new dataset:

1. **Without transforms**: Select the existing datasets to combine. No transforms are added.
2. **With WEBKNOSSOS landmarks**: Create landmark annotations (using the Skeleton tool) for each dataset. Then, combine the datasets while transforming one dataset to match the other.
3. **With BigWarp landmarks**: Like (2), but with landmarks that were created in BigWarp.

With landmarks (2 and 3), the first dataset is transformed to match the second one, either with an affine transformation or with thin plate splines.

- An affine transformation needs at least four landmark pairs that don't all lie in one plane. If all landmarks of a dataset lie in a single slice (e.g., a single z slice), three pairs are enough, as long as they do not lie on one line. The transformation is then fitted within that slice and doesn't scale along the axis of the slice. If the landmarks of both datasets lie in one slice, it only shifts the dataset along that axis by the distance between the two slices.
- Thin plate splines need landmarks that don't all lie in one plane. Otherwise, WEBKNOSSOS asks whether it should assume a constant shift along z. This works if all landmarks lie in one z slice.

If you don't have landmarks yet, combine the datasets without any transforms (1) and [register the layers](./registering_layers.md) in WEBKNOSSOS afterwards.

To start, open the `Compose from existing datasets` tab on the `Add Dataset` page. It also explains the options in more detail.

![youtube-video](https://www.youtube.com/embed/BV6Hw9v3pao)