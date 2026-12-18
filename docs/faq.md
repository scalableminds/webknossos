# FAQ

## What is the quickest way to get started with WEBKNOSSOS?
Signing up for a free account on [webknossos.org](https://webknossos.org) is the quickest way to get up and running. Create an account (a new organization is created automatically for you), upload your first dataset to work on, and invite co-workers and collaborators to help you with annotation and analysis.

## I am unsure if WEBKNOSSOS is for me or how to get started with my data
Feel free to reach out to us at [support@webknossos.org](mailto:support@webknossos.org). We are happy to help you get started with WEBKNOSSOS and can assist with dataset uploads and conversions.
We also offer intro calls to answer your questions or walk you through the platform.

## I have a very large dataset and need help annotating it
There are two options to help you with data annotation:

1. Invite collaborators to your WEBKNOSSOS organization, set up a project to work on, and assign them sub-volumes of your data for annotation. See the [page on tasks and projects for more info](./tasks_projects/tasks.md). 
2. Use our professional services: We offer both [manual annotation](https://webknossos.org/services/annotations) of your data and [automated segmentation](https://webknossos.org/services/automated-segmentation) of large-scale datasets.

## Where can I ask questions or report issues on WEBKNOSSOS?

We are always happy to help you by email or in a quick call. In addition, there is a community support forum for questions, bug reports, product updates, and community engagement. Visit us at [https://forum.image.sc/tag/webknossos](https://forum.image.sc/tag/webknossos).

Within WEBKNOSSOS, select `Help` > `Ask a Question` in the navigation bar (or click the `Help` tab at the right edge of the screen) to get an instant answer from the AI assistant or to send a message to the support team by email. Read more about [asking a question](./index.md#ask-a-question).

## How can I run machine learning analysis on my datasets with WEBKNOSSOS?

WEBKNOSSOS offers built-in tools for training your own AI models for image segmentation directly on the platform. You can train models for dense EM neuron segmentation or EM instance segmentation (e.g., nuclei, mitochondria) using your own ground truth annotations. 

To get started, check out our guide on [AI Model Training](./automation/ai_training.md), which explains how to prepare your annotations and configure the training. Once trained, you can apply your models to your datasets using our [AI Segmentation](./automation/ai_segmentation.md) tools.

We also have years of experience with automated machine learning analysis and [offer commercial automated analysis services](https://webknossos.org/services/automated-segmentation) if you need assistance with large-scale datasets.

If you prefer to run custom machine learning models outside of WEBKNOSSOS, you can download your annotations—either manually or scripted [through our Python library](https://docs.webknossos.org/webknossos-py/)—perform your ML analysis offline, and use WEBKNOSSOS to inspect the results.

## How can I use my dataset with WEBKNOSSOS?

WEBKNOSSOS supports [WKW (optimized), OME-Zarr (NGFF), Neuroglancer Precomputed, N5, KNOSSOS cubes](./data/index.md), and image stacks (converted on upload). You can also connect to Neuroglancer Precomputed, N5, and Zarr datasets hosted in the cloud (Google Cloud Storage, AWS S3).

Smaller datasets (up to several GB) can be [uploaded directly through the web interface](./data/upload_ui.md). For larger datasets, we recommend converting them with the [WEBKNOSSOS CLI](https://docs.webknossos.org/cli/) or uploading them with the [WEBKNOSSOS Python library](https://docs.webknossos.org/webknossos-py/examples/upload_image_data.html).

## Can I host the WEBKNOSSOS data in my own compute cluster (on-premise installation)?

WEBKNOSSOS consists of two components that allow for versatile deployment options:

1. The WEBKNOSSOS main component handles user and task management.
2. The datastore component serves the image data.

By default, the datastore is integrated into the main component, and they run on the same machine.
However, you can connect several datastores to a single WEBKNOSSOS instance and stream data from different storage locations, e.g., from your university's data center or a dedicated workstation in your lab.
Both components need to be publicly accessible via the Internet.

For example, the WEBKNOSSOS main component could be hosted on commercial cloud infrastructure whereas the datastore is hosted directly in your lab's cluster hardware.

[Contact us](mailto:support@webknossos.org) for commercial support, more information on (private) managed hosting, and custom deployment options.

## Can I further analyze my annotations outside of WEBKNOSSOS with Python?
Yes. You can [download](./data/export_ui.md) skeleton annotations as [NML files](./data/nml.md) and volume annotations as Zarr or WKW data.
Use our free [Python library](https://docs.webknossos.org/webknossos-py/) to work with these formats.

## How can I export a segmentation to use it in 3D Slicer, Blender, or for 3D printing?
Load the meshes of the segments you are interested in, then right-click them in the Segments tab and select `Download Meshes`. You get one STL file per segment, which you can open in 3D Slicer, Blender, ParaView, MeshLab, or your 3D printing software (e.g., PrusaSlicer or Cura). See [Downloading Meshes](./meshes/working_with_meshes.md#downloading-meshes) for details.

If you need the segmentation as a voxel volume (e.g., a labelmap) instead, export it as a TIFF stack or OME-Zarr from the [`Download` dialog](./data/export_ui.md).

## Newly registered users don't show up

An admin of your WEBKNOSSOS instance needs to activate new users who registered without an invitation.
Go to `Admin > Users` and set the filter of the `Status` column to `Deactivated` to find them. See [Activating New Users](./users/new_users.md#activating-new-users).
