# Terminology

## Datasets

A **dataset** can consist of multiple **layer**s, which may be

* **segmentation layer**s or
* **color layer**s.

Layers contain image data in one or multiple **magnification**s or short **mag**s (see [mipmap](https://en.wikipedia.org/wiki/Mipmap) or [image pyramids](https://en.wikipedia.org/wiki/Pyramid_(image_processing)) for similar concepts).
The magnification `4` or `4-4-4` describes a downsampling factor of 4 in each dimension, `4-4-2` specifies anisotropic downsampling.
The image data in full resolution is referred to as the **finest** mag, e.g., `1-1-1`. Downsampled variants are **coarser**.

The **voxel size** describes the size of a voxel in mag `1`. The default unit is *nm*.

The underlying file formats Zarr and WKW use **chunks** as the unit of compression and **shards** as the unit of storage. A WKW block corresponds to a chunk, and a WKW file to a shard.


## Annotations

An **annotation** can consist of one or multiple **annotation layers**, which can either be a

* **volume annotation layer**, or **volume layer** in short ([main guide](./volume_annotation/index.md)), or
* **skeleton annotation layer**, or **skeleton layer** and **skeleton** in short ([main guide](./skeleton_annotation/index.md)).

**Volume-only** and **skeleton-only** annotations are restricted to the specific annotation layer type.

A **skeleton** consists of **trees** with nodes and edges, which may be organized in **groups**.
A tree is supposed to be a single connected component. Despite the name, it may contain cycles.

**Branchpoint**s are markers on nodes that you can quickly jump back to while annotating. They don't depend on the graph structure around the node.


## Tasks & Projects

A **task** specifies a desired annotation result. A **task instance** is the concrete copy of a task that is assigned to a user. A task may be handed out to several users for redundancy, resulting in several task instances, each with its own annotation. If the context is clear, task instances are also called tasks.

A **project** is a collection of tasks.

See also the [task and projects guide](./tasks_projects/index.md).

## Segments

At the lowest level, a **segment** is a group of annotated voxels that share the same ID. Segments can be as large as whole cell bodies or parts of cells, e.g., a single axon.

Typically, many segments make up a **segmentation**. You can paint segments manually with the WEBKNOSSOS volume annotation tools, or create larger segmentations of a dataset with third-party programs.

## Agglomerates

An **agglomerate** combines several (smaller) segments to reconstruct a larger biological structure. Typically, an agglomerate combines the fragments (supervoxels) of an over-segmentation created by an automated method, e.g., a machine learning system.
The graph that connects these fragments is called the **supervoxel graph**.
