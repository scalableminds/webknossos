package com.scalableminds.util

import com.scalableminds.util.geometry.Vec3Int
import com.scalableminds.util.objectid.ObjectId

import scala.concurrent.duration.FiniteDuration

object Msg {
  val initialDataNotEnabled: String =
    "Initial data (sample organization) is not enabled for this WEBKNOSSOS instance."
  val maintenanceNotFound: String = "Maintenance entry could not be found."
  val publicationNotFound: String = "Publication could not be found."
  val shortLinkNotFound: String = "No shortlink with this key could be found."
  val zipFileNotFound: String = "No or invalid zip file specified."
  val notAllowed: String = "You are not authorized to view or edit this resource."
  val notFound: String = "Could not find or access the requested resource."
  object AgglomerateDiff {
    val failed: String = "Could not compute the difference of the agglomerate to the reference agglomerate view."
    val segmentNotInAgglomerate: String = "The given segment is not part of the agglomerate."
    val noReferenceAgglomerate: String =
      "The given segment is not part of any agglomerate of the reference agglomerate view."
  }
  object AgglomerateGraph {
    val failed: String = "Could not look up an agglomerate graph for requested agglomerate."
    def tooManyNodes(count: Int, limit: Int): String = s"Agglomerate has too many nodes ($count > $limit)"
    def tooManyEdges(count: Int, limit: Int): String = s"Agglomerate has too many edges ($count > $limit)"
  }
  object AgglomerateTree {
    val failed: String = "Could not generate agglomerate tree."
  }
  object AiInference {
    val notFound: String = "Could not find requested AI inference."
  }
  object AiModel {
    val dataStoreMismatch: String = "Cannot use AI model on a dataset on a different data store."
    def nameTaken(name: String): String =
      s"An AI model with the name “$name” already exists. Please choose a different name."
    val notFound: String = "Could not find requested AI model."
    val updatingFailed: String = "Could not update AI model’s name and comment."
    val updatingSharedFailed: String = "Could not update the organizations that may access the AI model."
    val notOwned: String = "Only the owner of the AI model can perform this change."
    object FinishUpload {
      val notPending: String = "Cannot finish upload to path for AI model that is not currently marked as pending."
      val wrongOrga: String = "Cannot finish upload to path for AI models of other organizations."
    }
    object Delete {
      val referencedByInferences: String = "Cannot delete AI models that are referenced by existing inferences."
      val pretrained: String = "Pretrained AI models cannot be deleted."
      val notAllowed: String = "Only the owner of the AI model or an administrator of its organization can delete it."
    }
    object Reserve {
      val notPending: String = "Cannot reserve upload to path for AI model that is not currently marked as pending."
      val wrongOrga: String = "Cannot publish AI model to a different organization than it was reserved for."
    }
    object Training {
      val zeroAnnotations: String = "Need at least one training annotation for model training."
    }
  }
  object AlignmentProject {
    val notFound: String = "Could not find the requested alignment project."
    val noAdminOrDatasetManager: String =
      "Alignment projects are only available to administrators and dataset managers."
    def nameTaken(name: String): String =
      s"An alignment project with the name “$name” already exists. Please choose a different name."
    val emptyName: String = "The name of an alignment project must not be empty."
    val notUploading: String = "The upload of this alignment project has already been finished."
    val uploadUnfinished: String = "The upload of this alignment project has not finished yet."
    val uploadValidationFailed: String = "Could not validate alignment project information for upload."
    val finishUploadFailed: String = "Could not finish the alignment project upload."
    val reportUploadFailed: String = "Could not report the alignment project upload to WEBKNOSSOS."
    val unzipFailed: String = "Could not unzip the uploaded file."
    def directoryExists(directory: String): String = s"Alignment project directory $directory already exists."
    def directoryMissing(directory: String): String = s"Alignment project directory $directory does not exist."
    object Csv {
      val notFound: String = "No CSV file was found among the uploaded files."
      def multipleFound(paths: Seq[String]): String =
        s"Expected exactly one CSV file, found ${paths.length}: ${paths.mkString(", ")}."
      val unreadable: String = "The CSV file could not be read."
      val notAttached: String = "No CSV file was attached."
      val invalidCurrentPath: String = "Invalid path of the current CSV."
      val storeFailed: String = "Could not store the new CSV file."
      val noTiles: String = "The CSV file contains no tiles."
      def sectionsNotContinuous(missing: Int, first: Int, last: Int): String =
        s"Section numbers are not continuous: section $missing is missing between $first and $last."
      def invalidRow(rowNumber: Int, problem: String): String = s"Row $rowNumber: $problem"
      // The following describe the problem of a single row, see invalidRow.
      def sectionNotInteger(section: String): String = s"""section number "$section" is not an integer."""
      def positionNotNumeric(x: String, y: String): String = s"""position "$x,$y" is not numeric."""
      val emptyPath: String = "the path is empty."
      def pathNotRelative(path: String): String = s"""path "$path" must be relative to the CSV file."""
      def tooFewColumns(minColumnCount: Int, found: Int): String =
        s"expected at least $minColumnCount columns (section,x,y,path), found $found."
    }
    val notReady: String = "Alignments can only be started for alignment projects with a valid, fully uploaded CSV."
    val inputDataDeleted: String = "The input data of this alignment project has been deleted."
    val invalidSectionRange: String = "The selected section range is not within the sections of the alignment project."
    val invalidVoxelSize: String = "Each component of the voxel size must be larger than 0."
    val deleteFailed: String = "Could not delete the alignment project."
  }

  object Annotation {
    val fetchOldPrecedenceLayerNeedsAnnotationId: String =
      "Annotation id is required to fetch old precedence layer."
    val notFound: String = "Annotation could not be found or accessed."
    val notFoundConsiderLogin: String =
      "Annotation could not be found or accessed. You may need to log in to see it."
    val cancelled: String = "This annotation is marked as cancelled and cannot be viewed."
    def invalidType(typ: String): String = s"The supplied annotation type “$typ” is not a valid annotation type."
    val publicWritesFailed: String = "Could not convert annotation to json."
    val sandboxSkeletonOnly: String = "Sandbox annotations are currently available as skeleton only."
    val createFailed: String = "Could not create annotation."
    val createTracingsFailed: String = "Could not set up annotation layers."
    val finishFailed: String = "Could not finish/archive the annotation."
    val finished: String = "Annotation is archived."
    val allFinished: String = "All selected annotations were finished/archived."
    val notActive: String = "The annotation is not active and cannot be finished."
    val finishNotAllowed: String = "Could not access annotation to finish it."
    def reserveTooManyIds(limit: Int): String = s"Cannot reserve more than $limit ids in one request."
    val reserveTooFewIds: String = "Must reserve at least one id."
    val reservedIdsExhausted: String = "No more ids can be reserved, because the largest possible id was reached."
    val reserveIdsOnlyInConcurrentMode: String =
      "Ids can only be reserved while the annotation is in live collaboration mode. The collaboration mode was probably changed in the meantime. Please reload the page."
    val invalidUnusedIdRange: String = "Invalid range of unused ids."
    def reservedIdsTracingIdMismatch(domain: String): String =
      s"The tracingId must be empty for annotation-scoped id domains and set for all others (domain $domain)."
    val countListableFailed: String = "Could not count listable annotations."
    val duplicateFailed: String = "Could not duplicate annotation."
    val nameNotAvailable: String = "Could not determine name for annotation."
    def idForTracingFailed(tracingId: String): String = s"Could not determine annotation id for tracing id $tracingId."
    val mismatchingSkeletonIdsAndTracings: String = "Annotation has mismatching skeleton ids and tracings."
    val mismatchingVolumeIdsAndTracings: String = "Annotation has mismatching volume ids and tracings."
    val multiLayersSkeletonNotImplemented: String =
      "This feature is not implemented for annotations with more than one skeleton layer."
    val multiLayersVolumeNotImplemented: String =
      "This feature is not implemented for annotations with more than one volume layer."
    val needsEitherSkeletonOrVolume: String = "Annotation needs at least one skeleton or volume layer."
    val transfereeNoDatasetAccess: String =
      "Cannot transfer annotation to a user who has no access to the dataset."
    val typesEmpty: String = "No annotation types specified."
    val volumeBucketsNotEmpty: String =
      "Cannot make mapping editable in an annotation with mutated volume data."
    val determineTargetVersionFailed: String = "Could not determine target version for annotation."
    val findEditableMappingsFailed: String = "Could not find editable mappings for annotation."
    val findPendingUpdatesFailed: String = "Could not find pending updates for annotation."
    val findSkeletonRawFailed: String = "Could not find raw skeleton tracing."
    val findTracingsFailed: String = "Could not find tracings for annotation."
    val findVolumeRawFailed: String = "Could not find raw volume tracing."
    val flushAnnotationInfoFailed: String = "Could not flush annotation info."
    val flushBookmarksFailed: String = "Could not flush annotation bookmarks."
    val flushEditableMappingUpdaterBuffersFailed: String =
      "Could not flush editable mapping updater buffers."
    val initEditableMappingUpdaterFailed: String =
      "Could not initialize EditableMappingUpdater."
    val flushUpdatedTracingsFailed: String = "Could not flush updated tracings."
    val getAnnotationFailed: String = "Could not retrieve annotation from tracing store."
    val getEditableMappingFailed: String = "Could not retrieve editable mapping."
    val getEditableMappingInfoRawFailed: String = "Could not retrieve raw editable mapping info."
    val getNewestMaterializedFailed: String = "Could not find newest materialized annotation."
    val getWithTracingsFailed: String = "Could not retrieve annotation with tracings."
    val makeEditableNoBaseMapping: String = "Cannot make editable: no base mapping is set."
    val makeEditableChunkedGraphMapping: String =
      "Cannot make editable: this mapping is served by a chunkedgraph (CAVE). Its edits are sent to CAVE directly."
    val revertWithChunkedGraphMapping: String =
      "Cannot restore an older version: a volume layer uses a chunkedgraph (CAVE) mapping. " +
        "Edits of the graph are not part of the annotation's history, so restoring could not take them back."
    val updateRemoteFailed: String = "Could not update remote annotation info."
    val downloadNoLayers: String = "Cannot download annotation that has no layers."
    val uploadEditableMappingIncompleteInformation: String =
      "Could not store editable mapping, either file or baseMappingName is missing."
    object Restrictions {
      val notFound: String = "Could not determine annotation access restrictions."
      val failedToCheck: String = "Could not check annotation access."
    }
    object LayerRegistration {
      val tooFewLayers: String = "Registering layers needs a dataset with at least two layers."
      def layerNotFound(layerName: String): String = s"The dataset has no layer “$layerName”."
      val createFailed: String = "Could not create the layer registration annotation."
      val listFailed: String = "Could not list the layer registration annotations."
    }
    object Merge {
      val failed: String = "Could not merge annotations."
      val success: String = "Merging annotations was successful."
      val noAccessOnMerged: String = "Could not access merged annotation."
      val failedCompound: String = "Could not merge annotations for compound view."
      val mergeVolumeFailed: String = "Could not merge volume tracings."
      val mergeBookmarksFailed: String = "Could not merge annotation bookmarks."
      val mergeVolumeDataFailed: String = "Could not merge volume data."
    }
    object Reset {
      val failed: String = "Could not reset annotation to base state."
      val success: String = "Annotation was successfully reset."
      val tasksOnly: String = "Resetting an annotation to base state is only implemented for tasks."
    }
    object Revert {
      val editableMappingDataFailed: String = "Could not revert editable mapping data."
      val getSourceFailed: String = "Could not get source version for annotation revert."
      val revertDistributedElementsFailed: String = "Could not revert distributed annotation elements."
      def sourceVersionNotEarlier(sourceVersion: Long, newVersion: Long): String =
        s"Trying to revert to v$sourceVersion in v$newVersion, but can only revert to earlier versions."
      val volumeDataFailed: String = "Could not revert volume data."
    }
    object Reopen {
      val notFinished: String = "The requested annotation is not finished or archived, so it cannot be reopened."
      val notAllowed: String = "You do not have permission to reopen this annotation."
      def tooLate(duration: FiniteDuration): String =
        s"The annotation cannot be reopened anymore, since it has been finished for too long (configured as $duration)."
      val failed: String = "Could not reopen the annotation."
      val success: String = "Annotation was reopened."
      val updateStateFailed: String = "Could not update state of annotation."
    }
    object Lock {
      val explorationalsOnly: String = "Only explorational annotations can be locked."
      val failed: String = "Could not change the isLockedByOwner state of the annotation."
      val notAllowed: String =
        "Only the owner of this annotation has permission to change the locked state of an annotation."
      val success: String = "The locking state of the annotation was successfully updated."
    }
    object Mutex {
      val acquireFailed: String = "Could not acquire annotation editing mutex."
      val releaseFailed: String = "Could not release annotation editing mutex."
      val acquireOrGetFailed: String = "Trying to acquire or find current annotation mutex failed."
      val upsertingMutexInfoFailedWithMultipleAttempts: String =
        "Could not find mutex for annotation after multiple retries."
    }
    object CollaborationMode {
      val onlyExplorationalOrTask: String =
        "Changing the collaboration mode is only allowed for explorational and task annotations."
    }
    object Edit {
      val failed: String = "Could not update the annotation."
      val success: String = "Successfully updated the annotation."
      val accessingTeamFailed: String = "Could not access a team during annotation shared team update."
      val notAllowed: String = "You do not have permission to edit this annotation."
      val viewConfigurationFailed: String = "Could not update the view configuration for this annotation."
      val noPermissionsToUpdateName: String =
        "Could not update the name of the annotation due missing update permissions."
      val noPermissionsToUpdateVisibility: String =
        "Could not update the visibility of the annotation due missing update permissions."
      val noPermissionsToUpdateDescription: String =
        "Could not update the description of the annotation due missing update permissions."
      val noPermissionsToUpdateTags: String =
        "Could not update the tags of the annotation due missing update permissions."
    }
    object ApplyUpdate {
      val updateGroupVersionsNotSortedDesc: String =
        "Annotation update group versions are not sorted in descending order."
      val prefillBucketBufferFailed: String = "Could not prefill bucket buffer for annotation update."
      val failed: String = "Could not apply annotation updates."
      val innerFailed: String = "Could not apply inner annotation updates."
      val addEditableMappingFailed: String = "Could not add editable mapping during annotation update."
      val addLayerFailed: String = "Could not add layer during annotation update."
      val editableMappingActionFailed: String =
        "Could not apply editable mapping action during annotation update."
      val resetToBaseFailed: String = "Could not reset to base during annotation update."
      val revertToVersionFailed: String = "Could not revert to version during annotation update."
      val updateBookmarkFailed: String = "Could not update bookmark during annotation update."
      val skeletonActionFailed: String = "Could not apply skeleton action during annotation update."
      val volumeActionFailed: String = "Could not apply volume action during annotation update."
      val layerNameTaken: String =
        "An annotation layer with this name already exists in this annotation. Please change it to prevent duplicates."
      val onlyOneSkeletonAllowed: String = "Only one skeleton layer is allowed per annotation."
      val mappingIsLocked: String = "Cannot modify mapping in a locked annotation."
      val authorIdMismatch: String = "Annotation updates can only be stored with the requesting user as author."
    }
    object Download {
      val failed: String = "Could not download annotation."
      val fetchVolumeLayerFailed: String = "Could not fetch volume annotation layer."
      val fetchSkeletonLayerFailed: String = "Could not fetch skeleton annotation layer."
      val fetchNotSkeleton: String = "Cannot fetch skeleton annotation: not a skeleton layer."
      val fetchNotVolume: String = "Cannot fetch volume annotation: not a volume layer."
      val fetchTypeMismatch: String = "Type mismatch when fetching annotation layer for download."
      val multipleSkeletons: String = "Cannot download annotation with multiple skeleton layers."
      val volumeNameForMultiple: String = "Cannot download multiple volume layers if volume name is passed."
      val findUserFailed: String = "Could not find or access annotation user."
      val zipNmlFailed: String = "Could not add NML file to zip archive."
      val fetchBookmarksFailed: String = "Could not fetch the bookmarks of the annotation."
      val notAllowed: String = "You do not have permission to download this annotation."
      val writeToFileFailed: String = "Could not write annotation to temporary file for download."
    }
    object Volume {
      def largestSegmentIdExceedsRange(id: Long, elementClass: String): String =
        s"The largest segment id $id specified for the annotation layer exceeds the range of its data type “$elementClass”."
      def invalidSegmentationElementClass(elementClass: String): String =
        s"The data type “$elementClass” is not a valid segmentation data type."
      def wrongMag(tracingId: String, mag: String): String =
        s"Annotation layer “$tracingId” does not have mag “$mag”."
      val fallbackDataSplitFailed: String =
        "Could not split flat fallback layer bucket data from data store into buckets."
      val fallbackDataLengthMismatch: String =
        "Length mismatch when unpacking bucket data from data store for fallback layer."
      val fallbackDataLoadingFailed: String =
        "Could not load data from fallback segmentation layer."
      val emptyBucketIndicesHeaderParsingFailed: String = "Could not parse empty bucket indices header."
      val failureBucketIndicesHeaderParsingFailed: String = "Could not parse failure bucket indices header."
      val mergedVolumeStatsNotFound: String =
        "Could not find merged volume stats from previous merge steps."
      val invalidLargestSegmentId: String =
        "Cannot create tasks with fallback segmentation layers that do not have a valid largest segment id."
      val magRestrictionsTooTight: String =
        "Mag restrictions are too tight, resulting annotation has no magnifications."
      val mergeLargestSegmentIdUnset: String =
        "Cannot merge volume annotation: largest segment id is not set."
      val magsDoNotMatch: String = "Cannot merge volume annotation: Mag sets of volume annotations do not match."
      val importVersionMismatch: String = "Cannot merge volume annotation: Version mismatch."
      val noEditableMapping: String =
        "This volume tracing does not have an editable mapping (is not a “proofreading” annotation layer)."
      object SegmentIndex {
        val updateFailed: String = "Could not update volume segment index."
        val updateAddBucketFailed: String = "Could not add bucket to volume segment index."
        val updateCollectSegmentIdsFailed: String =
          "Could not collect segment ids for volume segment index update."
        val updateGetPreviousBucketFailed: String =
          "Could not get previous bucket from volume segment index."
        val updateRemoveBucketFailed: String = "Could not remove bucket from volume segment index."
      }
    }
    object EditableMapping {
      def numEdgesExceedsLimit(numEdges: Long, limit: Int): String =
        s"Edge count $numEdges for editable mapping exceeds the limit of $limit."
      def edgeIsAdditionShapeMismatch(numEdges: Long, edgeIsAdditionShape: Seq[Long]): String =
        s"Shape of edgeIsAddition (${edgeIsAdditionShape.mkString(", ")}) does not match edge count $numEdges."
      val getAgglomerateGraphFailed: String =
        "Could not look up an agglomerate graph for requested agglomerate."
      val getAgglomerateIdsForSegmentsFailed: String =
        "Could not look up agglomerate ids for requested segments."
      val getAgglomerateTreeEmpty: String =
        "The requested agglomerate was empty. It was likely merged into another agglomerate already."
    }
    object PrivateLink {
      def notFound(id: ObjectId): String = s"Annotation private link “$id” could not be found or accessed."
      val createFailed: String = "Could not create annotation private link."
      val expired: String = "Annotation private link token is expired."
      val updateFailed: String = "Could not update annotation private link."
      val deleteFailed: String = "Could not delete annotation private link."
      val deleteSuccess: String = "Annotation private link was successfully deleted."
      val publicWritesFailed: String = "Could not convert annotation private link to json."
    }
  }
  object BoundingBox {
    val empty: String = "The bounding box is empty."
    def nonPositiveMag(mag: Vec3Int): String =
      s"Cannot convert the bounding box to mag “${mag.toMagLiteral(allowScalar = false)}”, all mag factors must be positive."
    val exceedsCoordinateRange: String = "The bounding box exceeds the supported coordinate range."
  }
  object Passkeys {
    val notEnabled: String = "Passkeys are not enabled for this WEBKNOSSOS instance."
    val requiresHttps: String = "Passkeys are only supported with HTTPS."
    val unauthorized: String = "Passkey authentication failed."
  }
  object Partner {
    val notFound: String = "Partner could not be found."
  }

  object Organization {
    def notFound(id: String): String = s"Organization “$id” could not be found or accessed."
    def notFoundWrongHost(orgaId: String, gotHost: String, thisHost: String): String =
      s"Organization “$orgaId” could not be found or accessed. Please check whether you are on the correct WEBKNOSSOS instance. The uploaded file indicates “$gotHost” while this instance is “$thisHost”."
    val pricingUpdatesOnlyAdmin: String =
      "You do not have permission to request any changes to your organization WEBKNOSSOS plan. Please contact an organization admin."
    val listCreditTransactionsOnlyAdmin: String = "Only organization admins can list credit transactions."
    val listPlanUpdatesOnlyAdmin: String = "Only organization admins can list plan updates."
    val creditOrdersOnlyOwner: String =
      "You do not have permission to order WEBKNOSSOS credits for your organization. Please contact the organization owner."
    val upgradeRequestEmpty: String = "The upgrade request does not contain any changes."
    val upgradeRequestInvalidAmount: String = "All requested amounts must be positive."
    val upgradeRequestInvalidPlan: String = "Only an upgrade to the Team or Power plan can be requested."
    val upgradeRequestAiAddonNotAvailable: String =
      "The AI Add-on is already active or requires at least the Team plan."
    def upgradeRequestNoteTooLong(maxLength: Int): String =
      s"The note of the upgrade request must not be longer than $maxLength characters."
    val alreadyJoined: String = "Your account is already associated with the selected organization."
    val ambiguous: String = "Registration without invite is not allowed for instances with multiple organizations."
    val organizationCreationNotEnabled: String = "Organization creation is not enabled for this WEBKNOSSOS instance."
    val folderCreateFailed: String = "Could not create organization root folder."
    val idTaken: String =
      "This id is already in use by a different organization and not available anymore. Please choose a different id."
    val idInvalid: String = "This organization id contains illegal characters. Please only use letters and numbers."
    val listFailed: String = "Could not retrieve list of organizations."
    val notFoundByInvite: String = "Organization specified in the invite could not be found."
    val storageExceeded: String = "The storage quota of the organization is exceeded."
    val usersUserLimitReached: String =
      "Cannot add new user to this organization because it would exceed the organization’s user limit. Please ask the organization owner to upgrade."
    val notEmpty: String =
      "There are already organizations present in the database. To reset initial data, please refresh the database schema and try again."
    object TermsOfService {
      def versionMismatch(requiredVersion: Int, version: Int): String =
        s"Terms of service version mismatch. Current version is $requiredVersion, received acceptance for $version."
      val notEnabled: String = "Cannot accept terms of service, as it is not configured for this WEBKNOSSOS instance."
      val onlyOrganizationOwner: String = "Only the organization owner can accept terms of service."
    }
    object Create {
      val forbidden: String = "You do not have permission to create a new organization."
      val directoryCreateFailed: String = "Could not create organization directory on disk on the data store server."
      val failed: String = "Could not create a new organization."
    }
  }
  object DataStore {
    val notFound: String = "Data store could not be found or accessed."
    val notFoundForDataset: String = "Data store for dataset could not be found or accessed."
    def nameTaken(name: String): String = s"A data store named “$name” already exists. Please choose a different name."
    val ambiguous: String = "Can only link layers of datasets from the same data store."
    val createFailed: String = "Could not create data store."
    val listFailed: String = "Could not retrieve list of data stores."
    val deleteFailed: String = "Could not delete data store."
    val uploadToPathsNotAllowed: String =
      "The data store that holds the layers requested to be linked does not support dataset upload to paths."
    val getBaseDirsToScanFailed = "Could not determine base directories to scan from config."
  }
  object TracingStore {
    val notFound: String = "Tracing store could not be found or accessed."
    val createFailed: String = "Could not create or update tracing store entry."
    val listFailed: String = "Could not retrieve list of tracing stores."
  }
  object ObjectId {
    def invalid(literal: String): String = s"The supplied resource id “$literal” is not a valid ObjectId."
  }
  object Oidc {
    val authenticationFailed: String = "Could not register or log in via single sign-on (SSO/OIDC)."
    val configurationInvalid: String = "SSO/OIDC configuration is invalid."
    val notEnabled: String = "SSO/OIDC is not enabled for this WEBKNOSSOS instance."
    val getTokenFailed: String = "Could not get token from SSO/OIDC provider."
  }
  object Folder {
    val notFound: String = "Could not find the requested folder."
    val createFailed: String = "Could not create folder."
    val deleteNotEmptyChildren: String = "Cannot delete folders that still contain other folders."
    val deleteNotEmptyDatasets: String = "Cannot delete folders that still contain datasets."
    val deleteRoot: String = "Cannot delete the organization’s root folder."
    val moveRoot: String = "Cannot move the organization’s root folder."
    val moveSelf: String = "Cannot move a folder into itself."
    val nameMustNotContainSlash: String = "Folder names cannot contain forward slashes."
    val noWriteAccess: String = "No write access in this folder."
    val pathMustStartWithSlash: String = "Folder path must start with a slash."
    val pathMustStartAtOrganizationRootFolder: String =
      "Folder path must start at the organization’s root folder."
    val updateNameFailed: String = "Could not update the folder name."
    val updateNotAllowed: String = "No write access on this folder."
    val updateTeamsFailed: String = "Could not update the folder’s allowed teams."
  }
  object Job {
    val alreadyRetried: String =
      "This job has already been retried once and failed again. This is likely a persistent failure. Please contact an administrator for help."
    val cleanupFailed: String = "Could not clean up failed job."
    val notEnabled: String = "Long-running jobs are not enabled for this WEBKNOSSOS instance."
    val notAvailableInPlan: String = "Long-running jobs are not available in the pricing plan of your organization."
    val edgeLengthExceeded: String = "An edge length of the selected bounding box is too large."
    val volumeExceeded: String = "The volume of the selected bounding box is too large."
    val invalidBoundingBoxOrMag: String =
      "Either the selected bounding box could not be parsed (must be x,y,z,width,height,depth) or the mag is wrong or does not exist."
    val invalidBoundingBox: String = "The selected bounding box could not be parsed, must be x,y,z,width,height,depth."
    val exportFileNotFound: String = "Exported file not found. The link may be expired."
    val noExportFileName: String = "Job does not have an export file name."
    val notFound: String = "Job could not be found or accessed."
    val notRun: String = "Job has not run yet."
    val noWorkerForDatastoreAndJob: String =
      "No worker supporting the requested job is available for the selected data store."
    val paidNoAdminOrManager: String =
      "Starting paid jobs is only allowed for Administrators, Dataset Managers or Team Managers."
    val updateStatusFailed: String = "Could not update job status."
    val workerNotFound: String = "Could not find this worker in the database."
    val submitFailed: String = "Could not submit job."
    val storageExceeded: String =
      "Cannot start this job because the storage quota of the organization is exceeded, so its results could not be stored. Please free up storage or upgrade your plan."
    object TrainModel {
      val wrongOrga: String = "Training AI models is only allowed for datasets of your own organization."
      val submitFailed: String = "Could not start the AI model training job."
    }
    object Inference {
      val wrongOrga: String = "Running AI models is only allowed for datasets of your own organization."
      val submitFailed: String = "Could not start the AI inference job."
    }
    object AlignSections {
      val wrongOrga: String = "Aligning sections is only allowed for datasets of your own organization."
      val submitFailed: String = "Could not start the section alignment job."
    }
    object MaterializeVolumeAnnotation {
      val wrongOrga: String =
        "Materializing volume annotations is only allowed for datasets of your own organization."
      val submitFailed: String = "Could not start the materialize volume annotation job."
    }
    object ComputeMeshFile {
      val wrongOrga: String = "Computing mesh files is only allowed for datasets of your own organization."
      val submitFailed: String = "Could not start mesh file computation job."
    }
    object ComputeSegmentIndex {
      val wrongOrga: String = "Computing segment index files is only allowed for datasets of your own organization."
      val submitFailed: String = "Could not start segment index file computation job."
    }
    object ExportTiff {
      val submitFailed: String = "Could not start data export job."
      val invalidFormat: String = "Invalid export format. Must be one of ome_tiff, tiff_stack, ozx."
    }
    object ConvertToWkw {
      val submitFailed: String = "Could not start image conversion/import job."
    }
    object RenderAnimation {
      val submitFailed: String = "Could not start render animation job."
      val mustIncludeWatermark: String = "Render animation jobs for free plans must include the WEBKNOSSOS watermark."
      val resolutionMustBeSD: String = "Render animation jobs for free plans must use SD resolution."
    }
    object FindLargestSegmentId {
      val submitFailed: String = "Could not start find largest segment id job."
      val wrongOrga: String = "Finding the largest segment id is only allowed for datasets of your own organization."
    }
    object Credits {
      val failed: String = "Could not perform credit transaction."
      val noAiPlan: String = "Only organizations with an AI plan can start this job."
      val refundFailed: String = "Could not perform credit transaction refund."
      val notEnoughCredits: String = "Your organization does not have enough WEBKNOSSOS credits to run this job."
    }
  }
  object Dataset {
    def notFound(name: String): String =
      s"Dataset with name “$name” could not be found or accessed."
    def notFound(id: ObjectId): String = s"Dataset “$id” could not be found or accessed."
    def notFoundForAnnotation(datasetId: ObjectId, annotationId: ObjectId): String =
      s"Dataset “$datasetId” for annotation “$annotationId” does not exist or could not be accessed."
    def notFoundConsiderLogin(id: ObjectId): String =
      s"Dataset “$id” could not be found or accessed. You may need to log in to see it."
    def notFoundConsiderLogin(name: String): String =
      s"Dataset with name “$name” could not be found or accessed. You may need to log in to see it."
    def notFoundWrongHost(datasetId: ObjectId, gotHost: String, thisHost: String): String =
      s"Dataset “$datasetId” could not be found or accessed. Please check whether you are on the correct WEBKNOSSOS instance. The uploaded file indicates “$gotHost” while this instance is “$thisHost”."
    def notUsable(id: ObjectId): String = s"Dataset “$id” is not imported or incomplete."
    def invalidSortBy(value: String): String = s"Invalid sortBy value: “$value”."
    def publicWritesFailed(id: ObjectId): String = s"Could not write json for dataset “$id”."
    val bucketCountMismatch: String =
      "Bucket count mismatch while loading multiple data buckets for dataset."
    val loadingDataFailed: String = "Could not load data for the requested dataset."
    val noLayers: String = "Dataset has no data layers."
    val noMags: String = "Data layer does not contain any mags."
    val noLayersRenderableAtZoom: String = "No data layer has mags coarse enough to render a thumbnail at this zoom."
    val allowedTeamsNotFound: String = "Could not find allowed teams for dataset."
    val voxelSizeFailedToFetch: String = "Could not fetch voxel size for annotation."
    val additionalCoordinatesDiffer: String = "Additional coordinates differ in merged units."
    val findByImportURLFailed = "Could not look up whether a dataset with the import url already exists."
    object Compose {
      val failed: String = "Could not compose dataset."
      val addAttachmentFailed: String = "Could not add attachment to composed dataset."
      val addLayerFailed: String = "Could not add layer to composed dataset."
      val addMagFailed: String = "Could not add mag to composed dataset."
      val inPlaceMustBeVirtual: String =
        "This feature is not available for disk-based (\"non-virtual\") datasets. If you have access on disk, edit it directly."
      val differingDataStores: String =
        "Cannot compose dataset from layers on different data stores."
      val duplicateMag: String = "Cannot compose dataset: duplicate mag in resulting layer."
    }
    object DataSource {
      val notFound: String = "Data source not found on data store server. It may still be initializing."
      val usableButNoVoxelSize: String =
        "Dataset is marked as usable but has no voxel size."
      val noBoundingBox: String =
        "Dataset has no bounding box. Please make sure this dataset is imported correctly."
      val updateFileFailed: String = "Could not update datasource-properties.json file."
      val addPathsNotAllowed: String =
        "Cannot directly add a data source with local paths that leave the dataset, or with paths that match the WEBKNOSSOS reserved paths."
    }
    object Delete {
      val notEnabled: String = "Dataset deletion is not enabled for this WEBKNOSSOS instance."
      val failed: String = "Could not delete the dataset on disk."
      val webknossosFailed: String = "Could not delete dataset from WEBKNOSSOS database."
    }
    object Explore {
      val failed: String = "Could not explore remote dataset."
      val autoAddFailed: String = "Could not automatically import the explored dataset."
      val autoAddGetFolderFailed: String = "Could not get or create folder during dataset exploration."
      val zeroLayers: String = "Explored dataset has no layers."
      val dataStoreMustBeEqualForAll: String = "All layers must be on the same data store for exploration."
    }
    object InitialTeams {
      val invalidTeams: String = "Can only assign teams the requesting user is in."
      val teamsNotEmpty: String = "Dataset already has allowed teams."
      val forbidden: String = "No access to update dataset teams."
    }
    object Layer {
      def notFound(layerName: String): String = s"Could not find layer “$layerName” in dataset."
      def magNotFound(layer: String, mag: String): String = s"Data layer “$layer” does not have mag “$mag”."
      def zeroMags(layer: String) = s"Data layer “$layer” has zero mags."
      def attachmentNotFound(layer: String, attachment: String): String =
        s"Data layer “$layer” does not have attachment “$attachment”."
      val attachmentSingletonAlreadyFilled: String =
        "There is already an attachment of this type in this layer. Only one attachment of this type can be registered per layer."
      val attachmentNameTaken: String =
        "An attachment with this name already exists in this layer. Please choose a different name."
      val duplicateNames: String = "Dataset layers must have unique names."
      val mustBeSegmentation: String = "Data layer must be a segmentation layer."
      val nameInvalidCharacters: String = "Layer name contains invalid characters."
      val nameInvalidStartsWithDot: String = "Layer name must not start with a dot."
    }
    object LayerToLink {
      val failed: String = "Could not resolve layers to link."
      val layerNotFound: String = "Could not find layer to link."
    }
    object Mag {
      def invalid(literal: String): String = s"Invalid mag “$literal”. Please use “x-y-z”."
      def pathNotAbsolute: String = "The mag path is ambiguous, must be absolute."
    }
    object List {
      val failed: String = "Could not retrieve list of datasets."
      val dataStoreWritesFailed: String = "Could not write data store json for dataset list."
      val fetchAllowedTeamsFailed: String = "Could not fetch allowed teams for dataset list."
      val fetchDataSourceFailed: String = "Could not fetch data source for dataset."
      val fetchFailed: String = "Could not retrieve dataset list."
      val fetchLastUsedTimeFailed: String = "Could not fetch last used time for dataset."
      val fetchLogoUrlFailed: String = "Could not fetch logo URL for dataset."
      val groupingFailed: String = "Could not group retrieved datasets."
      val isEditableCheckFailed: String = "Could not check if dataset is editable."
      val teamWritesFailed: String = "Could not write team information for dataset list."
    }
    object Metadata {
      val duplicateKeys: String = "Metadata keys must be unique."
    }
    object Histogram {
      def failed(layerName: String): String =
        s"Could not generate histogram data for layer “$layerName”."
      def layerMissing(layerName: String): String =
        s"Could not generate histogram data: missing layer “$layerName”."
    }
    object Name {
      def taken(name: String): String = s"Dataset name “$name” is already taken."
      val invalidCharacters: String =
        "Dataset name is invalid. Please use only letters, digits, dots, underscores, hyphens."
      val invalidLessThanThreeCharacters: String =
        "Dataset name is invalid. Please use at least three characters."
      val invalidStartsWithDot: String =
        "Dataset name is invalid. Please use a name that does not start with a dot."
    }
    object Upload {
      def finishFailed(datasetId: ObjectId, domain: String): String =
        s"Could not finalize upload for $domain “$datasetId”."
      def noSuchUpload(uploadId: String, domain: String): String =
        s"Could not find running $domain upload with upload id “$uploadId”."
      val allChunksUploadedCheckFailed: String =
        "Could not verify that all chunks have been uploaded."
      val couldNotLoadUnfinishedUploads: String = "Could not load unfinished uploads of user."
      val createFailed: String = "Could not create dataset."
      val datasetRootDetectionFailed: String =
        "Could not determine the dataset root directory in the uploaded files. Please check the folder structure of your upload and try again."
      val datastoreRestricted: String =
        "Your organization does not have permission to upload datasets to this data store. Please choose another data store."
      val disallowedPaths: String =
        "Cannot upload a data source with local paths that leave the dataset, or with paths that match the WEBKNOSSOS reserved paths."
      val fileSizeCheckFailed: String = "File size check failed during dataset upload."
      val invalidLinkedLayers: String = "Could not link all requested layers."
      val linkRestricted: String =
        "Can only link layers of datasets that are either public or allowed to be administrated by your account."
      val measureTotalSizeFailed: String = "Could not measure total size of uploaded dataset."
      val moveToTargetFailed: String = "Could not move uploaded dataset to target directory."
      val moveUnpackedToTargetFailed: String = "Could not move unpacked dataset to target directory."
      val needsConversionMissingVoxelSize: String = "Dataset needs conversion but no voxel size was supplied."
      val noFiles: String =
        "Tried to finish upload with no files. Note that files starting with dot are not read. This may be a retry of a failed finish request, see previous errors."
      val noLayers: String = "Cannot reserve upload for dataset with no layers."
      val reportUploadFailed: String = "Could not report upload completion from the data store to WEBKNOSSOS."
      val storageExceeded: String = "Cannot upload dataset because the storage quota of the organization is exceeded."
      val uploaderNotEmpty: String = "Dataset already has non-empty uploader."
      val setUploaderForbidden: String = "No permission to set uploader for this dataset."
      val validationFailed: String = "Could not validate dataset information for upload."
      val magUploadOnlyVirtual: String = "Adding mags to existing datasets is only allowed for virtual datasets."
      val magNotPending: String = "This mag is not marked as pending."
      val attachmentNotPending: String = "This attachment is not marked as pending."
      val magPathNotSet: String = "Mag path is required in upload."
      val reserveAttachmentUploadNotVirtual: String =
        "Attachment upload to existing dataset is only supported for virtual datasets."
      val reserveMagUploadNotVirtual: String =
        "Mag upload to existing dataset is only supported for virtual datasets."
      object ToPaths {
        val noMatchingPrefix = "Could not determine a configured path prefix that matches the request."
        val magAlreadyPending: String = "Conflict with existing pending mag. Pass overwritePending to overwrite."
        val magNotPending: String = "This mag is not marked as pending upload to path."
        val attachmentNotPending: String = "This attachment is not marked as pending (upload to path)."
      }
    }
    object Chunk {
      val decompressFailed: String = "Could not decompress data chunk."
      val createFromFillValueFailed: String = "Could not create chunk from fill value."
      val shortcutCreateFromFillValueFailed: String =
        "Could not create chunk from fill value (shortcut path)."
      val shortcutWrapAndTypeFailed: String = "Could not wrap and type chunk data (shortcut path)."
      val wrapAndTypeFailed: String = "Could not wrap and type chunk data."
    }
    object Mirror {
      val writeFailed: String = "Could not write on-disk dataset mirror."
      val onlyForUsable: String = "Can only write on-disk dataset mirrors for usable datasets."
      val onlyForVirtual: String = "Can only write on-disk dataset mirrors for virtual (db-based) datasets."
      val deleteStaleTempMirrorFailed: String = "Could not delete stale temporary on-disk dataset mirror."
      val deleteExistingMirrorFailed: String = "Could not clean up existing on-disk dataset mirror."
      val createTempMirrorDirFailed: String = "Could not create temporary directory for on-disk dataset mirror."
      val createLayerDirFailed: String = "Could not create layer directory for on-disk dataset mirror."
      val writeMagsFailed: String = "Could not write mags."
      val writeAttachmentsFailed: String = "Could not write attachments."
      val writeMirrorLayersFailed: String = "Could not write layer structure in on-disk dataset mirror."
      val writeMirrorPropertiesFailed: String =
        "Could not write datasource-properties.json file for on-disk dataset mirror."
      val writeReadmeFailed: String =
        "Could not write readme.txt file for on-disk dataset mirror."
      val moveTempMirrorFailed: String = "Could not finalize temporary on-disk dataset mirror."
      val createParentDirFailed: String = "Could not create dataset mirror directory."
      val parentNotWritable: String = "Dataset mirror directory is not writable."
    }
  }
  object Task {
    val notFound: String = "Task could not be found or accessed."
    def notFound(id: ObjectId): String = s"Task “$id” could not be found or accessed."
    val findAnnotationsFailed: String = "Could not retrieve annotations for this task."
    val unavailable: String = "There is currently no task available."
    val tooManyOpenOnes: String = "You already have too many open tasks."
    val cancelSuccess: String = "Task annotation was successfully cancelled."
    val deleteSuccess: String = "Task was successfully deleted."
    val deleteFailed: String = "Could not delete task."
    val editSuccess: String = "Task was successfully updated."
    val noAnnotations: String = "Could not find finished annotations for this task."
    val assigned: String = "You have been assigned a new task."
    val finished: String = "Task is finished."
    object Create {
      val multipartPayloadInvalid: String = "Could not parse task creation multipart request."
      val formJsonMissing: String = "Could not parse task creation multipart request: no form data."
      def batchLimitExceeded(limit: Int): String =
        s"Cannot create more than $limit tasks in one request."
      val needsEitherSkeletonOrVolume: String = "Each task needs to either be skeleton or volume."
      val failed: String = "Could not create task."
      val noTasks: String = "Zero tasks were requested."
      val notOnSameDataset: String = "Cannot create tasks on multiple datasets in one go."
      val notOnSameTaskType: String = "Cannot create tasks with differing task types in one go."
      val datasetOfOtherOrga: String = "Cannot create tasks for datasets of other organizations."
      val saveSkeletonFailed: String = "Could not save skeleton tracing for new task."
      val saveVolumeFailed: String = "Could not save volume tracing for new task."
      val notOneAnnotation: String = "The specified base task does not have exactly one (finished) instance."
    }
  }
  object Project {
    def notFound(id: ObjectId): String = s"Project “$id” could not be found or accessed."
    def notFound(name: String): String = s"Project with name “$name” could not be found or accessed."
    val deleteSuccess: String = "Project was successfully deleted."
    def nameTaken(name: String): String =
      s"A project named “$name” already exists. Please choose a different name."
    def nameTooShort: String = "Project name must be at least three characters long."
    def nameInvalidChars(name: String): String =
      s"Project name “$name” contains invalid characters. Please use only letters and numbers."
    val createFailed: String = "Could not create project."
    val increaseTaskInstancesNegative: String = "Cannot increment task counts by a negative number."
    val listFailed: String = "Could not retrieve list of projects."
    val noAnnotations: String = "Could not find annotations for this project."
    val deleteNotAllowed: String = "You do not have permission to delete this project. Please ask the project owner."
    val deleteFailed: String = "Could not delete project."
    val updateFailed: String = "Could not update project."
  }
  object Script {
    def notFound(id: ObjectId): String = s"Script “$id” could not be found or accessed."
    def nameInvalidChars(name: String): String =
      s"Script name “$name” is invalid. Please use only letters, digits, dots, space, underscores, hyphens."
    def nameTooShort: String = "Script name must be at least two characters long."
    def nameTooLong: String = "Script name must be at most 50 characters long."
    val updateOnlyOwner: String = "You do not have permission to update this script. Please ask the script owner."
    val deleteOnlyOwner: String = "You do not have permission to delete this script. Please ask the script owner."
    val deleteFailed: String = "Could not delete script."
    val publicWritesFailed: String = "Could not write script json."
  }
  object Nml {
    val uploadSuccess: String = "Successfully uploaded annotation file."
    def volumeDataZipMissing(fileName: String, layerName: Option[String], dataZipLocation: String): String =
      s"The volume layer${layerName.map(n => s" “$n”").getOrElse("")} in “$fileName” references the volume data “$dataZipLocation”, " +
        "which was not part of the upload. The layer was created without that volume data. " +
        "To include it, upload the ZIP file that was downloaded together with the NML."
    val zipFileNotFound: String = "Could not extract zipped data from upload request."
    val differentDatasets: String =
      "Cannot upload annotations that belong to different datasets at once."
    val fileNotFound: String = "Could not extract NML file."
    def parseFailed(fileName: String, error: String): String =
      s"Could not parse file “$fileName”: $error"
    val parametersNotFound: String = "No parameters section found."
    val duplicateVolumeLayerNames: String =
      "Annotations with multiple volume layers must have a unique name for each layer."
    def invalidElements(name: String): String = s"Invalid $name elements."
    def invalidTreeElements(name: String, treeId: Int): String = s"Invalid $name in tree $treeId."
    def invalidTreeGroupId(id: String): String = s"Invalid tree group id “$id”."
    def invalidSegmentGroupId(id: String): String = s"Invalid segment group id “$id”."
    def invalidUserBboxId(id: String): String = s"Invalid user bounding box id “$id”."
    def invalidTreeId(id: String): String = s"Invalid tree id “$id”."
    val additionalCoordinatesNotUnique: String =
      "Additional coordinates do not have unique names."
    def invalidNodeId(labelWithLeadingSpace: String, id: String): String =
      s"Invalid$labelWithLeadingSpace node id “$id”."
    def invalidNodeIdInComment(nodeId: String): String =
      s"Invalid node id “$nodeId” in comment."
    def invalidEdge(src: String, dst: String): String = s"Invalid edge “$src-$dst”."
    def invalidNodeAttribute(name: String, id: Int): String =
      s"Invalid node $name for node id $id."
    def invalidBookmarkId(id: String): String = s"Invalid bookmark id “$id”."
    def invalidBookmarkField(name: String, id: Int): String = s"Invalid $name of bookmark $id."
    val duplicateBookmarkIds: String = "Bookmark ids must be unique."
    def missingOrInvalid(name: String): String = s"Missing or invalid $name."
  }
  object TaskType {
    def notFound(id: ObjectId): String = s"Task type “$id” could not be found or accessed."
    def summaryTaken(summary: String): String =
      s"A task type with summary “$summary” already exists. Please choose a different name."
    val summaryTooShort: String = "Task type summary must be at least two characters long."
    val summaryTooLong: String = "Task type summary must be at most 50 characters long."
    val editSuccess: String = "Task type was successfully updated."
    def deleteSuccess(summary: String): String = s"Task type “$summary” was successfully deleted."
    def deleteFailed(summary: String): String = s"Could not delete task type “$summary”."
    val magRestrictionsImmutable: String =
      "Mag restrictions of existing task types cannot be changed. Consider creating a new task type."
    val tracingTypeImmutable: String =
      "Annotation types of existing task types cannot be changed. Consider creating a new task type."
    val noFinishedAnnotations: String = "Could not find any finished annotations for this task type."
  }
  object User {
    def notFound: String = "User could not be found or accessed."
    def notFound(id: ObjectId): String = s"User “$id” could not be found or accessed."
    val noSelfDeactivate: String =
      "You cannot deactivate yourself. Please contact an admin to do it for you."
    val notAuthenticated: String =
      "You are not authorized to view this resource. Please log in."
    val passwordsDontMatch: String = "The two passwords do not match."
    val passwordTooTrivial: String =
      "This password is too easy to guess. Avoid repeated characters, sequences and common words."
    def passwordNotAcceptable(minLength: Int, maxLength: Int): String =
      s"The password needs $minLength to $maxLength characters and must not be too easy to guess."
    val isDeactivated: String =
      "Your account has not been activated by an admin yet. Please contact your organization’s admin for help."
    val noUserWithThisEmail: String = "There is no user registered with this email."
    val invalidCredentials: String = "Incorrect email or password. Please try again."
    val createFailed: String = "Could not create user."
    val lastAdmin: String =
      "This user is the last remaining admin in your organization. Cannot remove admin privileges from this account."
    val lastOwner: String =
      "Cannot deactivate the organization owner. Please talk to the WEBKNOSSOS team to transfer organization ownership."
    val superUserOnly: String =
      "This feature is currently only available for superusers."
    val teamMembershipsFailed: String = "Could not retrieve team memberships for user."
    val needsInvite: String =
      "Registration without invite is not enabled for this WEBKNOSSOS instance."
    val invalidInviteToken: String = "This invite token is invalid."
    val inviteTeamMembershipsFailed: String = "Could not retrieve team memberships for invite."
    val invalidFirstName: String = "Please check your first name for any special characters."
    val invalidLastName: String = "Please check your last name for any special characters."
    object Token {
      val deleted: String = "Token was deleted."
      val invalid: String = "The supplied token is invalid or expired."
    }
    object Configuration {
      val updateSuccess: String = "Your configuration was successfully updated."
      val updateSuccessForDataset: String = "Dataset configuration was successfully updated."
      val updatedKeyboardShortcutsConfig = "Keyboard shortcuts configuration was successfully updated."
    }
    object Email {
      val taken: String =
        "An account with this email address already exists. Please log in instead or use a different email."
      object Verification {
        val notVerified: String = "Your email address is not verified yet. A new verification email has been sent."
        val emailDoesNotMatch: String = "This verification key is associated with a different email address."
        val keyInvalid: String = "Verification key is invalid."
        val keyUsed: String = "Verification key has already been used."
        val linkExpired: String = "The email verification link is expired."
      }
    }
  }
  object Team {
    def notFound(id: ObjectId): String = s"Team “$id” could not be found or accessed."
    def inUseByProjects(count: Int): String = s"Team is referenced by $count projects."
    def inUseByTaskTypes(count: Int): String = s"Team is referenced by $count task types."
    def adminNotPossibleBy(teamName: String, userName: String): String =
      s"User “$userName” cannot be assigned administrative rights in team “$teamName” because they are not in the same organization."
    val deleteSuccess: String = "Team was successfully deleted."
    val createSuccess: String = "Team was successfully created."
    val adminNotAllowed: String = "You do not have permission to administrate this team."
    val createOnlyAdmin: String = "You do not have permission to create teams. Please ask an organization admin."
    val deleteOnlyAdmin: String = "You do not have permission to delete teams. Please ask an organization admin."
    val deleteInUse: String =
      "Team cannot be deleted as it is referenced by at least one annotation, project or task type."
    val deleteOrganizationTeam: String =
      "This team cannot be deleted. Each organization requires at least one base team."
    def nameTaken(name: String): String =
      s"A team named “$name” already exists. Please choose a different name."
  }
  object Mesh {
    val loadFullFailed: String = "Could not load full segment mesh."
    val magNeededForAdHoc: String = "A mag needs to be provided for ad-hoc mesh computation."
    val seedPosNeededForAdHoc: String = "A seed position needs to be provided for ad-hoc mesh computation."
    val segmentIdZeroForAdHoc: String = "Cannot compute an ad-hoc mesh for segment id 0."
    def elementClassUnsupportedForAdHoc(elementClass: String): String =
      s"Ad-hoc meshing is not supported for element class $elementClass."
    val mappingNotAllowedForAdHocSplit: String = "An ad-hoc mesh split by unmapped segment can't apply a mapping."
    def tooManyAdHocMeshRequests(max: Int): String =
      s"Segment is too large for ad-hoc full mesh computation (more than $max meshing requests). Consider computing a mesh file."
    val segmentIndexNeededForSurface: String =
      "Measuring the surface of a segment requires a segment index."
    val measureSurfaceFailed: String = "Could not measure the surface of the segment."
    def surfaceNeedsAgglomerateMapping(mappingName: String): String =
      s"Measuring the surface of a segment supports only agglomerate mappings, but “$mappingName” is not an agglomerate file of the layer."
    object File {
      val meshFileNameRequired: String =
        "Trying to load mesh from mesh file, but no mesh file name was supplied."
      val openFailed: String = "Could not open mesh file for reading."
      def lookUpFailed(name: String): String = s"Could not look up mesh file “$name”."
      def readVersionFailed(name: String): String =
        s"Could not read format version from mesh file “$name”."
      def readMappingNameFailed(name: String): String =
        s"Could not read mapping name from mesh file “$name”."
      def listChunksFailed(segmentIds: String, name: String): String =
        s"Could not load chunk list for segment $segmentIds from mesh file “$name”."
      def zeroChunks(segmentIds: String, name: String): String =
        s"Zero mesh chunks for segment $segmentIds in mesh file “$name”."
      val loadChunkFailed: String = "Could not load mesh chunk for segment."
      val pathNotAbsolute = "Path of mesh file is ambiguous, must be absolute."
      object Pcg {
        def invalidFragment(fragment: String): String =
          s"The CAVE meshing service listed the mesh fragment “$fragment” in an unknown format."
        val oneAgglomeratePerChunkRequest: String =
          "Mesh chunks of a CAVE graph can only be requested for one agglomerate at a time."
        def unknownChunk(id: Long): String =
          s"Mesh chunk $id is not part of the agglomerate's mesh. Its mesh may have changed, please reload it."
      }
    }
  }
  object ConnectomeFile {
    def lookUpFailed(name: String): String = s"Could not look up connectome file “$name”."
    def readMappingNameFailed(name: String): String =
      s"Could not read mapping name from connectome file “$name”."
    def readEncodingFailed(name: String): String =
      s"Could not read encoding from connectome file “$name”."
    val openFailed: String = "Could not open connectome file for reading."
    val pathNotAbsolute = "Path of connectome file is ambiguous, must be absolute."
  }
  object AgglomerateFile {
    def getSegmentPositionFailed(fileName: String): String =
      s"Could not read segment position from agglomerate file “$fileName”."
    val pathNotAbsolute = "Path of agglomerate file is ambiguous, must be absolute."
    object Pcg {
      def rootCountMismatch(returned: Int, requested: Int): String =
        s"PCG returned $returned roots for $requested supervoxels"
      val credentialNotAToken =
        "The credential of a PCG attachment must be a token (a CAVE token), not a username/password or cloud key"
      def editFailed(operation: String): String = s"CAVE refused or failed the $operation"
      def noEditSupervoxels(operationId: Long): String =
        s"CAVE's change log names no supervoxels for operation $operationId"
      val editOnlyOnPcg: String = "Only a mapping served by a CAVE graph can be edited this way."
      // WEBKNOSSOS's reason follows in the error chain: editing is switched off for the dataset, or no token is stored
      // (PUT /api/user/caveToken).
      val caveTokenUnavailable: String = "WEBKNOSSOS did not provide your CAVE token for this edit."
      val mergeNeedsTwoPoints: String = "A merge in a CAVE graph joins exactly two supervoxels."
      def singleLevel2Node(agglomerateId: Long): String =
        s"Agglomerate $agglomerateId lies within one chunk of the CAVE graph, so it has no level-2 graph to show as a tree."
      val noLevel2Positions: String =
        "This CAVE deployment has no L2 cache, which provides the node positions of agglomerate skeletons."
      val splitNeedsBothSides: String = "A split in a CAVE graph needs at least one supervoxel on each side."
      def chunkMappingNotPaired(valueCount: Int, chunk: String): String =
        s"PCG returned $valueCount values for chunk $chunk, which is not a list of pairs"
      def subgraphAffinityCountMismatch(edgeCount: Int, affinityCount: Int): String =
        s"PCG returned $affinityCount affinities for $edgeCount subgraph edges"
      def noChunkBitWidth(layer: Long, id: Long): String =
        s"PCG reports no chunk bit width for layer $layer (id $id)"
      def chunkTooLargeToScan(segmentId: Long, bucketCount: Int, limit: Int): String =
        s"Supervoxel $segmentId sits in a PCG chunk of $bucketCount buckets, more than the $limit this lookup will read"
      def segmentNotFoundInChunk(segmentId: Long, chunkBox: String): String =
        s"Supervoxel $segmentId was not found in its own PCG chunk $chunkBox"
      def chunkOutsideLayerBoundingBox(segmentId: Long, chunkBox: String, layerBox: String): String =
        s"The PCG chunk $chunkBox of supervoxel $segmentId lies outside the bounding box $layerBox of this layer"
      val positionsNotStored: String =
        "This PyChunkedGraph graph has no stored node positions, so the nodes of an agglomerate cannot be placed. Positions are only available for graphs ingested with store_positions."
      def largestIdUnavailable(attachmentName: String): String =
        s"largestAgglomerateId is not available for PCG-backed mapping $attachmentName: " +
          "PyChunkedGraph agglomerate ids are chunk-encoded and sparse, so there is no largest id to allocate from."
    }
  }
  object SegmentIndexFile {
    val pathNotAbsolute = "Path of segment index file is ambiguous, must be absolute."
  }
  object SegmentStatisticsFile {
    val notFound = "Could not find a registered segment statistics file for this layer."
    val pathNotAbsolute = "Path of segment statistics file is ambiguous, must be absolute."
    val readGroupHeaderFailed = "Could not read segment statistics file zarr group file."
    val parseAttributesFailed = "Could not parse segment statistics file attributes from zarr group file."
    val combinedCenterOfMassZeroVolume =
      "Cannot compute combined center of mass, total volume of segments is zero."
    val combinedCovarianceMatrixZeroVolume =
      "Cannot compute combined covariance matrix, total volume of segments is zero."
    def magTooFine(requestedMag: String, fileMag: String): String =
      s"Requested mag $requestedMag is finer than mag $fileMag of segment statistics file. Only the same mag or coarser mags are supported."
    def mappingNameMismatch(requestedMappingName: String, fileMappingName: String): String =
      s"Requested mapping name “$requestedMappingName” does not match mapping name “$fileMappingName” of segment statistics file."
    def remappingRequiresUnmappedFile(fileMappingName: String): String =
      s"Requesting a different mapping is only supported for segment statistics files calculated on unmapped data, but this file was computed for mapping “$fileMappingName”."
    def formatVersionTooOld(formatVersion: Long, minimumSupportedVersion: Long): String =
      s"Segment statistics file has format version $formatVersion, but at least $minimumSupportedVersion is required."
    val idsNotDense: String =
      "Segment statistics file does not have dense ids. Only files with dense ids are supported."
    val idsLengthUnavailable: String = "Could not determine length of ids array in segment statistics file"
    def metricNotAvailable(metric: String): String =
      s"Segment statistics file does not contain the metric “$metric”."
    val cannotDetermineMag: String = "Could not determine mag for segment statistics file, layer has no mags."
  }
  object Zarr {
    def invalidChunkCoordinates(coordinates: String): String =
      s"Invalid chunk coordinates $coordinates. Expected dot-separated coordinates like “c.<additional_axes.>x.y.z”."
    val invalidAdditionalCoordinates: String =
      "Invalid additional coordinates for this data layer."
    val invalidFirstChunkCoord: String = "First channel must be 0."
    val notEnoughCoordinates: String =
      "Invalid number of chunk coordinates. Expected to get at least 3 dimensions and channel 0."
    val chunkLoadingError: String =
      "Failed to load zarr chunk for streaming."
    val readShardIndexFailed: String = "Failed to read shard information for zarr data. This may indicate missing data."
  }
  object SegmentAnything {
    val notEnabled: String = "AI-based quick select is not enabled for this WEBKNOSSOS instance."
    val notAvailableInPlan: String = "AI-based quick select is not available in the pricing plan of your organization."
    val noUri: String = "No URI for SAM server configured."
    val getDataFailed: String = "Could not get image data to send to SAM server."
    val getMaskFailed: String = "Could not get image mask from SAM server."
  }
  object DataVault {
    val setupFailed: String = "Could not set up remote file system access."
    val credentialInsertFailed: String = "Could not store credential for remote file system access."
  }
  object Voxelytics {
    val notEnabled: String =
      "Voxelytics workflow reporting and logging are not enabled for this WEBKNOSSOS instance."
    val logQueryTimedOut: String = "Fetching the voxelytics logs took too long and was canceled."
    val invalidLogTimeRange: String = "Invalid time range for voxelytics logs."
    val noTaskFound: String = "No voxelytics tasks found."
    val noWorkflowFound: String = "No voxelytics workflows found."
    val runNotFound: String = "Voxelytics workflow runs not found."
    val workflowNotFound: String = "Voxelytics workflow not found."
    val workflowUserMismatch: String = "Voxelytics workflow run already exists by another user."
    val zeroRunWorkflow: String = "No runs for this voxelytics workflow found."
  }
  object Image {
    val createFailed: String = "Could not create 2d image from underlying image data."
  }
  object TimeTracking {
    val invalidTeamIds: String = "Invalid team ids."
    val invalidAnnotationState: String = "Invalid annotation state."
    val invalidAnnotationType: String = "Invalid annotation type."
    val unsupportedAnnotationType: String = "One of the selected annotation types is not supported for time tracking."
  }
  object UPath {
    def schemaMismatch(seen: String, expected: String): String =
      s"Remote path has wrong schema for this feature. Expected $expected, got $seen."
  }
}
