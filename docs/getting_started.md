# Getting Started

Welcome to the WEBKNOSSOS documentation.
WEBKNOSSOS is a platform for [exploring large-scale 3D image datasets](./ui/index.md), [creating skeleton annotations](./skeleton_annotation/index.md) and [3D volume segmentations](./volume_annotation/index.md).
Since it is a web app, you can easily [collaborate](./sharing/index.md), [crowdsource](./tasks_projects/tasks.md) and [publish](https://webknossos.org) your work.

[Contact us](mailto:support@webknossos.org) or create a [pull request](https://github.com/scalableminds/webknossos/pulls) to suggest improvements to the documentation.

Check out this video to get started!
![youtube-video](https://www.youtube.com/embed/iw2C7XB6wP4)

## Create a webknossos.org Account

To get started with WEBKNOSSOS, sign up for a free account on [webknossos.org](https://webknossos.org).
Upload your own datasets or explore one of the many community datasets.

You get 50GB of storage for private datasets with the free tier.
For more data storage, check out the [pricing page for paid plans](https://webknossos.org/pricing) that covers storage costs and provides support services such as data format conversions.

Please [reach out to us](mailto:sales@webknossos.org) for local, on-premise hosting at your institute or custom solutions.

## Explore Published Datasets

[webknossos.org](https://webknossos.org) comes with a large number of published community datasets available for you to explore.
To get started, navigate to the `Featured Publications` tab on your [dashboard](./dashboard/index.md).
There, you find a list of all available public datasets.
Click on the dataset name to open the dataset.

![The list of available datasets](./images/dashboard_featured_publications.png)
/// caption
The list of available datasets
///

You can open any WEBKNOSSOS dataset for read-only viewing (“View” mode) or in editor-mode to create a new skeleton and/or volume annotation.
Three orthogonal viewports slicing the data along the major axis and a 3D viewport make up the main WEBKNOSSOS user interface.
Read more [about the user interface](./ui/index.md).

![The WEBKNOSSOS user interface consisting of three orthogonal viewports slicing the data along the major axis and a 3D viewport.](./images/main_ui.png)
/// caption
The WEBKNOSSOS user interface consisting of three orthogonal viewports slicing the data along the major axis and a 3D viewport.
///

You can use the following shortcuts to navigate the data.
These are the default bindings — keyboard shortcuts can be customized per user via **`Menu` → "Configure Shortcuts"** in the toolbar of the annotation or dataset view.
See the full list of [gestures and keyboard shortcuts](./ui/keyboard_shortcuts.md) for all available shortcuts and customization details.

| Shortcut                      | Operation                    |
| ----------------------------- | ---------------------------- |
| Left Mouse Drag or Arrow Keys      | Move In-Plane                |
| ++space++ or Mousewheel            | Move Forward                 |
| ++shift++ + ++space++ or Mousewheel | Move Backward                |
| ++i++ or ++alt++ + Mousewheel      | Zoom In                      |
| ++o++ or ++alt++ + Mousewheel      | Zoom Out                     |
| Scroll Mousewheel (3D View)        | Zoom In And Out              |
| Right Click Drag (3D View)         | Rotate 3D View               |
| ++period++                         | Toggle Viewport Maximization |


## Your First Annotation

To create your first annotation, click the `Create Annotation` button while in “View” mode.
WEBKNOSSOS will launch the main annotation page allowing you to navigate your dataset, place markers to reconstruct skeletons, or annotate segments as volume annotations.

You can perform various actions depending on the current tool - selectable in the toolbar at the top of the screen.
Note that the most important controls are always shown in the status bar at the bottom of your screen.
The first tool is the Move tool which allows navigating the dataset by moving the mouse while holding the left mouse button.
With the Skeleton tool, a left mouse click can be used to place markers in the data, called nodes.
Additionally, the left mouse button can also be used to navigate around, select or drag nodes.
The Brush tool and the Trace tool let you "paint" voxels to create volumetric annotations.
For a full rundown on the other annotation tools, such as the Eraser tool, the Voxel Pipette tool and the Fill tool, please refer to documentation on [skeleton](./skeleton_annotation/tools.md) and [volume](./volume_annotation/tools.md) annotations.

To open a context-sensitive menu with various actions, such as merging two trees or flood-filling a segment, use a right mouse click.
Use the mouse wheel or press ++space++ to move along the 3rd axis.

Read the guides about the [annotation UI](./ui/index.md), [skeleton annotation](./skeleton_annotation/index.md), or [volume annotation](./volume_annotation/index.md) for more details.

![Editing skeleton and volume annotations in the Annotation UI](./images/context_menu.png)
/// caption
Editing skeleton and volume annotations in the Annotation UI
///

## Tutorials
We have tutorials on a wide range of topics to get you started. Also check out our [YouTube channel](https://www.youtube.com/@webknossos) for video guides. 

- [Tutorial: Volume Annotation](./tutorials/volume_annotation.md)
- [Tutorial: Data Sharing with WEBKNOSSOS](./tutorials/data_sharing.md)
- [Tutorial: Automation and Interoperability](./tutorials/automation.md)
- [Tutorial: Annotating Ground Truth Data for Machine Learning](./tutorials/trainingdata_annotation.md)

## Learn More

Now you know the basics of WEBKNOSSOS.
Feel free to explore more features of WEBKNOSSOS in this documentation.

- [Dashboard](./dashboard/index.md)
- [Volume Annotations & Proofreading](./volume_annotation/index.md)
- [Skeleton Annotations](./skeleton_annotation/index.md)
- [Understanding the User Interface](./ui/index.md)
- [Keyboard Shortcuts](./ui/keyboard_shortcuts.md)
- [Collaboration & Sharing](./sharing/index.md)
- [Data Export and Interoperability](./data/export_ui.md)
- [Datasets](./datasets/index.md) and [Data Formats](./data/index.md)
- [User and Permission Management](./users/index.md)
- [Task and Project Management](./tasks_projects/index.md)
- [FAQ](./faq.md)

Stuck or have a question? Select `Help` > `Ask a Question` in the navigation bar to get an instant answer from our AI assistant or to message our support team directly from within WEBKNOSSOS. [Read more about asking a question](./index.md#ask-a-question).

Please contact us at [support@webknossos.org](mailto:support@webknossos.org) or [write a post in the WEBKNOSSOS support forum](https://forum.image.sc/tag/webknossos) if you need help with WEBKNOSSOS.
scalable minds also offers [commercial support, managed hosting, and feature development services](https://webknossos.org/pricing).

[Read the installation tutorial](./open_source/installation.md) if you wish to install the open source version of WEBKNOSSOS on your server.