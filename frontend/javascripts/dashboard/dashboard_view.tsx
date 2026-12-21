import { skipToken } from "@tanstack/react-query";
import { unwrapOrThrow } from "admin/api/api_result";
import { getPricingPlanStatus } from "admin/api/organization";
import { PlanAboutToExceedAlert, PlanExceededAlert } from "admin/organization/organization_cards";
import { getUser, updateNovelUserExperienceInfos } from "admin/rest_api";
import { WhatsNextHeader } from "admin/welcome_ui";
import { Spin, type TabsProps, Typography } from "antd";
import AnnotationsView from "dashboard/annotations_view";
import { PublicationViewWithHeader } from "dashboard/publication_view";
import DashboardTaskListView from "dashboard/task_list/dashboard_task_list_view";
import features from "features";
import { useQueryWithErrorHandling, useWkSelector } from "libs/react_hooks";
import Request from "libs/request";
import Toast from "libs/toast";
import UserLocalStorage from "libs/user_local_storage";
import { getUrlParamsObjectFromString } from "libs/utils";
import { useState } from "react";
import { useDispatch } from "react-redux";
import { useLocation, useNavigate, useParams } from "react-router";
import { enforceActiveOrganization } from "viewer/model/accessors/organization_accessors";
import { enforceActiveUser } from "viewer/model/accessors/user_accessor";
import { setActiveUserAction } from "viewer/model/actions/user_actions";
import NmlUploadZoneContainer, {
  type NmlImportOptions,
} from "viewer/view/nml_upload/nml_upload_zone_container";
import { DashboardTabs, getActiveDashboardTab } from "./dashboard_tabs";
import { DatasetFolderView } from "./dataset_folder_view";

export default function DashboardView() {
  const params = useParams();
  const { userId } = params;
  const isAdminView = userId != null;
  const navigate = useNavigate();
  const { search } = useLocation();
  const dispatch = useDispatch();
  const activeUser = useWkSelector((state) => enforceActiveUser(state.activeUser));
  const organization = useWkSelector((state) =>
    enforceActiveOrganization(state.activeOrganization),
  );
  const [lastTab, setLastTab] = useState(() => UserLocalStorage.getItem("lastUsedDashboardTab"));
  const { data: pricingPlanStatus } = useQueryWithErrorHandling(
    {
      queryKey: ["pricingPlanStatus"],
      queryFn: getPricingPlanStatus,
      staleTime: 60_000,
      // A restored status could show an outdated plan alert until the refetch finishes.
      meta: { persist: false },
    },
    "Could not load pricing plan status.",
  );
  const { data: user, isError } = useQueryWithErrorHandling(
    {
      queryKey: ["dashboardUser", userId],
      queryFn: userId == null ? skipToken : () => getUser(userId).then(unwrapOrThrow),
      retry: false,
      gcTime: 0,
      meta: { persist: false },
    },
    "Could not load user.",
  );

  if (isAdminView && !user) {
    return (
      <div className="text-center" style={{ marginTop: 50, width: "100vw" }}>
        {isError ? "Could not load user." : <Spin size="large" />}
      </div>
    );
  }

  async function uploadNmls(
    files: Array<File>,
    { createGroupForEachFile }: NmlImportOptions,
  ): Promise<void> {
    const response = await Request.sendMultipartFormReceiveJSON("/api/annotations/upload", {
      data: {
        nmlFile: files,
        createGroupForEachFile,
      },
    });
    // E.g., volume layers whose data ZIP was not part of the upload.
    for (const warning of response.warnings ?? []) {
      Toast.warning(warning, { sticky: true });
    }
    navigate(`/annotations/${response.annotation.id}`);
  }

  function onDismissWelcomeBanner() {
    const [updatedUser] = updateNovelUserExperienceInfos(activeUser, {
      hasSeenDashboardWelcomeBanner: true,
    });
    dispatch(setActiveUserAction(updatedUser));
  }

  const items: NonNullable<TabsProps["items"]> = [];
  if (!isAdminView) {
    items.push({
      key: "datasets",
      label: "Datasets",
      children: <DatasetFolderView user={activeUser} />,
    });
  }
  items.push(
    {
      key: "annotations",
      label: "Annotations",
      children: (
        <AnnotationsView
          userId={userId}
          isAdminView={isAdminView}
          activeUser={activeUser}
          datasetNameFilter={getUrlParamsObjectFromString(search).dataset || null}
          onDatasetNameFilterCleared={() => navigate("/dashboard/annotations")}
        />
      ),
    },
    {
      key: "tasks",
      label: "Tasks",
      children: <DashboardTaskListView userId={userId} isAdminView={isAdminView} />,
    },
  );
  if (features().isWkorgInstance) {
    items.push({
      key: "publications",
      label: "Featured Publications",
      children: <PublicationViewWithHeader />,
    });
  }

  const activeKey = getActiveDashboardTab(items, params, lastTab);

  function onTabChange(key: string) {
    UserLocalStorage.setItem("lastUsedDashboardTab", key);
    setLastTab(key);
    if (!isAdminView) navigate(`/dashboard/${key}`);
  }

  return (
    <NmlUploadZoneContainer onImport={uploadNmls} isUpdateAllowed>
      {!isAdminView && !activeUser.novelUserExperienceInfos.hasSeenDashboardWelcomeBanner && (
        <WhatsNextHeader activeUser={activeUser} onDismiss={onDismissWelcomeBanner} />
      )}
      <div className="container propagate-flex-height" style={{ minHeight: "66vh" }}>
        {pricingPlanStatus?.isExceeded ? (
          <PlanExceededAlert organization={organization} />
        ) : pricingPlanStatus?.isAlmostExceeded ? (
          <PlanAboutToExceedAlert organization={organization} />
        ) : null}
        {isAdminView && user && (
          <Typography.Title level={3}>
            User: {user.firstName} {user.lastName}
          </Typography.Title>
        )}
        {/* Reset search and selection when switching users. */}
        <DashboardTabs key={userId} items={items} activeKey={activeKey} onChange={onTabChange} />
      </div>
    </NmlUploadZoneContainer>
  );
}
