# Tutorial: Automation and Interoperability

In this tutorial, we explore two methods for downloading data:
First, we use the WEBKNOSSOS UI to download data as a TIFF stack.
Then, we automate this process using Python.
Additionally, we show you how to add a remote dataset to WEBKNOSSOS.
Let’s take a look!

Watch the full tutorial video or continue reading below.

![youtube-video](https://www.youtube.com/embed/Cz98_zO1Z2w)

## Download and Export

WEBKNOSSOS makes it easy to [download and export data and annotations as TIFF or OME-Zarr](../data/export_ui.md).
Start by creating a bounding box with the bounding box tool. Adjust it so that it covers the desired area.

![type:video](https://static.webknossos.org/assets/docs/tutorial-automation/01_create_bounding_box.mp4){: autoplay loop muted}

Then, select `Download` from the menu and open the `TIFF and OME-Zarr Export` tab.
Choose which layer you want to export and the bounding box covering the region you want to download.
Click `Export` and that’s it!
The TIFF stack is downloaded to your computer.

![type:video](https://static.webknossos.org/assets/docs/tutorial-automation/02_export_as_tiff.mp4){: autoplay loop muted}

To [automate this process with Python](../data/export_ui.md#downloading-through-python), follow the same initial steps.
Select `Python Client` in the download dialog, then copy the provided code snippet to get started.
You can also use the [Python library documentation](https://docs.webknossos.org/webknossos-py/) for more code examples on interacting with your data.

![type:video](https://static.webknossos.org/assets/docs/tutorial-automation/03_copy_python_code.mp4){: autoplay loop muted}

Run the code with Python on your computer to start the download process.
Extend the code as needed for more complex automations.
The Python library offers both regular downloads of datasets and streaming access for working with larger files.

![type:video](https://static.webknossos.org/assets/docs/tutorial-automation/04_run_the_code.mp4){: autoplay loop muted}

## Interoperability with Other Software Tools

WEBKNOSSOS integrates seamlessly with other analysis tools, such as Neuroglancer and Fiji.
Let’s see an example of [importing a Neuroglancer dataset](../data/streaming.md) into WEBKNOSSOS.

First, find a released dataset in OME-Zarr, N5 or Neuroglancer-Precomputed format that you would like to import and that is hosted in the cloud (S3, Google Cloud) or on any HTTPS server.
Copy the URL pointing to the data.

In WEBKNOSSOS, navigate to the dashboard:

1. Click `Add Dataset`.
2. Select the `Add Remote Dataset` tab.
3. Paste the URL, then click `Add Layer`.
4. Similar to adding local data, choose a target folder.
5. Provide a name for your dataset, set the voxel size, and click `Import`.

Once the dataset is imported, open it to start exploring!

![type:video](https://static.webknossos.org/assets/docs/tutorial-automation/05_import_n5.mp4){: autoplay loop muted}

---

That’s it! Now you know how to export data using the UI or Python and how to work with remote datasets.