import {
  type InfiniteData,
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { unwrapOrThrow } from "admin/api/api_result";
import {
  editAnnotation,
  getCompactAnnotationsForUser,
  getReadableAnnotations,
} from "admin/rest_api";
import { handleGenericError } from "libs/error_handling";
import uniqBy from "lodash-es/uniqBy";
import without from "lodash-es/without";
import { useEffect, useMemo, useRef } from "react";
import type { APIAnnotationInfo } from "types/api_types";

// The annotation list endpoints return pages of this length. A shorter page is the last one.
const PAGE_LENGTH = 1000;

type AnnotationMode = "archived" | "unarchived";
type AnnotationPage = {
  annotations: Array<APIAnnotationInfo>;
  // Stored explicitly, because archiving an annotation makes its page shorter than PAGE_LENGTH.
  isLastPage: boolean;
};
type AnnotationPages = InfiniteData<AnnotationPage, number>;
type TagEdit = { annotation: APIAnnotationInfo; tag: string; shouldAddTag: boolean };

const TAG_EDIT_MUTATION_KEY = ["editDashboardAnnotationTag"];

const getMode = (archived: boolean): AnnotationMode => (archived ? "archived" : "unarchived");

// Prefix of the query keys of both modes, so that both can be targeted at once.
const getUserAnnotationsQueryKey = (userId: string | null | undefined) =>
  ["dashboardAnnotations", userId ?? null] as const;
const getAnnotationsQueryKey = (userId: string | null | undefined, mode: AnnotationMode) =>
  [...getUserAnnotationsQueryKey(userId), mode] as const;

// This is the pagination of the SQL query, not the one of the antd table.
async function fetchAnnotationPage(
  userId: string | null | undefined,
  archived: boolean,
  pageNumber: number,
): Promise<AnnotationPage> {
  const annotations =
    userId != null
      ? // If an administrator views the dashboard of a specific user, only fetch the annotations of that user.
        await getCompactAnnotationsForUser(userId, archived, pageNumber)
      : await getReadableAnnotations(archived, pageNumber);
  return { annotations, isLastPage: annotations.length < PAGE_LENGTH };
}

const withTag = (annotation: APIAnnotationInfo, tag: string, isTagged: boolean) => {
  const otherTags = without(annotation.tags, tag);
  return { ...annotation, tags: isTagged ? [...otherTags, tag] : otherTags };
};

/**
 * Loads the archived or the unarchived annotations page by page and provides the operations that
 * apply edits to the loaded lists. The lists are cached per user and mode.
 */
export function usePaginatedAnnotations(userId: string | null | undefined, archived: boolean) {
  const queryClient = useQueryClient();

  const query = useInfiniteQuery({
    queryKey: getAnnotationsQueryKey(userId, getMode(archived)),
    queryFn: ({ pageParam }) => fetchAnnotationPage(userId, archived, pageParam),
    initialPageParam: 0,
    getNextPageParam: (lastPage, _allPages, lastPageParam) =>
      lastPage.isLastPage ? undefined : lastPageParam + 1,
    // Request already shows an error toast, so retrying would repeat it.
    retry: false,
    refetchOnWindowFocus: false,
    // Annotation lists can be large, so don't persist them to localStorage.
    meta: { persist: false },
  });

  useEffect(() => {
    if (query.error != null) handleGenericError(query.error);
  }, [query.error]);

  // Annotations that were created or moved between two page requests shift the later pages, so
  // that an annotation can be part of two pages.
  const annotations = useMemo(
    () => uniqBy(query.data?.pages.flatMap((page) => page.annotations) ?? [], "id"),
    [query.data],
  );

  // Set if the lists have to be fetched again once all edits were saved, see refetchIfNeeded().
  const needsRefetchRef = useRef(false);
  // Set if loading the next page was cancelled and has to be started again after the refetch.
  const needsNextPageRef = useRef(false);

  // The next page is only loaded for the shown list, so forget about it when another one is shown.
  // biome-ignore lint/correctness/useExhaustiveDependencies: archived is only a trigger.
  useEffect(
    () => () => {
      needsNextPageRef.current = false;
    },
    [archived],
  );

  // Call this before cancelling the running fetches.
  const rememberNextPageFetch = () => {
    const numNextPageFetches = queryClient.isFetching({
      queryKey: getUserAnnotationsQueryKey(userId),
      type: "active",
      predicate: ({ state }) => state.fetchMeta?.fetchMore?.direction === "forward",
    });
    if (numNextPageFetches > 0) needsNextPageRef.current = true;
  };

  // Call refetchIfNeeded() after the edit was saved, since this cancels running fetches.
  const updateLists = async (
    update: (
      annotations: Array<APIAnnotationInfo>,
      mode: AnnotationMode,
      pageIndex: number,
    ) => Array<APIAnnotationInfo>,
  ) => {
    const queryKey = getUserAnnotationsQueryKey(userId);
    if (queryClient.isFetching({ queryKey }) > 0) needsRefetchRef.current = true;
    rememberNextPageFetch();
    // Cancel a running fetch so that its stale response cannot overwrite this update.
    await queryClient.cancelQueries({ queryKey });
    for (const mode of ["archived", "unarchived"] as const) {
      // Lists that were never loaded stay unloaded, so that they are fetched completely later.
      queryClient.setQueryData<AnnotationPages>(getAnnotationsQueryKey(userId, mode), (data) =>
        data == null
          ? data
          : {
              ...data,
              pages: data.pages.map((page, pageIndex) => ({
                ...page,
                annotations: update(page.annotations, mode, pageIndex),
              })),
            },
      );
    }
  };

  // Waits for the last pending tag edit, because a response without it would overwrite it.
  // A tag edit that is just settling still counts as pending and has to be passed as such.
  const refetchIfNeeded = async (numSettlingTagEdits = 0) => {
    const numPendingTagEdits = queryClient.isMutating({ mutationKey: TAG_EDIT_MUTATION_KEY });
    if (!needsRefetchRef.current || numPendingTagEdits > numSettlingTagEdits) return;

    needsRefetchRef.current = false;
    rememberNextPageFetch();
    await queryClient.invalidateQueries({ queryKey: getUserAnnotationsQueryKey(userId) });
    // If another edit cancelled this refetch, the next page is loaded after the refetch of that edit.
    if (needsNextPageRef.current && !needsRefetchRef.current) {
      needsNextPageRef.current = false;
      await query.fetchNextPage();
    }
  };

  const updateInLists = (
    annotationId: string,
    update: (annotation: APIAnnotationInfo) => APIAnnotationInfo,
  ) =>
    updateLists((pageAnnotations) =>
      pageAnnotations.map((annotation) =>
        annotation.id === annotationId ? update(annotation) : annotation,
      ),
    );

  // Applies an edit that was already saved on the server.
  const updateAnnotation = async (
    annotationId: string,
    update: (annotation: APIAnnotationInfo) => APIAnnotationInfo,
  ) => {
    await updateInLists(annotationId, update);
    void refetchIfNeeded();
  };

  // Moves annotations that were archived (or reopened) on the server to the top of the other list.
  const moveAnnotations = async (
    movedAnnotations: ReadonlyArray<APIAnnotationInfo>,
    toArchived: boolean,
  ) => {
    const movedIds = new Set(movedAnnotations.map((annotation) => annotation.id));
    const targetMode = getMode(toArchived);
    await updateLists((pageAnnotations, mode, pageIndex) => {
      const otherAnnotations = pageAnnotations.filter(({ id }) => !movedIds.has(id));
      return mode === targetMode && pageIndex === 0
        ? [...movedAnnotations, ...otherAnnotations]
        : otherAnnotations;
    });
    // The annotations behind the moved ones shift forward on the server. Without refetching the
    // loaded pages, the next page would start too late and skip some of them.
    const sourcePages = queryClient.getQueryData<AnnotationPages>(
      getAnnotationsQueryKey(userId, getMode(!toArchived)),
    )?.pages;
    if (sourcePages?.at(-1)?.isLastPage === false) needsRefetchRef.current = true;
    void refetchIfNeeded();
  };

  // A list that is not shown can be outdated, e.g. after the annotation was reopened in another tab.
  // Search the shown list first, so that a tag edit is based on the tags the user sees.
  const findCachedAnnotation = (annotationId: string) =>
    [getMode(archived), getMode(!archived)]
      .flatMap(
        (mode) =>
          queryClient.getQueryData<AnnotationPages>(getAnnotationsQueryKey(userId, mode))?.pages ??
          [],
      )
      .flatMap((page) => page.annotations)
      .find((annotation) => annotation.id === annotationId);

  // Tag edits are shown right away and are undone if saving them fails.
  const { mutate: editTag } = useMutation({
    mutationKey: TAG_EDIT_MUTATION_KEY,
    // Save one edit after another. Each request replaces all tags, so a slow or retried request
    // could otherwise overwrite a later one.
    scope: { id: "editDashboardAnnotationTag" },
    onMutate: ({ annotation, tag, shouldAddTag }: TagEdit) =>
      updateInLists(annotation.id, (current) => withTag(current, tag, shouldAddTag)),
    mutationFn: async ({ annotation, tag, shouldAddTag }: TagEdit) => {
      // The server replaces all tags. Send the cached ones, as they include other recent edits.
      const { tags } =
        findCachedAnnotation(annotation.id) ?? withTag(annotation, tag, shouldAddTag);
      unwrapOrThrow(await editAnnotation(annotation.id, annotation.typ, { tags }));
    },
    onError: async (error, { annotation, tag, shouldAddTag }) => {
      handleGenericError(error, "Could not update the annotation tags.");
      // Undo only this edit, so that other tag edits made in the meantime are kept.
      await updateAnnotation(annotation.id, (current) => withTag(current, tag, !shouldAddTag));
      // The request of an earlier edit may already have saved this edit, too.
      needsRefetchRef.current = true;
    },
    onSettled: () => {
      void refetchIfNeeded(1);
    },
  });

  return {
    annotations,
    // A background refetch keeps showing the cached annotations and doesn't count as loading.
    isLoading: query.isPending || query.isFetchingNextPage,
    hasMoreAnnotations: query.hasNextPage,
    // If loading the first page failed, this allows to try it again.
    canLoadMore: !query.isFetching && (query.hasNextPage || query.data == null),
    loadMore: () => query.fetchNextPage(),
    updateAnnotation,
    moveAnnotations,
    editTag,
  };
}
