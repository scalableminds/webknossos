package models.job

import com.scalableminds.util.enumeration.ExtendedEnumeration

object JobCommand extends ExtendedEnumeration {
  type JobCommand = Value

  /* NOTE: When adding a new job command here, do
   * - Decide if it should be a highPriority job
   * - Decide if it writes to the organization’s storage (see jobsWritingToStorage)
   * - Add it to the dbtool.js command enable-jobs and to defaultWorker in InitialDataService so it is available during development
   * - Add it to the migration guide (operators need to decide which workers should provide it)
   * - Add a human-readable name to label (otherwise emails show the raw command name)
   */

  val compute_mesh_file, compute_segment_index_file, convert_to_wkw, export_tiff, find_largest_segment_id,
      materialize_volume_annotation, render_animation, align_sections, infer_neurons, infer_instances,
      infer_mitochondria, train_neuron_model, train_instance_model, align,
  // No-longer supported jobs, kept here to be able to display old existing jobs:
  globalize_floodfills, train_model, infer_with_model, infer_nuclei = Value

  val highPriorityJobs: Set[Value] = Set(convert_to_wkw, export_tiff)
  val lowPriorityJobs: Set[Value] = values.diff(highPriorityJobs)

  // Jobs storing results as new datasets or layer attachments. They are refused while the storage quota is exceeded.
  val jobsWritingToStorage: Set[Value] = Set(
    align,
    align_sections,
    compute_mesh_file,
    compute_segment_index_file,
    infer_instances,
    infer_mitochondria,
    infer_neurons,
    materialize_volume_annotation
  )

  // Human-readable name, e.g. for use in emails
  def label(command: Value): String = command match {
    case `compute_mesh_file`             => "Mesh Generation"
    case `compute_segment_index_file`    => "Segment Index Computation"
    case `convert_to_wkw`                => "Dataset Conversion"
    case `export_tiff`                   => "TIFF / OME-Zarr Export"
    case `find_largest_segment_id`       => "Largest Segment ID Search"
    case `materialize_volume_annotation` => "Volume Annotation Merge"
    case `render_animation`              => "Dataset Animation"
    case `align_sections`                => "Section Alignment"
    case `infer_neurons`                 => "Neuron Segmentation"
    case `infer_instances`               => "Instance Segmentation"
    case `infer_mitochondria`            => "Mitochondria Segmentation"
    case `train_neuron_model`            => "Neuron Model Training"
    case `train_instance_model`          => "Instance Model Training"
    case `align`                         => "Alignment"
    case `globalize_floodfills`          => "Floodfill Globalization"
    case `train_model`                   => "Model Training"
    case `infer_with_model`              => "Model Inference"
    case `infer_nuclei`                  => "Nuclei Segmentation"
    case other                           => other.toString
  }
}
