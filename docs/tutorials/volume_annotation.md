# Tutorial: Volume Annotation with WEBKNOSSOS

In this tutorial, we explore the volume annotation features of WEBKNOSSOS. We cover everything from opening and annotating a published dataset to using basic and advanced annotation tools. Additionally, we explain meshes and the layer system of WEBKNOSSOS. Let’s get started!

Watch the full tutorial video or continue reading below.

![youtube-video](https://www.youtube.com/embed/nWJ-ZmFJiN8)

If you already have an account, go to the `Featured Publications` tab of the dashboard. Otherwise, sign up for free in less than a minute on [https://webknossos.org](https://webknossos.org).

Select a dataset from the list of publications to start annotating a demo dataset. You can also open one of your own datasets (to learn how to upload a dataset, see the [Data Sharing tutorial](./data_sharing.md)).

## Creating an Annotation

Click `Create Annotation` to begin. Navigate through the dataset and zoom in to find the cell you want to annotate.

![type:video](https://static.webknossos.org/assets/docs/tutorial-volume-annotation/01_create_annotation.mp4){: autoplay loop muted}

Select the brush tool to create your first volume annotation. Brush over a segment. Use the eraser tool to correct mistakes.

![type:video](https://static.webknossos.org/assets/docs/tutorial-volume-annotation/02_brushing_and_erasing.mp4){: autoplay loop muted}

Create a new segment by selecting a new segment ID. Use the trace tool to draw more precise contours.

![type:video](https://static.webknossos.org/assets/docs/tutorial-volume-annotation/03_new_segments_lasso.mp4){: autoplay loop muted}

## Smart Annotation Tools

Now, let’s explore the smart tools of WEBKNOSSOS. First, activate the Quick Select tool. In its settings, choose the number of sections you'd like to predict. Then, click a cell to segment it automatically across the chosen number of sections. Repeat this as often as needed, and your cell is segmented in no time! Alternatively, draw a rectangle around the cell you'd like to segment.

![type:video](https://static.webknossos.org/assets/docs/tutorial-volume-annotation/04_new_AI_quick_select.mp4){: autoplay loop muted}

Tips:

- Quick Select takes the current zoom level into account. Zoom in further to segment smaller structures more accurately.
- For long and complex shapes, draw multiple rectangles on different parts of the shape. The annotations merge into one segment.

![type:video](https://static.webknossos.org/assets/docs/tutorial-volume-annotation/04_new_tip_long_cell.mp4){: autoplay loop muted}

Now, annotate a segment on a new slice. Skip a few sections forward and annotate again. To interpolate between the two sections, click the `Interpolation` tool. WEBKNOSSOS automatically annotates all slices in between.

![type:video](https://static.webknossos.org/assets/docs/tutorial-volume-annotation/05_interpolating.mp4){: autoplay loop muted}

Repeat this fast workflow as often as you need. The combination of these two tools enables highly efficient 3D annotation.

![type:video](https://static.webknossos.org/assets/docs/tutorial-volume-annotation/05_new_interpolation.mp4){: autoplay loop muted}

## 3D Meshes

Right-click your freshly annotated segment and click `Compute Mesh (ad-hoc)`. Hide the planes in the 3D viewport to fully enjoy your 3D mesh.

![type:video](https://static.webknossos.org/assets/docs/tutorial-volume-annotation/06_computing_mesh.mp4){: autoplay loop muted}

For even more impressive meshes, go to the Featured Publications and choose a dataset with a precomputed mesh file. Right-click a segment and choose `Load Mesh (precomputed)`. Maximize the 3D viewport and enjoy the view!

![type:video](https://static.webknossos.org/assets/docs/tutorial-volume-annotation/07_mesh_PB.mp4){: autoplay loop muted}

## Layer System

WEBKNOSSOS uses a layer system similar to Photoshop. Usually, the raw data layer is at the top, optionally followed by additional color layers. You can change the opacity of the layers and use the histograms to adjust the contrast of your data.

![type:video](https://static.webknossos.org/assets/docs/tutorial-volume-annotation/08_layer_system_01.mp4){: autoplay loop muted}

Below, you find the layers for volume and skeleton annotations. You can toggle the visibility and set the opacity of the annotations as needed. Once a volume annotation layer is active, you can start annotating.

![type:video](https://static.webknossos.org/assets/docs/tutorial-volume-annotation/09_toggling_visibility.mp4){: autoplay loop muted}