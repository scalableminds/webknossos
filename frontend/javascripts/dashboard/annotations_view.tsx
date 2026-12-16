import {
  DownloadOutlined,
  FolderOpenOutlined,
  PlayCircleOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import { PropTypes } from "@scalableminds/prop-types";
import { unwrapOrThrow } from "admin/api/api_result";
import {
  downloadAnnotation,
  editAnnotation,
  editLockedState,
  finishAllAnnotations,
  finishAnnotation,
  reOpenAnnotation,
} from "admin/rest_api";
import { App, Space, Typography } from "antd";
import type { SearchProps } from "antd/es/input";
import { AsyncLink } from "components/async_clickables";
import { handleGenericError } from "libs/error_handling";
import Persistence from "libs/persistence";
import Toast from "libs/toast";
import UserLocalStorage from "libs/user_local_storage";
import messages from "messages";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { type APIAnnotationInfo, type APIUser, annotationToCompact } from "types/api_types";
import { getVolumeDescriptors } from "viewer/model/accessors/annotation_accessor";
import { CategorizationSearch } from "viewer/view/components/categorization_label";
import { AnnotationDetailsSidebar } from "./annotation_details_sidebar";
import {
  AnnotationList,
  isAnnotationEditable,
  mayArchiveAnnotation,
  mayLockAnnotation,
} from "./annotation_list";
import { AnnotationTags } from "./annotation_tags";
import { DashboardEmptyAnnotationsPlaceholder } from "./dashboard_empty_annotations_placeholder";
import { DashboardTopBar } from "./dashboard_top_bar";
import { ResponsiveSidebar, useIsCompactDashboard } from "./responsive_sidebar";
import { usePaginatedAnnotations } from "./use_paginated_annotations";

type Props = {
  userId: string | null | undefined;
  isAdminView: boolean;
  activeUser: APIUser;
  datasetNameFilter?: string | null;
  // Called when the user removes the datasetNameFilter tag, so the caller can clear it from the URL.
  onDatasetNameFilterCleared?: () => void;
};

type PersistedState = {
  searchQuery: string;
  shouldShowArchivedAnnotations: boolean;
};
const persistence = new Persistence<PersistedState>(
  {
    searchQuery: PropTypes.string,
    shouldShowArchivedAnnotations: PropTypes.bool,
  },
  "annotationList",
);

const SEARCH_TAGS_STORAGE_KEY = "lastDashboardSearchTags";

function loadLastSearchTags(): Array<string> {
  try {
    return JSON.parse(UserLocalStorage.getItem(SEARCH_TAGS_STORAGE_KEY) ?? "[]");
  } catch (_error) {
    return [];
  }
}

function AnnotationRowActions({
  annotation,
  onReopen,
}: {
  annotation: APIAnnotationInfo;
  onReopen: () => Promise<void>;
}) {
  if (annotation.typ !== "Explorational") {
    return null;
  }
  const { typ, id, state } = annotation;

  if (state !== "Active") {
    return (
      <div className="annotation-row-actions">
        <AsyncLink
          onClick={onReopen}
          icon={<FolderOpenOutlined key="folder" className="icon-margin-right" />}
        >
          Reopen
        </AsyncLink>
      </div>
    );
  }

  return (
    <div className="annotation-row-actions">
      <Link to={`/annotations/${id}`}>
        <PlayCircleOutlined className="icon-margin-right" />
        Open
      </Link>
      <AsyncLink
        onClick={() => {
          const hasVolumeAnnotation = getVolumeDescriptors(annotation).length > 0;
          return downloadAnnotation(id, typ, hasVolumeAnnotation);
        }}
        icon={<DownloadOutlined key="download" className="icon-margin-right" />}
      >
        Download
      </AsyncLink>
    </div>
  );
}

// Keeps the search tags in sync with the dataset filter from the URL: a new filter replaces the
// tags, and removing the filter tag asks the caller to clear the filter from the URL.
function useTagsWithDatasetNameFilter(
  datasetNameFilter: string | null | undefined,
  onDatasetNameFilterCleared: (() => void) | undefined,
) {
  // Restore the tags of the last session before the first render. Otherwise, a cached list would be
  // shown unfiltered first and the default selection would pick an annotation that is filtered out.
  const [tags, setTagsState] = useState<Array<string>>(() => {
    if (datasetNameFilter == null) return loadLastSearchTags();
    return datasetNameFilter ? [datasetNameFilter] : [];
  });
  const previousDatasetNameFilterRef = useRef(datasetNameFilter);

  useEffect(() => {
    const previousDatasetNameFilter = previousDatasetNameFilterRef.current;
    if (datasetNameFilter === previousDatasetNameFilter) return;
    previousDatasetNameFilterRef.current = datasetNameFilter;
    setTagsState((currentTags) =>
      datasetNameFilter
        ? [datasetNameFilter]
        : currentTags.filter((tag) => tag !== previousDatasetNameFilter),
    );
  }, [datasetNameFilter]);

  const setTags = (newTags: Array<string>) => {
    if (
      datasetNameFilter != null &&
      tags.includes(datasetNameFilter) &&
      !newTags.includes(datasetNameFilter)
    ) {
      onDatasetNameFilterCleared?.();
    }
    setTagsState(newTags);
  };

  const addTag = (tag: string) => {
    setTagsState((currentTags) =>
      currentTags.includes(tag) ? currentTags : [...currentTags, tag],
    );
  };

  return { tags, setTags, addTag };
}

function AnnotationsView({
  userId,
  isAdminView,
  activeUser,
  datasetNameFilter,
  onDatasetNameFilterCleared,
}: Props) {
  const { modal } = App.useApp();
  const { key: locationKey } = useLocation();
  // On compact screens, the details sidebar is shown in a drawer.
  const isDetailsCompact = useIsCompactDashboard("md");
  const [persistedState] = useState(() => persistence.load());
  const [searchQuery, setSearchQuery] = useState(persistedState.searchQuery ?? "");
  const [shouldShowArchivedAnnotations, setShouldShowArchivedAnnotations] = useState(
    persistedState.shouldShowArchivedAnnotations ?? false,
  );
  const { tags, setTags, addTag } = useTagsWithDatasetNameFilter(
    datasetNameFilter,
    onDatasetNameFilterCleared,
  );
  const [selectedAnnotationId, setSelectedAnnotationId] = useState<string | null>(null);
  const [isDetailsDrawerOpen, setIsDetailsDrawerOpen] = useState(false);
  const {
    annotations,
    isLoading,
    hasMoreAnnotations,
    canLoadMore,
    loadMore,
    updateAnnotation,
    moveAnnotations,
    editTag,
  } = usePaginatedAnnotations(userId, shouldShowArchivedAnnotations);

  // The rows of the currently rendered table page (respecting the active search and filters).
  // <AnnotationList /> sets it while rendering, so it is not part of the state.
  const currentPageDataRef = useRef<Readonly<APIAnnotationInfo[]>>([]);
  // Ensures the default selection only happens once, so later deselecting by the user sticks.
  const hasAutoSelectedAnnotationRef = useRef(false);

  const selectedAnnotation =
    annotations.find((annotation) => annotation.id === selectedAnnotationId) ?? null;

  // Every navigation (e.g., clearing the dataset filter from the URL) creates a history entry
  // without the persisted state, so persist it again whenever the location changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: locationKey is only a trigger.
  useEffect(() => {
    persistence.persist({ searchQuery, shouldShowArchivedAnnotations });
  }, [searchQuery, shouldShowArchivedAnnotations, locationKey]);

  // Once the details sidebar is shown inline again, close its drawer. Otherwise, it would
  // reappear when the window gets narrow again, without the user having opened it.
  useEffect(() => {
    if (!isDetailsCompact) setIsDetailsDrawerOpen(false);
  }, [isDetailsCompact]);

  // Select the first entry by default so that the details sidebar is visible right away.
  // biome-ignore lint/correctness/useExhaustiveDependencies: currentPageDataRef changes with annotations.
  useEffect(() => {
    if (isLoading || hasAutoSelectedAnnotationRef.current) return;
    const initialAnnotationId = selectedAnnotationId ?? currentPageDataRef.current[0]?.id;
    if (initialAnnotationId != null) {
      hasAutoSelectedAnnotationRef.current = true;
      setSelectedAnnotationId(initialAnnotationId);
    }
  }, [isLoading, annotations, selectedAnnotationId]);

  const finishOrReopenAnnotation = async (
    type: "finish" | "reopen",
    annotation: APIAnnotationInfo,
  ) => {
    const shouldFinish = type === "finish";
    const newAnnotation = annotationToCompact(
      shouldFinish
        ? await finishAnnotation(annotation.id, annotation.typ)
        : await reOpenAnnotation(annotation.id, annotation.typ),
    );
    Toast.success(
      shouldFinish ? messages["annotation.was_finished"] : messages["annotation.was_re_opened"],
    );
    await moveAnnotations([newAnnotation], shouldFinish);
  };

  const setLockedState = async (annotation: APIAnnotationInfo, locked: boolean) => {
    try {
      const newAnnotation = await editLockedState(annotation.id, annotation.typ, locked);
      Toast.success(messages["annotation.was_edited"]);
      await updateAnnotation(annotation.id, () => newAnnotation);
    } catch (error) {
      handleGenericError(error as Error, "Could not update the annotation lock state.");
    }
  };

  const renameAnnotation = (annotation: APIAnnotationInfo, name: string) => {
    editAnnotation(annotation.id, annotation.typ, { name })
      .then(unwrapOrThrow)
      .then(() => {
        Toast.success(messages["annotation.was_edited"]);
        return updateAnnotation(annotation.id, (current) => ({ ...current, name }));
      })
      .catch((error) => {
        handleGenericError(error as Error, "Could not update the annotation name.");
      });
  };

  const editTagOfAnnotation = (
    annotation: APIAnnotationInfo,
    shouldAddTag: boolean,
    tag: string,
    event?: React.SyntheticEvent,
  ) => {
    event?.stopPropagation(); // prevent the onClick event
    if (shouldAddTag && annotation.tags.includes(tag)) return;

    editTag({ annotation, tag, shouldAddTag });
  };

  const archiveAll = () => {
    // The server stops at the first annotation that may not be archived (e.g., because it is locked),
    // which would leave the remaining ones unarchived.
    const selectedAnnotations = currentPageDataRef.current.filter(
      (annotation) =>
        annotation.owner?.id === activeUser.id && mayArchiveAnnotation(annotation, activeUser),
    );

    if (selectedAnnotations.length === 0) {
      Toast.info(
        "No annotations available to archive. Note that you can only archive annotations that you own and that are not locked.",
      );
      return;
    }

    modal.confirm({
      title: "Archive Annotations",
      content: `Are you sure you want to archive ${selectedAnnotations.length} annotations matching the current search query / tags? Note that annotations that are locked or that you don't own are ignored.`,
      onOk: async () => {
        const data = await finishAllAnnotations(selectedAnnotations.map((t) => t.id));
        Toast.messages(data.messages);
        await moveAnnotations(
          selectedAnnotations.map((annotation) => ({ ...annotation, state: "Finished" as const })),
          true,
        );
      },
    });
  };

  const handleOnSearch: SearchProps["onSearch"] = (value) => {
    if (value !== "") {
      addTag(value);
      setSearchQuery("");
    }
  };

  const clearSearchAndFilters = () => {
    setSearchQuery("");
    setTags([]);
    setShouldShowArchivedAnnotations(false);
  };

  const isSelectedAnnotationEditable =
    selectedAnnotation != null && isAnnotationEditable(selectedAnnotation, activeUser);

  return (
    <div
      className={
        isDetailsCompact ? "dashboard-list-with-sidebar compact" : "dashboard-list-with-sidebar"
      }
    >
      <div>
        <DashboardTopBar
          isAdminView={isAdminView}
          handleOnSearch={handleOnSearch}
          handleSearchChanged={(event) => setSearchQuery(event.target.value)}
          searchQuery={searchQuery}
          shouldShowArchivedAnnotations={shouldShowArchivedAnnotations}
          archiveAll={archiveAll}
        />
        {searchQuery ? (
          <Typography.Title level={3}>
            <Space>
              <SearchOutlined />
              <span>Search Results for &quot;{searchQuery}&quot;</span>
            </Space>
          </Typography.Title>
        ) : null}
        <CategorizationSearch
          itemName="annotations"
          searchTags={tags}
          setTags={setTags}
          localStorageSavingKey={SEARCH_TAGS_STORAGE_KEY}
          // useTagsWithDatasetNameFilter already restores the tags.
          skipRestoreFromStorage
        />
        <AnnotationList
          annotations={annotations}
          activeUser={activeUser}
          isAdminView={isAdminView}
          isLoading={isLoading}
          hasMoreAnnotations={hasMoreAnnotations}
          searchQuery={searchQuery}
          tags={tags}
          onTagsChange={setTags}
          showArchived={shouldShowArchivedAnnotations}
          onShowArchivedChange={setShouldShowArchivedAnnotations}
          selectedAnnotationId={selectedAnnotationId}
          onSelectAnnotation={setSelectedAnnotationId}
          onOpenDetails={
            isDetailsCompact
              ? (annotationId) => {
                  setSelectedAnnotationId(annotationId);
                  setIsDetailsDrawerOpen(true);
                }
              : undefined
          }
          renderActions={(annotation) => (
            <AnnotationRowActions
              annotation={annotation}
              onReopen={() => finishOrReopenAnnotation("reopen", annotation)}
            />
          )}
          emptyPlaceholder={<DashboardEmptyAnnotationsPlaceholder />}
          onClearFilters={clearSearchAndFilters}
          onCurrentPageDataChange={(currentPageData) => {
            currentPageDataRef.current = currentPageData;
          }}
        />
        <div style={{ textAlign: "right" }}>
          {canLoadMore ? (
            <Link to="#" onClick={loadMore}>
              Load more Annotations
            </Link>
          ) : null}
        </div>
      </div>
      <ResponsiveSidebar
        isCompact={isDetailsCompact}
        // E.g., archiving removes the annotation from the list. Don't keep an empty drawer open then.
        isOpen={isDetailsDrawerOpen && selectedAnnotation != null}
        onClose={() => setIsDetailsDrawerOpen(false)}
        title="Details"
        placement="right"
      >
        <AnnotationDetailsSidebar
          annotation={selectedAnnotation}
          activeUser={activeUser}
          isReadOnly={selectedAnnotation != null && !isSelectedAnnotationEditable}
          tags={
            selectedAnnotation != null &&
            (selectedAnnotation.tags.length > 0 || !shouldShowArchivedAnnotations) ? (
              <AnnotationTags
                annotation={selectedAnnotation}
                isEditable={!shouldShowArchivedAnnotations}
                onClickTag={addTag}
                onAddTag={(tag) => editTagOfAnnotation(selectedAnnotation, true, tag)}
                onRemoveTag={(tag, event) =>
                  editTagOfAnnotation(selectedAnnotation, false, tag, event)
                }
              />
            ) : null
          }
          onRename={
            selectedAnnotation != null && isSelectedAnnotationEditable
              ? (newName) => renameAnnotation(selectedAnnotation, newName)
              : undefined
          }
          onArchive={
            selectedAnnotation != null && mayArchiveAnnotation(selectedAnnotation, activeUser)
              ? () => finishOrReopenAnnotation("finish", selectedAnnotation)
              : undefined
          }
          onToggleLock={
            selectedAnnotation != null && mayLockAnnotation(selectedAnnotation, activeUser)
              ? () => setLockedState(selectedAnnotation, !selectedAnnotation.isLockedByOwner)
              : undefined
          }
        />
      </ResponsiveSidebar>
    </div>
  );
}

export default AnnotationsView;
