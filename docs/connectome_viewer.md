# Synapse and Connectome Viewer

While WEBKNOSSOS supports many imaging domains, the Synapse and Connectome Viewer is designed especially for neuroscience use cases. It lists the incoming and outgoing synapses of a selected segment (cell) in a neuronal segmentation.

Synapse locations, types, and partners must be precomputed outside of WEBKNOSSOS (for example with [Voxelytics](https://voxelytics.com)). WEBKNOSSOS can then load the resulting connectivity maps ("connectomes") for interactive analysis.

## Features

- Visualization of all synapse locations of a segment
- Visualization of the agglomerate tree of a segment
- Display of metadata such as synapse types (e.g., "dendritic shaft", "spine head", or "soma")
- Filtering by synapse type or direction

![The Synapse and Connectome viewer displays the incoming and outgoing synaptic connections for a selected neuron.](./images/connectome_viewer.jpeg)
/// caption
The Synapse and Connectome viewer displays the incoming and outgoing synaptic connections for a selected neuron.
///

## Getting Started

The viewer is available in the Connectome tab of the right sidebar. The tab is only shown if your dataset contains a matching [connectome file](#configuration).

- Enter one or several segment IDs in the input field at the top of the tab, or right-click a segment in the XYZ viewports and select `Import Synapses`.
- Load several segments at the same time to highlight their shared synaptic partners.
- In addition to the synapse locations, which are shown as nodes, WEBKNOSSOS loads the agglomerate tree of the selected segments for context.

## Configuration

For WEBKNOSSOS to detect your HDF5 connectome file, place it in a `connectomes` subdirectory of the corresponding segmentation layer:

```
my_dataset                          # Dataset root
├─ segmentation                     # Dataset layer name (e.g., color, segmentation)
│  ├─ connectomes                   # Parent directory for connectome files
│  │  ├─ my_connectome.hdf5         # one or more connectome files
│  │  ├─ different_connectome.hdf5
```

Connectome files in the zarr3-based format or on remote object storage are not detected automatically. List them in the `attachments` of the segmentation layer in `datasource-properties.json` instead.

## Connectome File Format

The connectome file format is under active development and changes frequently. [Contact us](mailto:support@webknossos.org) for the latest file format specification and configuration help.
