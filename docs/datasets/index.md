# Managing Datasets

Working with 3D (and 2D) image datasets is at the heart of WEBKNOSSOS:

- [Upload datasets](../data/upload_ui.md) or [stream them](../data/streaming.md) from a remote server or the cloud.
- [Organize datasets](./organization.md) in folders and add tags and metadata.
- [Configure the default settings and permissions](./settings.md) of a dataset.
- [Compose new datasets](./composing.md) from the layers of existing ones.
- [Register the layers](./registering_layers.md) of a dataset to each other by placing matching landmarks.
- [Share your datasets](../sharing/dataset_sharing.md) with the public or with selected users.

If you are interested in the technical background, read about the [concepts behind WEBKNOSSOS datasets](../data/concepts.md).

Watch this tutorial to get started: 
![youtube-video](https://www.youtube.com/embed/LU-JnJ6SV_w)


## Example Datasets

For convenience and testing, we provide a list of sample datasets for WEBKNOSSOS:

- **Sample_e2006_wkw**  
  Raw SBEM data and segmentation (sample cutout, 120MB).  
  [https://static.webknossos.org/data/e2006_wkw.zip](https://static.webknossos.org/data/e2006_wkw.zip)  
  Connectomic reconstruction of the inner plexiform layer in the mouse retina.  
  M Helmstaedter, KL Briggman, S Turaga, V Jain, HS Seung, W Denk.  
  Nature. 08 August 2013. [https://doi.org/10.1038/nature12346](https://doi.org/10.1038/nature12346)

- **Sample_FD0144_wkw**  
  Raw SBEM data and segmentation (sample cutout, 316 MB).  
  [https://static.webknossos.org/data/FD0144_wkw.zip](https://static.webknossos.org/data/FD0144_wkw.zip)  
  FluoEM, virtual labeling of axons in three-dimensional electron microscopy data for long-range connectomics.  
  F Drawitsch, A Karimi, KM Boergens, M Helmstaedter.  
  eLife. 14 August 2018. [https://doi.org/10.7554/eLife.38976](https://doi.org/10.7554/eLife.38976)

- **Sample_MPRAGE_250um**  
  MRI data (250 MB).  
  [https://static.webknossos.org/data/MPRAGE_250um.zip](https://static.webknossos.org/data/MPRAGE_250um.zip)  
  T1-weighted in vivo human whole brain MRI dataset with an ultra-fine isotropic resolution of 250 μm.  
  F Lüsebrink, A Sciarra, H Mattern, R Yakupov, O Speck.  
  Scientific Data. 14 March 2017. [https://doi.org/10.1038/sdata.2017.32](https://doi.org/10.1038/sdata.2017.32)

## Using External Datastores

The system architecture of WEBKNOSSOS allows you to install a dedicated datastore server directly on your lab's cluster infrastructure.
This is useful for large datasets that should remain in your data center.
Dedicated datastores are only available for Enterprise installations. [Contact sales](mailto:sales@webknossos.org) to set one up.
