import Icon, {
  BarChartOutlined,
  ExperimentOutlined,
  HomeOutlined,
  LoadingOutlined,
  MessageOutlined,
  QuestionCircleOutlined,
  ScheduleOutlined,
  SwapOutlined,
  TeamOutlined,
  UserOutlined,
} from "@ant-design/icons";
import WkLogoIcon from "@images/wk-logo.svg?react";
import { getUsersOrganizations, switchToOrganization } from "admin/api/organization";
import LoginForm from "admin/auth/login_form";
import { useLogout } from "admin/auth/use_logout";
import {
  areJobsAllowedByPricingPlan,
  formatPricingPlanName,
  getNavbarLogoPlanLabel,
  getPricingPlanColor,
  PricingPlanEnum,
} from "admin/organization/pricing_plan_utils";
import { getBuildInfo, sendAnalyticsEvent, updateNovelUserExperienceInfos } from "admin/rest_api";
import type { MenuProps } from "antd";
import {
  Avatar,
  Badge,
  Button,
  ConfigProvider,
  Flex,
  Input,
  type InputRef,
  Layout,
  Menu,
  Popover,
  Spin,
  type SubMenuProps,
  Tag,
  Tooltip,
} from "antd";
import type { ItemType, MenuItemType, SubMenuType } from "antd/es/menu/interface";
import { MaintenanceBanner, UpgradeVersionBanner } from "banners";
import classnames from "classnames";
import { PartnerLogo } from "components/partner_logo";
import { PricingEnforcedSpan } from "components/pricing_enforcers";
import { WhatsNewModal } from "components/whats_new_modal";
import features from "features";
import { useFetch, useInterval } from "libs/react_helpers";
import { useMinScreenWidth, useWkSelector } from "libs/react_hooks";
import {
  getNewestReleaseNoteId,
  getUnreadReleaseNotesCount,
  type ReleaseNotesReadState,
} from "libs/release_notes";
import { TAB_SESSION_ID as SESSION_ID } from "libs/tab_session_id";
import Toast from "libs/toast";
import {
  filterWithSearchQueryAND,
  isUserAdmin,
  isUserAdminOrDatasetManager,
  isUserAdminOrManager,
  isUserAdminOrTeamManager,
} from "libs/utils";
import window, { location } from "libs/window";
import messages from "messages";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { useDispatch } from "react-redux";
import { Link, useLocation } from "react-router";
import { ColorHairlineOnInk, getActiveThemeVariant, getAntdTheme } from "theme";
import type {
  APIOrganization,
  APIOrganizationCompact,
  APIUser,
  APIUserCompact,
} from "types/api_types";
import constants from "viewer/constants";
import {
  isAnnotationEditableByNonOwners,
  isAnnotationFromDifferentOrganization as isAnnotationFromDifferentOrganizationAccessor,
  isAnnotationOwner as isAnnotationOwnerAccessor,
  mayEditAnnotation,
} from "viewer/model/accessors/annotation_accessor";
import { formatUserName } from "viewer/model/accessors/user_accessor";
import { retryMutexAcquisitionNowAction } from "viewer/model/actions/save_actions";
import { setActiveUserAction } from "viewer/model/actions/user_actions";
import { Store } from "viewer/singletons";
import { HelpModal } from "viewer/view/help/help_modal";
import { LandmarkPanelToggleButton } from "viewer/view/layer_registration/landmark_panel_toggle_button";
import {
  isLayerRegistrationFixedLandmarkIframe,
  isLayerRegistrationLandmarkIframe,
} from "viewer/view/layer_registration/layer_registration_protocol";
import { PortalTarget } from "viewer/view/layouting/portal_utils";

const { Header } = Layout;

const HELP_MENU_KEY = "helpMenu";
// At most, 20 organizations are rendered in the dropdown.
const MAX_RENDERED_ORGANIZATION = 20;
// A search input is shown when more than 10 switchable organizations
// exist.
const ORGANIZATION_COUNT_THRESHOLD_FOR_SEARCH_INPUT = 10;

// The user should click somewhere else to close that menu like it's done in most OS menus, anyway. 10 seconds.
const subMenuCloseDelay = 10;

function getReleaseNotesReadState(activeUser: APIUser): ReleaseNotesReadState {
  const { newestSeenReleaseNoteId, lastViewedWhatsNewTimestamp } =
    activeUser.novelUserExperienceInfos;
  return {
    newestSeenReleaseNoteId: newestSeenReleaseNoteId ?? null,
    lastViewedTimestamp: lastViewedWhatsNewTimestamp ?? activeUser.created,
  };
}

function UserInitials({
  activeUser,
  isMultiMember,
}: {
  activeUser: APIUser;
  isMultiMember: boolean;
}) {
  const { firstName, lastName } = activeUser;
  const initialOf = (str: string) => str.slice(0, 1).toUpperCase();

  return (
    <div>
      <Avatar
        className="hover-effect-via-opacity"
        style={{
          verticalAlign: "middle",
        }}
      >
        {initialOf(firstName) + initialOf(lastName)}
      </Avatar>

      {isMultiMember ? (
        <SwapOutlined
          className="switch-organization-icon"
          title="You are member of multiple organizations. Click the avatar to switch between them."
        />
      ) : null}
    </div>
  );
}

function getCollapsibleMenuTitle(
  title: string,
  icon: MenuItemType["icon"],
  collapse: boolean,
): MenuItemType["label"] {
  return collapse ? (
    <Tooltip title={title}>{icon}</Tooltip>
  ) : (
    <>
      {icon}
      {title}
    </>
  );
}

// A navigation target of the navbar. The command palette offers these as "Go to …" commands, so
// both share the same titles and visibility rules.
export type NavigationEntry = {
  path: string;
  title: string;
  requiredPricingPlan?: PricingPlanEnum;
};

const timeTrackingEntry = {
  path: "/timetracking",
  title: "Time Tracking",
  requiredPricingPlan: PricingPlanEnum.Team,
} satisfies NavigationEntry;

const organizationSettingsEntry = {
  path: "/organization/overview",
  title: "Organization Settings",
} satisfies NavigationEntry;

// The links of the user menu (the avatar in the top right).
function getUserMenuEntries(
  activeUser: APIUser,
  activeOrganization: APIOrganizationCompact | null | undefined,
): NavigationEntry[] {
  const entries: NavigationEntry[] = [{ path: "/account", title: "Account Settings" }];
  if (activeOrganization != null && isUserAdmin(activeUser)) {
    entries.push(organizationSettingsEntry);
  }
  return entries;
}

function getMenuItemForEntry({ path, title, requiredPricingPlan }: NavigationEntry) {
  const link = <Link to={path}>{title}</Link>;
  return {
    key: path,
    label:
      requiredPricingPlan != null ? (
        <PricingEnforcedSpan requiredPricingPlan={requiredPricingPlan}>{link}</PricingEnforcedSpan>
      ) : (
        link
      ),
  };
}

function getDashboardEntries(): NavigationEntry[] {
  return [
    { path: "/dashboard/datasets", title: "Datasets" },
    { path: "/dashboard/annotations", title: "Annotations" },
    { path: "/dashboard/tasks", title: "Tasks" },
  ];
}

function getAdministrationEntries(activeUser: APIUser): NavigationEntry[] {
  const entries: NavigationEntry[] = isUserAdminOrTeamManager(activeUser)
    ? [
        { path: "/users", title: "Users" },
        { path: "/teams", title: "Teams" },
      ]
    : [];
  if (isUserAdmin(activeUser)) {
    entries.push({ path: organizationSettingsEntry.path, title: "Organization" });
  }
  return entries;
}

function getAnalysisEntries(
  activeUser: APIUser | null | undefined,
  activeOrganization: APIOrganization | null,
): NavigationEntry[] {
  const entries: NavigationEntry[] = [];
  if (features().jobsEnabled && areJobsAllowedByPricingPlan(activeOrganization)) {
    entries.push({ path: "/jobs", title: "Processing Jobs" });
    entries.push({ path: "/aiModels", title: "AI Models" });
    if (isUserAdminOrDatasetManager(activeUser)) {
      entries.push({ path: "/alignmentProjects", title: "Alignment Projects" });
    }
  }
  if (features().voxelyticsEnabled) {
    entries.push({ path: "/workflows", title: "Voxelytics" });
  }
  return entries;
}

function getTaskManagementEntries(): {
  managementEntries: NavigationEntry[];
  statisticsEntries: NavigationEntry[];
} {
  return {
    managementEntries: [
      {
        path: "/projects",
        title: "Annotation Projects",
        requiredPricingPlan: PricingPlanEnum.Team,
      },
      { path: "/tasks", title: "Tasks", requiredPricingPlan: PricingPlanEnum.Team },
      { path: "/taskTypes", title: "Task Types", requiredPricingPlan: PricingPlanEnum.Team },
      { path: "/scripts", title: "Scripts" },
    ],
    statisticsEntries: [
      {
        path: "/reports/projectProgress",
        title: "Project Progress",
        requiredPricingPlan: PricingPlanEnum.Team,
      },
      {
        path: "/reports/availableTasks",
        title: "Available Task Assignments",
        requiredPricingPlan: PricingPlanEnum.Team,
      },
      timeTrackingEntry,
    ],
  };
}

// The navigation entries the navbar shows to the given user, grouped by their (sub)menu.
export function getNavigationEntryGroups(
  activeUser: APIUser,
  activeOrganization: APIOrganization | null,
): Array<{ group: string | null; entries: NavigationEntry[] }> {
  const groups: Array<{ group: string | null; entries: NavigationEntry[] }> = [
    { group: null, entries: getUserMenuEntries(activeUser, activeOrganization) },
    { group: "Dashboard", entries: getDashboardEntries() },
    { group: "Analysis", entries: getAnalysisEntries(activeUser, activeOrganization) },
  ];
  if (isUserAdminOrTeamManager(activeUser)) {
    const { managementEntries, statisticsEntries } = getTaskManagementEntries();
    groups.push({
      group: "Task Management",
      entries: [...managementEntries, ...statisticsEntries],
    });
    groups.push({ group: "Administration", entries: getAdministrationEntries(activeUser) });
  } else {
    groups.push({ group: null, entries: [timeTrackingEntry] });
  }
  return groups;
}

function getAdministrationSubMenu(collapse: boolean, activeUser: APIUser) {
  const entries = getAdministrationEntries(activeUser);
  if (entries.length === 0) {
    return null;
  }

  return {
    key: "adminMenu",
    label: getCollapsibleMenuTitle(
      "Administration",
      <TeamOutlined className="icon-margin-right" />,
      collapse,
    ),
    children: entries.map(getMenuItemForEntry),
  };
}

function getAnalysisSubMenu(
  collapse: boolean,
  activeUser: APIUser | null | undefined,
  activeOrganization: APIOrganization | null,
) {
  const entries = getAnalysisEntries(activeUser, activeOrganization);
  if (entries.length === 0) {
    return null;
  }

  return {
    key: "analysisMenu",
    label: getCollapsibleMenuTitle(
      "Analysis",
      <ExperimentOutlined className="icon-margin-right" />,
      collapse,
    ),
    children: entries.map(getMenuItemForEntry),
  };
}

function getTaskManagementSubMenu(collapse: boolean): SubMenuType {
  const { managementEntries, statisticsEntries } = getTaskManagementEntries();
  return {
    key: "taskManagementMenu",
    label: getCollapsibleMenuTitle(
      "Task Management",
      <ScheduleOutlined className="icon-margin-right" />,
      collapse,
    ),
    children: [
      ...managementEntries.map(getMenuItemForEntry),
      { type: "divider" },
      ...statisticsEntries.map(getMenuItemForEntry),
    ],
  };
}

function getTimeTrackingMenu(collapse: boolean): MenuItemType {
  return {
    key: "timeStatisticMenu",

    label: (
      <PricingEnforcedSpan requiredPricingPlan={timeTrackingEntry.requiredPricingPlan}>
        <Link to={timeTrackingEntry.path}>
          {getCollapsibleMenuTitle(
            timeTrackingEntry.title,
            <BarChartOutlined className="icon-margin-right" />,
            collapse,
          )}
        </Link>
      </PricingEnforcedSpan>
    ),
  };
}

function getVersionMenuLabel(
  version: string | null,
  polledVersion: string | null,
  organization: APIOrganization | null,
) {
  const pricingPlan = organization?.pricingPlan;
  const editionName =
    pricingPlan != null ? `WEBKNOSSOS ${formatPricingPlanName(pricingPlan)}` : "WEBKNOSSOS";
  const details = [`${version}`];
  if (pricingPlan === PricingPlanEnum.OpenSource) details.push("AGPL-3.0");
  if (pricingPlan === PricingPlanEnum.Enterprise) details.push("supported by scalable minds");

  return (
    <>
      <div className="navbar-edition-name" style={{ color: getPricingPlanColor(pricingPlan) }}>
        {editionName}
      </div>
      <div className="navbar-edition-details">{details.join(" · ")}</div>
      {polledVersion != null && polledVersion !== version ? (
        <div className="navbar-edition-details">Server is currently at {polledVersion}!</div>
      ) : null}
    </>
  );
}

function getHelpSubMenu(
  version: string | null,
  polledVersion: string | null,
  activeOrganization: APIOrganization | null,
  isAuthenticated: boolean,
  isAdminOrManager: boolean,
  collapse: boolean,
  openHelpModal: MenuProps["onClick"],
) {
  const { discussionBoardRequiresAdmin, discussionBoard, isWkorgInstance } = features();

  const helpSubMenuItems: ItemType[] = [
    {
      key: "user-documentation",
      label: (
        <a target="_blank" href="https://docs.webknossos.org" rel="noreferrer noopener">
          User Documentation
        </a>
      ),
    },
    (!discussionBoardRequiresAdmin || isAdminOrManager) && discussionBoard !== false
      ? {
          key: "discussion-board",
          label: (
            <a href={discussionBoard} target="_blank" rel="noreferrer noopener">
              Community Support
            </a>
          ),
        }
      : null,
    {
      key: "frontend-api",
      label: (
        <a
          target="_blank"
          href="https://docs.webknossos.org/frontend-api/index.html"
          rel="noopener noreferrer"
        >
          Frontend API Documentation
        </a>
      ),
    },
    {
      key: "keyboard-shortcuts",
      label: (
        <a
          target="_blank"
          href="https://docs.webknossos.org/webknossos/ui/keyboard_shortcuts.html"
          rel="noopener noreferrer"
        >
          Keyboard Shortcuts
        </a>
      ),
    },
  ];

  if (isAuthenticated)
    helpSubMenuItems.push({
      key: "get_help",
      onClick: openHelpModal,
      label: "Ask a Question",
    });

  if (isWkorgInstance) {
    helpSubMenuItems.push({
      key: "contact",
      label: (
        <a target="_blank" href="mailto:support@webknossos.org" rel="noopener noreferrer">
          Email Us
        </a>
      ),
    });
  } else {
    helpSubMenuItems.push({
      key: "credits",
      label: (
        <a target="_blank" href="https://home.webknossos.org/about-us" rel="noopener noreferrer">
          About & Credits
        </a>
      ),
    });
  }
  helpSubMenuItems.push({
    key: "imprint",
    label: (
      <a target="_blank" href="/imprint" rel="noopener noreferrer">
        Imprint
      </a>
    ),
  });
  helpSubMenuItems.push({
    key: "privacy",
    label: (
      <a target="_blank" href="/privacy" rel="noopener noreferrer">
        Privacy
      </a>
    ),
  });

  if (version)
    helpSubMenuItems.push(
      { type: "divider" },
      {
        key: "version",
        disabled: true,
        className: "navbar-edition-info",
        label: getVersionMenuLabel(version, polledVersion, activeOrganization),
      },
    );

  return {
    key: HELP_MENU_KEY,
    className: "hide-on-small-screen",
    label: getCollapsibleMenuTitle(
      "Help",
      <QuestionCircleOutlined className="icon-margin-right" />,
      collapse,
    ),
    children: helpSubMenuItems,
  };
}

function getDashboardSubMenu(collapse: boolean): SubMenuType {
  return {
    key: "dashboardMenu",
    label: getCollapsibleMenuTitle(
      "Dashboard",
      <HomeOutlined className="icon-margin-right" />,
      collapse,
    ),
    children: getDashboardEntries().map(getMenuItemForEntry),
  };
}

function getWhatsNewMenuEntry(unreadReleaseNotesCount: number, onClick: () => void) {
  return {
    key: "whatsNew",
    label: (
      <Badge
        className="navbar-whats-new-badge"
        count={unreadReleaseNotesCount}
        size="small"
        offset={[10, 0]}
      >
        What's new
      </Badge>
    ),
    onClick,
  };
}

export const switchTo = async (org: APIOrganizationCompact) => {
  Toast.info(`Switching to ${org.name || org.id}`);

  // If the user is currently at the datasets tab, the active folder is encoded
  // in the URI. Switching to another organization means that the folder id
  // becomes invalid. That's why, we are removing any identifiers from the
  // current datasets path before reloading the page (which is done in
  // switchToOrganization).
  if (window.location.pathname.startsWith("/dashboard/datasets/")) {
    window.history.replaceState(window.history.state, "", "/dashboard/datasets/");
  }

  await switchToOrganization(org.id);
};

function OrganizationFilterInput({
  onChange,
  isVisible,
  onPressEnter,
}: {
  onChange: (val: string) => void;
  isVisible: boolean;
  onPressEnter: () => void;
}) {
  const ref = useRef<InputRef>(null);

  useEffect(() => {
    if (ref.current && isVisible) {
      setTimeout(() => {
        // Without the timeout, the focus doesn't work unfortunately.
        ref.current?.input?.focus();
      }, 100);
    }
  }, [isVisible]);
  const onChangeImpl = (evt: React.ChangeEvent<HTMLInputElement>) => {
    onChange(evt.target.value);
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    const consumableKeyCodes = [40, 38, 27]; // up, down, escape
    if (!consumableKeyCodes.includes(event.keyCode)) {
      event.stopPropagation();
    }
  };

  return (
    <Input
      placeholder="Filter organizations..."
      onChange={onChangeImpl}
      onKeyDown={onKeyDown}
      ref={ref}
      onPressEnter={onPressEnter}
    />
  );
}

function LoggedInAvatar({
  activeUser,
  handleLogout,
}: {
  activeUser: APIUser;
  handleLogout: (event: React.SyntheticEvent) => void;
} & SubMenuProps) {
  const { firstName, lastName, organization: organizationId } = activeUser;
  const usersOrganizations = useFetch(getUsersOrganizations, [], []);
  const activeOrganization = usersOrganizations.find((org) => org.id === organizationId);
  const switchableOrganizations = usersOrganizations.filter((org) => org.id !== organizationId);
  const orgName =
    activeOrganization != null ? activeOrganization.name || activeOrganization.id : organizationId;
  // The compact organizations from getUsersOrganizations don't include the pricing plan.
  const storedOrganization = useWkSelector((state) => state.activeOrganization);
  const pricingPlan =
    storedOrganization?.id === organizationId ? storedOrganization.pricingPlan : null;
  const [organizationFilter, onChangeOrganizationFilter] = useState("");
  const [openKeys, setOpenKeys] = useState<string[]>([]);
  const releaseNotesReadState = getReleaseNotesReadState(activeUser);
  const unreadReleaseNotesCount = getUnreadReleaseNotesCount(releaseNotesReadState);
  const [isWhatsNewModalOpen, setIsWhatsNewModalOpen] = useState(false);
  // Remember which release notes were unread when the modal was opened, as opening it marks
  // all of them as read.
  const [whatsNewModalReadState, setWhatsNewModalReadState] = useState(releaseNotesReadState);
  const showWhatsNewModal = () => {
    setWhatsNewModalReadState(releaseNotesReadState);
    setIsWhatsNewModalOpen(true);
    sendAnalyticsEvent("open_whats_new_view");
  };
  // Only mark the release notes as seen once they could be loaded and are shown.
  const markReleaseNotesAsSeen = () => {
    const [newUserSync] = updateNovelUserExperienceInfos(activeUser, {
      lastViewedWhatsNewTimestamp: Date.now(),
      newestSeenReleaseNoteId:
        getNewestReleaseNoteId() ?? releaseNotesReadState.newestSeenReleaseNoteId ?? undefined,
    });
    Store.dispatch(setActiveUserAction(newUserSync));
  };

  const filteredOrganizations = filterWithSearchQueryAND(
    switchableOrganizations,
    ["name", "id"],
    organizationFilter,
  );
  const onEnterOrganization = () => {
    if (filteredOrganizations.length > 0) {
      switchTo(filteredOrganizations[0]);
    }
  };

  const maybeOrganizationFilterInput =
    switchableOrganizations.length > ORGANIZATION_COUNT_THRESHOLD_FOR_SEARCH_INPUT
      ? [
          {
            key: "input",
            label: (
              <OrganizationFilterInput
                onChange={onChangeOrganizationFilter}
                isVisible={openKeys.includes("switch-organization")}
                onPressEnter={onEnterOrganization}
              />
            ),
          },
        ]
      : [];

  const isMultiMember = switchableOrganizations.length > 0;
  return (
    <>
      <Menu
        selectedKeys={["prevent highlighting of this menu"]}
        mode="horizontal"
        style={{
          lineHeight: `${constants.DEFAULT_NAVBAR_HEIGHT}px`,
          marginInlineStart: "10px",
        }}
        theme="dark"
        subMenuCloseDelay={subMenuCloseDelay}
        triggerSubMenuAction="click"
        className="right-navbar"
        onOpenChange={setOpenKeys}
        openKeys={openKeys}
        items={[
          {
            key: "loggedMenu",
            label: <UserInitials activeUser={activeUser} isMultiMember={isMultiMember} />,
            style: { padding: 0 },
            children: [
              {
                key: "userName",
                label: `${firstName} ${lastName}`,
                disabled: true,
              },
              {
                key: "organization",
                disabled: true,
                className: "navbar-edition-info",
                label: (
                  <>
                    <div>{orgName}</div>
                    {pricingPlan != null ? (
                      <div
                        className="navbar-edition-plan"
                        style={{ color: getPricingPlanColor(pricingPlan) }}
                      >
                        {formatPricingPlanName(pricingPlan)} plan
                      </div>
                    ) : null}
                  </>
                ),
              },
              { type: "divider" },
              getWhatsNewMenuEntry(unreadReleaseNotesCount, showWhatsNewModal),
              ...getUserMenuEntries(activeUser, activeOrganization).map(getMenuItemForEntry),
              isMultiMember
                ? {
                    key: "switch-organization",
                    label: "Switch Organization",
                    popupClassName: "organization-switch-menu",
                    children: [
                      ...maybeOrganizationFilterInput,
                      ...filteredOrganizations.slice(0, MAX_RENDERED_ORGANIZATION).map((org) => ({
                        key: org.id,
                        onClick: () => switchTo(org),
                        label: org.name || org.id,
                      })),
                    ],
                  }
                : null,
              {
                key: "logout",
                label: (
                  <a href="/" onClick={handleLogout}>
                    Logout
                  </a>
                ),
              },
            ],
          },
        ]}
      />
      <WhatsNewModal
        isOpen={isWhatsNewModalOpen}
        onClose={() => setIsWhatsNewModalOpen(false)}
        readState={whatsNewModalReadState}
        onLoaded={markReleaseNotesAsSeen}
      />
    </>
  );
}

function AnonymousAvatar() {
  const bannerHeight = useWkSelector(
    (state) => state.uiInformation.navbarHeight - constants.DEFAULT_NAVBAR_HEIGHT,
  );
  return (
    <Popover
      placement="bottomRight"
      content={
        <LoginForm
          layout="horizontal"
          style={{
            maxWidth: 500,
          }}
        />
      }
      trigger="click"
      style={{
        position: "fixed",
      }}
    >
      <Avatar
        className="hover-effect-via-opacity"
        icon={<UserOutlined />}
        style={{
          marginTop: bannerHeight,
        }}
      />
    </Popover>
  );
}

async function getVersion() {
  const buildInfo = await getBuildInfo();
  return buildInfo.webknossos.version;
}

function AnnotationLockedByUserTag({
  blockedByUser,
  blockedBySessionId,
  activeUser,
}: {
  blockedByUser: APIUserCompact | null | undefined;
  blockedBySessionId: string | null | undefined;
  activeUser: APIUser;
}) {
  const dispatch = useDispatch();
  const [isRetrying, setIsRetrying] = useState(false);

  const handleOnClick = () => {
    if (blockedByUser == null) {
      location.reload();
    } else {
      dispatch(retryMutexAcquisitionNowAction());
      setIsRetrying(true);
      setTimeout(() => setIsRetrying(false), 1000);
    }
  };

  const retryTooltipSuffix = " Click to retry acquiring the lock immediately.";
  let tooltipTitle: string;
  let tagLabel: React.ReactNode;

  if (blockedByUser == null) {
    tooltipTitle = messages["annotation.reloadToEditWithMutex"];
    tagLabel = "Please reload the page.";
  } else if (blockedByUser.id === activeUser.id && blockedBySessionId === SESSION_ID) {
    tooltipTitle = messages["annotation.acquiringMutexSucceeded"];
    tagLabel = "Locked by you. Reload to edit.";
    return (
      <Tooltip title={tooltipTitle}>
        <Tag color="success" variant="outlined">
          {tagLabel}
        </Tag>
      </Tooltip>
    );
  } else if (blockedByUser.id === activeUser.id) {
    tooltipTitle =
      messages["annotation.acquiringMutexFailed.sameUserDifferentSession"] + retryTooltipSuffix;
    tagLabel = "Locked by you in another tab.";
  } else {
    const blockingUserName = `${blockedByUser.firstName} ${blockedByUser.lastName}`;
    tooltipTitle =
      messages["annotation.acquiringMutexFailed"]({ userName: blockingUserName }) +
      retryTooltipSuffix;
    tagLabel = `Locked by ${blockingUserName}`;
  }

  return (
    <Tooltip title={tooltipTitle}>
      <Tag color="warning" variant="outlined" style={{ cursor: "pointer" }} onClick={handleOnClick}>
        {isRetrying ? (
          <Spin
            indicator={
              <LoadingOutlined spin style={{ color: "var(--ant-color-warning)", marginRight: 4 }} />
            }
            size="small"
          />
        ) : null}
        {tagLabel}
      </Tag>
    </Tooltip>
  );
}

function AnnotationLockedByOwnerTag(props: { annotationOwnerName: string; isOwner: boolean }) {
  const unlockHintForOwners = props.isOwner
    ? " You can unlock the annotation in the navbar annotation menu."
    : "";
  const tooltipMessage =
    messages["tracing.read_only_mode_notification"](true, props.isOwner) + unlockHintForOwners;

  return (
    <Tooltip title={tooltipMessage}>
      <Tag color="warning" variant="outlined">
        Locked by {props.annotationOwnerName}
      </Tag>
    </Tooltip>
  );
}

function AnnotationLockedTag(): React.ReactElement | null {
  const isSavingDisabled = useWkSelector((state) => state.save.isSavingDisabled);
  const othersMayEdit = useWkSelector((state) => isAnnotationEditableByNonOwners(state.annotation));
  const allowUpdate = useWkSelector(mayEditAnnotation);
  const isLockedByOwner = useWkSelector((state) => state.annotation.isLockedByOwner);
  const isAnnotationFromDifferentOrganization = useWkSelector((state) =>
    isAnnotationFromDifferentOrganizationAccessor(state),
  );
  const blockedByUser = useWkSelector((state) => state.save.mutexState.blockedByUser);
  const blockedBySessionId = useWkSelector((state) => state.save.mutexState.blockedBySessionId);
  const activeUser = useWkSelector((state) => state.activeUser);
  const annotationOwnerName = useWkSelector((state) =>
    formatUserName(state.activeUser, state.annotation.owner),
  );
  const isAnnotationOwner = useWkSelector((state) => isAnnotationOwnerAccessor(state));

  if (isSavingDisabled || activeUser == null) return null;

  if (othersMayEdit && !allowUpdate && !isLockedByOwner && !isAnnotationFromDifferentOrganization) {
    return (
      <AnnotationLockedByUserTag
        key="locked-by-user-tag"
        blockedByUser={blockedByUser}
        blockedBySessionId={blockedBySessionId}
        activeUser={activeUser}
      />
    );
  } else if (isLockedByOwner) {
    return (
      <AnnotationLockedByOwnerTag
        key="locked-by-owner-tag"
        annotationOwnerName={annotationOwnerName}
        isOwner={isAnnotationOwner}
      />
    );
  }
  return null;
}

// In the annotation view and on phones, the nav items are shown as icons only.
function useCollapseAllNavItems(): boolean {
  const isInAnnotationView = useWkSelector((state) => state.uiInformation.isInAnnotationView);
  const isPhone = !useMinScreenWidth("md");
  return isInAnnotationView || isPhone;
}

// The WEBKNOSSOS logo, which links to the dashboard.
// The pricing plan is shown next to the logo (see getNavbarLogoPlanLabel), if given.
function getLogoMenuItem(
  collapse: boolean,
  linkTarget?: "_top",
  pricingPlan?: PricingPlanEnum | null,
): MenuItemType {
  const logoPlanLabel = getNavbarLogoPlanLabel(pricingPlan);
  return {
    key: "0",
    label: (
      <>
        <Link
          to="/dashboard"
          target={linkTarget}
          aria-label="WEBKNOSSOS"
          style={{
            verticalAlign: "middle",
          }}
        >
          {collapse ? (
            getCollapsibleMenuTitle(
              "WEBKNOSSOS",
              <Icon component={WkLogoIcon} className="logo icon-margin-right" />,
              true,
            )
          ) : (
            <>
              <Icon component={WkLogoIcon} className="logo" />
              <span className="logo-wordmark">
                WEBKNOSSOS
                {logoPlanLabel != null ? (
                  <span
                    className="logo-plan-label"
                    style={{ color: getPricingPlanColor(pricingPlan) }}
                  >
                    {logoPlanLabel}
                  </span>
                ) : null}
              </span>
            </>
          )}
        </Link>
        <PartnerLogo compact={collapse} />
      </>
    ),
  };
}

type NavbarFrameProps = {
  menuItems: ItemType[];
  trailingNavItems: React.ReactNode[];
  menuProps?: Pick<MenuProps, "selectedKeys" | "onOpenChange">;
  // Rendered next to the menu, e.g. modals that the menu opens.
  children?: React.ReactNode;
};

// The parts that all navbars share: the banners, the menu, the slot for the viewer's action bar
// and the items at the right end.
function NavbarFrame({ menuItems, trailingNavItems, menuProps, children }: NavbarFrameProps) {
  const isInAnnotationView = useWkSelector((state) => state.uiInformation.isInAnnotationView);
  const navbarHeight = useWkSelector((state) => state.uiInformation.navbarHeight);
  const hasSaveError = useWkSelector((state) => state.save.hasSaveError);
  const themeVariant = useWkSelector(getActiveThemeVariant);
  const collapseAllNavItems = useCollapseAllNavItems();
  // Pushes the navbar items below the maintenance/upgrade banner when one is shown.
  const bannerOffset = navbarHeight > constants.DEFAULT_NAVBAR_HEIGHT ? constants.BANNER_HEIGHT : 0;
  // Hidden together with the submenus it separates from the viewer's action bar.
  const separator = <div className="navbar-separator hide-on-narrow-screen" />;
  const showSeparator = isInAnnotationView && menuItems.length > 0;

  return (
    <Header
      className={classnames("navbar-header", {
        "collapsed-nav-header": collapseAllNavItems,
        "save-error": hasSaveError,
      })}
    >
      <GlobalProgressBar />
      <MaintenanceBanner />
      <ConfigProvider theme={getAntdTheme("light")}>
        <UpgradeVersionBanner />
      </ConfigProvider>
      {/* theme="dark" only colors the menu items, while dividers use the global split color, which is
          invisible on the dark submenu popups in the light theme. */}
      <ConfigProvider theme={{ components: { Menu: { colorSplit: ColorHairlineOnInk } } }}>
        <Menu
          mode="horizontal"
          {...menuProps}
          style={{
            paddingTop: bannerOffset,
            lineHeight: `${constants.DEFAULT_NAVBAR_HEIGHT}px`,
          }}
          theme="dark"
          subMenuCloseDelay={subMenuCloseDelay}
          triggerSubMenuAction="click"
          // There is a bug where the last menu entry disappears behind the overflow indicator
          // although there is ample space available, see https://github.com/ant-design/ant-design/issues/32277
          disabledOverflow
          items={menuItems}
        />
      </ConfigProvider>
      {showSeparator ? separator : null}
      {children}
      <PortalTarget
        portalId="navbarTracingSlot"
        style={{
          flex: 1,
          display: "flex",
          paddingTop: bannerOffset,
        }}
      />
      <ConfigProvider theme={getAntdTheme("dark", themeVariant)}>
        <Flex
          align="center"
          justify="flex-end"
          gap="small"
          // Keeps a gap to the menu or the viewer's action bar when the navbar gets crowded.
          style={{ paddingTop: bannerOffset, marginInlineStart: 8 }}
        >
          {trailingNavItems}
        </Flex>
      </ConfigProvider>
    </Header>
  );
}

// The layer registration page has no navbar, so the navbars of its landmark iframes only hold the
// toolbar of the landmark iframe, plus one item of the page: the fixed iframe is the left one, so
// it shows the link to the dashboard. The moving iframe shows the toggle of the landmark panel,
// which is right of it.
function LayerRegistrationLandmarkIframeNavbar() {
  const collapseAllNavItems = useCollapseAllNavItems();
  if (isLayerRegistrationFixedLandmarkIframe()) {
    // The link opens the dashboard in place of the whole layer registration page, not only in
    // this iframe.
    return (
      <NavbarFrame
        menuItems={[getLogoMenuItem(collapseAllNavItems, "_top")]}
        trailingNavItems={[]}
      />
    );
  }
  return (
    <NavbarFrame
      menuItems={[]}
      trailingNavItems={[<LandmarkPanelToggleButton key="landmark-panel-toggle" />]}
    />
  );
}

function DefaultNavbar() {
  const activeUser = useWkSelector((state) => state.activeUser);
  const activeOrganization = useWkSelector((state) => state.activeOrganization);
  const isInAnnotationView = useWkSelector((state) => state.uiInformation.isInAnnotationView);
  const hasOrganizations = useWkSelector((state) => state.uiInformation.hasOrganizations);
  const historyLocation = useLocation();

  const logout = useLogout();
  const handleLogout = async (event: React.SyntheticEvent) => {
    event.preventDefault();
    await logout({ everywhere: false });
  };

  const version = useFetch(getVersion, null, []);
  const [isHelpMenuOpen, setIsHelpMenuOpen] = useState(false);
  const [polledVersion, setPolledVersion] = useState<string | null>(null);
  const [isHelpModalOpen, setIsHelpModalOpen] = useState(false);

  useInterval(
    async () => {
      if (isHelpMenuOpen) {
        setPolledVersion(await getVersion());
      }
    },
    2000,
    isHelpMenuOpen,
  );

  const isAuthenticated = activeUser != null;
  const isAdminOrTeamManager = isUserAdminOrTeamManager(activeUser);
  const isAdminOrManager = isUserAdminOrManager(activeUser);
  // Phones get the icon-only navbar, too.
  const isPhone = !useMinScreenWidth("md");
  const isBelowXL = !useMinScreenWidth("xl");
  const collapseAllNavItems = useCollapseAllNavItems();
  const hideNavbarLogin = features().hideNavbarLogin || !hasOrganizations;
  const menuItems: ItemType[] = [
    getLogoMenuItem(collapseAllNavItems, undefined, activeOrganization?.pricingPlan),
  ];
  const trailingNavItems = [];

  // In the annotation view, the navbar also hosts the viewer's action bar, so the nav items give up
  // their space on narrower screens. On phones (outside the annotation view) they stay as icons.
  const hideInAnnotationViewOnNarrowScreens = <T extends SubMenuType | MenuItemType | null>(
    item: T,
  ): T =>
    item != null && isInAnnotationView
      ? { ...item, className: classnames(item.className, "hide-on-narrow-screen") }
      : item;

  if (isAuthenticated) {
    const loggedInUser: APIUser = activeUser;
    menuItems.push(hideInAnnotationViewOnNarrowScreens(getDashboardSubMenu(collapseAllNavItems)));
    menuItems.push(
      hideInAnnotationViewOnNarrowScreens(
        getAnalysisSubMenu(collapseAllNavItems, activeUser, activeOrganization),
      ),
    );

    if (isUserAdminOrTeamManager(activeUser)) {
      menuItems.push(
        hideInAnnotationViewOnNarrowScreens(getTaskManagementSubMenu(collapseAllNavItems)),
      );
    }

    if (isAdminOrTeamManager && activeUser != null) {
      menuItems.push(
        hideInAnnotationViewOnNarrowScreens(
          getAdministrationSubMenu(collapseAllNavItems, activeUser),
        ),
      );
    } else {
      menuItems.push(hideInAnnotationViewOnNarrowScreens(getTimeTrackingMenu(collapseAllNavItems)));
    }

    trailingNavItems.push(<AnnotationLockedTag key="annotation-locked-tag" />);

    trailingNavItems.push(
      <Button
        key="help-chat-button"
        shape="round"
        color="default"
        variant="filled"
        // Without a label, antd renders a compact icon-only button.
        size={isPhone ? "small" : "middle"}
        icon={<MessageOutlined />}
        onClick={() => setIsHelpModalOpen((isOpen) => !isOpen)}
        title="Ask a Question"
      >
        {isBelowXL ? null : "Ask"}
      </Button>,
    );

    trailingNavItems.push(
      <LoggedInAvatar
        key="logged-in-avatar"
        activeUser={loggedInUser}
        handleLogout={handleLogout}
      />,
    );
  }

  if (!(isAuthenticated || hideNavbarLogin)) {
    trailingNavItems.push(<AnonymousAvatar key="anonymous-avatar" />);
  }

  menuItems.push(
    hideInAnnotationViewOnNarrowScreens(
      getHelpSubMenu(
        version,
        polledVersion,
        activeOrganization,
        isAuthenticated,
        isAdminOrManager,
        collapseAllNavItems,
        () => setIsHelpModalOpen(true),
      ),
    ),
  );
  // Don't highlight active menu items, when showing the narrow version of the navbar,
  // since this makes the icons appear more crowded.
  const selectedKeys = collapseAllNavItems ? [] : [historyLocation.pathname];

  return (
    <NavbarFrame
      menuItems={menuItems}
      trailingNavItems={trailingNavItems}
      menuProps={{
        selectedKeys,
        onOpenChange: (openKeys) => setIsHelpMenuOpen(openKeys.includes(HELP_MENU_KEY)),
      }}
    >
      <HelpModal isModalOpen={isHelpModalOpen} onCancel={() => setIsHelpModalOpen(false)} />
    </NavbarFrame>
  );
}

function Navbar() {
  return isLayerRegistrationLandmarkIframe() ? (
    <LayerRegistrationLandmarkIframeNavbar />
  ) : (
    <DefaultNavbar />
  );
}

function GlobalProgressBar() {
  const globalProgress = useWkSelector((state) => state.uiInformation.globalProgress);
  const hide = globalProgress === 0;
  return (
    <div
      className={`global-progress-bar ${hide ? "hidden-global-progress-bar" : ""}`}
      style={{ width: `${Math.round(globalProgress * 100)}%` }}
    />
  );
}

export default Navbar;
