# Dataset Sharing

Dataset sharing allows outside users to view your datasets and segmentation layers in WEBKNOSSOS.
Shared datasets can be accessed through a direct link or can be featured.
[Contact us](mailto:support@webknossos.org) to feature your dataset on [webknossos.org](https://webknossos.org).

The easiest way to get a sharing link is to click the `Share` button next to the position input in the toolbar at the top of the screen.
The sharing link also encodes your current view, such as the camera position and rotation, the zoom level, the visible layers, and the selected node ([details](./annotation_sharing.md#sharing-link-format)). This way, recipients see exactly what you see.

Sharing a dataset is useful for multiple scenarios:

- You recorded a novel microscopy dataset and want to include links to it in your paper or send them to reviewers. [Contact us](mailto:support@webknossos.org) to get short links such as https://wklink.org/5386.
- You created an interesting, highly accurate segmentation layer for an existing dataset and want to share it for your publication.
- You have published several datasets over the years and want a single gallery for all of them.

WEBKNOSSOS shares datasets either publicly (everyone can view them without logging in) or privately (viewing requires a login or a special link).

## Private Sharing

Outside users can only access a privately shared dataset with the correct link.
The link contains a unique authentication token, so anyone with this link can view the dataset.
The dataset is **not** listed publicly anywhere on your WEBKNOSSOS instance.

Private sharing lets outside users (reviewers, editors, journalists, etc.) look at your data without publishing it.

To share a dataset privately, follow these steps:

1. Navigate to your user dashboard and `Datasets`.
2. Select the dataset that you want to share and click on `Settings`.
3. Under the `Sharing & Permissions` tab, scroll down to the `Sharing Link` and copy it.

![Configure the Dataset Sharing](../images/dataset_settings_sharing.jpeg)
/// caption
Copy the private sharing link from the dataset settings.
///

To invalidate a sharing link, click the `Renew Authorization Token` button on the right-hand side of the link. This generates a new token, and the old link stops working. This button is only available for non-public datasets.

!!!warning
    Do not enable the `Make dataset publicly accessible` checkbox; otherwise, anyone with a link can access this dataset without needing to log in/authenticate.
    Public access rights are not required for private sharing.

## Public Sharing

Public sharing makes your dataset available to the general public.
Anyone can view the dataset on your WEBKNOSSOS instance without an account.

![The Featured Publications tab provides a public showcase of selected published, community datasets. ](../images/getting_started-datasets.jpeg)
/// caption
The Featured Publications tab provides a public showcase of selected published, community datasets. 
///

Public datasets are a convenient way to share your data after you have published it.
Anyone can explore your data in the browser without signing up for an account.

To share a dataset publicly, follow these steps:

1. Navigate to your user dashboard and `Datasets`.
2. Select the dataset that you want to share and click on `Settings`.
3. Under the `Sharing & Permissions` tab, scroll down to the checkbox `Make dataset publicly accessible` and enable it.
4. Copy the sharing link and distribute it through email, social media, messengers, etc.
5. Recommended: In the `Metadata` tab, add a `Description` and set a `Publication Date`.

![The Metadata tab overview](../images/dataset_settings_metadata.jpeg)
/// caption
It is recommended to add a description before sharing a dataset publicly.
///

!!! info 
    We recommend giving your datasets a meaningful name and description. Both are featured next to the data viewport in the Info tab in the main WEBKNOSSOS UI.