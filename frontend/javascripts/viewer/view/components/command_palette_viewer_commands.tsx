import type { ItemType } from "antd/es/menu/interface";
import { copyToClipboard } from "libs/clipboard";
import { useWkSelector } from "libs/react_hooks";
import Toast from "libs/toast";
import { getPhraseFromCamelCaseString } from "libs/utils";
import compact from "lodash-es/compact";
import noop from "lodash-es/noop";
import { useEffect, useMemo, useState } from "react";
import { useDispatch } from "react-redux";
import { ColorWKBlue } from "theme";
import { ViewModeValues } from "viewer/constants";
import { mayEditAnnotation } from "viewer/model/accessors/annotation_accessor";
import { getDisabledInfoForTools } from "viewer/model/accessors/disabled_tool_accessor";
import {
  AnnotationTool,
  type AnnotationToolId,
  Toolkits,
} from "viewer/model/accessors/tool_accessor";
import { setViewModeAction, updateUserSettingAction } from "viewer/model/actions/settings_actions";
import { setToolAction } from "viewer/model/actions/ui_actions";
import { Store } from "viewer/singletons";
import type { UserConfiguration } from "viewer/store";
import { flattenMenuGroups } from "../action_bar/menu_groups";
import { getViewDatasetMenuGroups } from "../action_bar/menu_items";
import { openInMenu } from "../action_bar/open_in/open_in_menu";
import {
  type TracingViewMenuProps,
  useTracingViewMenuGroups,
} from "../action_bar/use_tracing_view_menu_groups";
import type { KeyboardShortcutId } from "../keyboard_shortcuts/keyboard_shortcut_constants";
import { getShortcutDisplayString } from "../keyboard_shortcuts/keyboard_shortcut_utils";
import { LayoutEvents, layoutEmitter } from "../layouting/layout_persistence";
import { addBookmarkForCurrentViewFromAnywhere } from "../right_border_tabs/bookmarks_tab/add_bookmark";
import { type CommandWithoutId, setViewerCommands } from "./command_palette";
import LayerBucketInspector from "./layer_bucket_inspector";

const getLabelForAction = (action: NonNullable<ItemType>) => {
  if ("title" in action && action.title != null) {
    return action.title;
  }
  if ("label" in action && action.label != null) {
    return action.label.toString();
  }
  throw new Error("No label found for action");
};

const mapMenuActionsToCommands = (menuActions: Array<ItemType>): CommandWithoutId[] => {
  return compact(
    menuActions.flatMap((action) => {
      // Disabled actions (e.g., Share for logged-out users) are only shown greyed out in the menu.
      if (action == null || ("disabled" in action && action.disabled)) {
        return null;
      }
      if (action.key === openInMenu.key && "children" in action && action.children != null) {
        // Expose the entries of the "Open in" submenu as individual commands.
        const parentLabel = getLabelForAction(action);
        return mapMenuActionsToCommands(action.children).map((command) => ({
          ...command,
          name: `${parentLabel} ${command.name}`,
        }));
      }
      const onClickAction = "onClick" in action && action.onClick != null ? action.onClick : noop;
      return {
        name: getLabelForAction(action),
        command: onClickAction,
        color: ColorWKBlue,
      };
    }),
  );
};

// The keyboard shortcut that switches to each tool (see the plane controller's key bindings). The
// palette shows the shortcuts as configured by the user.
const shortcutIdForTool: Record<AnnotationToolId, KeyboardShortcutId> = {
  [AnnotationTool.MOVE.id]: "SWITCH_TO_MOVE_TOOL",
  [AnnotationTool.SKELETON.id]: "SWITCH_TO_SKELETON_TOOL",
  [AnnotationTool.BRUSH.id]: "SWITCH_TO_BRUSH_TOOL",
  [AnnotationTool.ERASE_BRUSH.id]: "SWITCH_TO_BRUSH_ERASE_TOOL",
  [AnnotationTool.TRACE.id]: "SWITCH_TO_LASSO_TOOL",
  [AnnotationTool.ERASE_TRACE.id]: "SWITCH_TO_LASSO_ERASE_TOOL",
  [AnnotationTool.FILL_CELL.id]: "SWITCH_TO_FILL_TOOL",
  [AnnotationTool.VOXEL_PIPETTE.id]: "SWITCH_TO_SEGMENT_PICKER_TOOL",
  [AnnotationTool.QUICK_SELECT.id]: "SWITCH_TO_QUICK_SELECT_TOOL",
  [AnnotationTool.BOUNDING_BOX.id]: "SWITCH_TO_BOUNDING_BOX_TOOL",
  [AnnotationTool.PROOFREAD.id]: "SWITCH_TO_PROOFREADING_TOOL",
  [AnnotationTool.LINE_MEASUREMENT.id]: "SWITCH_TO_LINE_MEASUREMENT_TOOL",
  [AnnotationTool.AREA_MEASUREMENT.id]: "SWITCH_TO_AREA_MEASUREMENT_TOOL",
};

// Adds the commands which are only available within the viewer to the command palette. The palette
// itself is shown on every page and therefore must not import the viewer's code.
export function CommandPaletteViewerCommands() {
  const dispatch = useDispatch();
  const [isBucketInspectorOpen, setIsBucketInspectorOpen] = useState(false);

  const userConfig = useWkSelector((state) => state.userConfiguration);
  const shortcutsConfig = useWkSelector((state) => state.keyboardConfiguration.shortcutsConfig);
  const unmodifiedLayoutMap = useWkSelector(
    (state) => state.keyboardConfiguration.unmodifiedLayoutMap,
  );
  const controlMode = useWkSelector((state) => state.temporaryConfiguration.controlMode);
  const isViewMode = controlMode === "VIEW";
  // The dataset in the store is a placeholder until the viewer has loaded.
  const isUiReady = useWkSelector((state) => state.uiInformation.isUiReady);
  const datasetId = useWkSelector((state) => state.dataset.id);
  const isInAnnotationView = useWkSelector((state) => state.uiInformation.isInAnnotationView);
  const isWkInitialized = useWkSelector((state) => state.uiInformation.isWkInitialized);
  const addBookmarkShortcut = useWkSelector((state) =>
    getShortcutDisplayString(
      state.keyboardConfiguration.shortcutsConfig,
      "ADD_BOOKMARK",
      state.keyboardConfiguration.unmodifiedLayoutMap,
    ),
  );

  const restrictions = useWkSelector((state) => state.annotation.restrictions);
  const allowUpdate = useWkSelector(mayEditAnnotation);
  const task = useWkSelector((state) => state.task);
  const annotationType = useWkSelector((state) => state.annotation.annotationType);
  const annotationId = useWkSelector((state) => state.annotation.annotationId);
  const activeUser = useWkSelector((state) => state.activeUser);
  const isAnnotationLockedByUser = useWkSelector((state) => state.annotation.isLockedByOwner);
  const annotationOwner = useWkSelector((state) => state.annotation.owner);

  const props: TracingViewMenuProps = {
    restrictions,
    task,
    annotationType,
    annotationId,
    activeUser,
    isAnnotationLockedByUser,
    annotationOwner,
  };
  const tracingMenuGroups = useTracingViewMenuGroups(props, null);

  const commands = useMemo(() => {
    if (!isInAnnotationView) return [];

    const getToolEntries = () => {
      const commands: CommandWithoutId[] = [];
      let availableTools = Object.values(AnnotationTool);
      if (isViewMode || !allowUpdate) {
        availableTools = Toolkits.READ_ONLY_TOOLS;
      }
      availableTools.forEach((tool) => {
        commands.push({
          name: `Switch to ${tool.readableName}`,
          command: () => {
            // Like the toolbar, explain why a tool is unavailable (e.g., because of the plan or
            // the zoom level) instead of silently switching back to the move tool. Read at
            // selection time, so that the commands aren't rebuilt whenever this changes (e.g., on
            // zooming).
            const { isDisabled, explanation } = getDisabledInfoForTools(Store.getState())[tool.id];
            if (isDisabled) {
              Toast.warning(explanation);
              return;
            }
            dispatch(setToolAction(tool));
          },
          shortcut:
            getShortcutDisplayString(
              shortcutsConfig,
              shortcutIdForTool[tool.id],
              unmodifiedLayoutMap,
            ) ?? "",
          color: ColorWKBlue,
        });
      });
      return commands;
    };

    const getViewModeEntries = () => {
      const commands: CommandWithoutId[] = ViewModeValues.map((mode) => ({
        name: `Switch to ${getPhraseFromCamelCaseString(mode)} Mode`,
        command: () => {
          dispatch(setViewModeAction(mode));
        },
        color: ColorWKBlue,
      }));
      commands.push({
        name: "Reset Layout",
        command: () => layoutEmitter.emit(LayoutEvents.resetLayout),
        color: ColorWKBlue,
      });
      return commands;
    };

    const getTabsAndSettingsMenuItems = () => {
      const commands: CommandWithoutId[] = [];

      (Object.keys(userConfig) as [keyof UserConfiguration]).forEach((key) => {
        if (typeof userConfig[key] === "boolean" && key !== "renderWatermark") {
          // removing the watermark is a paid feature
          commands.push({
            name: `Toggle ${getPhraseFromCamelCaseString(key)} (currently ${userConfig[key] ? "on" : "off"})`,
            command: () => dispatch(updateUserSettingAction(key, !userConfig[key])),
            color: ColorWKBlue,
          });
        }
      });
      return commands;
    };

    const getBucketInspectorEntries = (): CommandWithoutId[] => {
      // The inspector reads the data layers, which don't exist before the initialization.
      if (!isWkInitialized) return [];
      return [
        {
          name: "Inspect Layer Bucket Usage (RAM and GPU)",
          command: () => setIsBucketInspectorOpen(true),
          color: ColorWKBlue,
        },
      ];
    };

    const getCopyIdEntries = () => {
      const commands: CommandWithoutId[] = [];
      // Sandbox annotations aren't stored, so their ID would be useless.
      if (controlMode === "TRACE" && annotationId !== "") {
        commands.push({
          name: "Copy Annotation ID",
          command: async () => {
            await copyToClipboard(annotationId, "annotation ID");
          },
          color: ColorWKBlue,
        });
      }
      if (isUiReady) {
        commands.push({
          name: "Copy Dataset ID",
          command: async () => {
            await copyToClipboard(datasetId, "dataset ID");
          },
          color: ColorWKBlue,
        });
      }
      return commands;
    };

    const getBookmarkEntries = (): CommandWithoutId[] =>
      isViewMode || !allowUpdate
        ? []
        : [
            {
              name: "Add bookmark for current view",
              command: () => addBookmarkForCurrentViewFromAnywhere(dispatch),
              shortcut: addBookmarkShortcut ?? "",
              color: ColorWKBlue,
            },
          ];

    const menuActions = flattenMenuGroups(
      isViewMode ? getViewDatasetMenuGroups(null) : tracingMenuGroups,
    );

    return [
      ...getToolEntries(),
      ...getViewModeEntries(),
      ...getBookmarkEntries(),
      ...mapMenuActionsToCommands(menuActions),
      ...getTabsAndSettingsMenuItems(),
      ...getBucketInspectorEntries(),
      ...getCopyIdEntries(),
    ];
  }, [
    isInAnnotationView,
    isWkInitialized,
    isViewMode,
    controlMode,
    allowUpdate,
    userConfig,
    shortcutsConfig,
    unmodifiedLayoutMap,
    tracingMenuGroups,
    annotationId,
    isUiReady,
    datasetId,
    dispatch,
    addBookmarkShortcut,
  ]);

  useEffect(() => {
    setViewerCommands(commands);
    return () => setViewerCommands([]);
  }, [commands]);

  return isBucketInspectorOpen ? (
    <LayerBucketInspector onClose={() => setIsBucketInspectorOpen(false)} />
  ) : null;
}
