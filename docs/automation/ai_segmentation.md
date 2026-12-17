# AI Segmentation

While WEBKNOSSOS is great for manual annotation, some datasets are too big to annotate by hand, or you need results quicker. WEBKNOSSOS includes AI models for the automated segmentation of datasets. These features build on the WEBKNOSSOS team’s extensive experience in training and deploying AI models for large-scale image data analysis.

The automated analysis features are designed as a general solution for a wide range of (EM) datasets. Since datasets differ in staining protocols, imaging modalities, resolution, and quality, your results may vary. [Please contact us](mailto:hello@webknossos.org) for customized, fine-tuned solutions for your dataset. 

Watch this tutorial to learn about the segmentation process:
![youtube-video](https://www.youtube.com/embed/lZS2tOJYErw?si=ywXhaNlcacnXfxTn)

To start, click the `AI Analysis` button in the toolbar at the top. Its dropdown menu offers three options:

- **Run AI model:** Run pre-trained or custom AI models on your dataset.
- **Train new AI model:** Train your own AI models on your WEBKNOSSOS annotations to match your specific needs. Read more about [training](./ai_training.md).
- **Run AI Alignment:** Align datasets. Read more about [image alignment](./alignment.md).


## Pre-trained Models

WEBKNOSSOS offers several pre-trained models to get you started quickly:

*   **Neuron Segmentation:** This analysis is designed to work with serial electron microscopy data of neural tissue (brain/cortex) and will segment all neurons within the dataset. It is tuned for serial block-face electron microscopy (SBEM), MultiSEM and focused ion beam-SEM (FIB-SEM) data.
*   **Mitochondria Detection:** Run a pre-trained instance segmentation model for mitochondria detection. Optimized for EM data. Powered by [MitoNet (Conrad & Narayan 2022)](https://volume-em.github.io/empanada).
*   **Soma and Nuclei Detection:** Run a pre-trained instance segmentation model for soma and nuclei detection. Optimized for EM data.

## Your Custom Models

This section lists the custom models that you trained or uploaded to your organization. They build on our pre-trained models, but are customized to segment the biological structures you are interested in, or fine-tuned to the contrast and staining of your images.

## Analysis Settings

Before starting the analysis, you need to configure the following settings:

*   **New Dataset Name:** The name of the new dataset that will be created with the segmentation results.
*   **Image Data Layer:** The image layer from your current dataset that the model will use for analysis.
*   **Bounding Box:** The region of interest that you want to analyze. You can choose to analyze the full dataset or a specific bounding box that you have created.

You can also access `Advanced Settings` to further customize the analysis.

Before running a model on the full layer, we recommend a test run on a smaller bounding box.

## Credit Information

This section shows the available credits of your organization and the estimated cost of the analysis. Cost varies depending on the size of your dataset and the type of model you want to run. Read more about how credits work in the [Credits](./jobs.md#credits) section.

## Results

The computation time depends directly on the size of your dataset.
Expect a few hours for medium-sized volumetric EM datasets.
The result is available as a new dataset on your dashboard. You can monitor the status and progress of the analysis job from the [`Processing Jobs` page](./jobs.md) or wait for the email notification.


If you want to work with us on an automated analysis project, [please contact us](mailto:hello@webknossos.org). 
We would love to integrate analysis solutions for more modalities and use cases.

<!-- Keep info in sync with docs/automation/ai_training.md -->
!!! info 
    Automated analysis is only available on [webknossos.org](https://webknossos.org) at the moment. 
    If you want to set up automated analysis on-premise at your institute, [contact sales](mailto:sales@webknossos.org).
