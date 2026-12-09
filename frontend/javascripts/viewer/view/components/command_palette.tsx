import { getUsersOrganizations } from "admin/api/organization";
import { isFeatureAllowedByPricingPlan } from "admin/organization/pricing_plan_utils";
import {
  getAuthToken,
  getDatasets,
  getReadableAnnotations,
  updateSelectedThemeOfUser,
} from "admin/rest_api";
import DOMPurify from "dompurify";
import { copyToClipboard } from "libs/clipboard";
import { useWkSelector } from "libs/react_hooks";
import Toast from "libs/toast";
import sortBy from "lodash-es/sortBy";
import { getNavigationEntryGroups, switchTo } from "navbar";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import ReactCommandPalette, { type Command } from "react-command-palette";
import { useDispatch } from "react-redux";
import { type NavigateFunction, useNavigate } from "react-router";
import type { Dispatch } from "redux";
import { ColorWKBlue, getActiveTheme } from "theme";
import type { APIOrganization, APIUser } from "types/api_types";
import { WkDevFlags } from "viewer/api/wk_dev";
import { getViewDatasetURL } from "viewer/model/accessors/dataset_accessor";
import { setActiveUserAction } from "viewer/model/actions/user_actions";
import { commandPaletteDarkTheme, commandPaletteLightTheme } from "./command_palette_theme";

// than a theme token.
const commandEntryColor = ColorWKBlue;

type ExtendedCommand = Command & {
  shortcut?: string;
  highlight?: string;
};

export type CommandWithoutId = Omit<ExtendedCommand, "id">;

// The commands which are only available within the viewer. The viewer provides them itself (see
// CommandPaletteViewerCommands), because the palette is shown on every page and should not pull
// in the viewer's code, which is only loaded on demand.
let viewerCommands: CommandWithoutId[] = [];
const viewerCommandsListeners = new Set<() => void>();

export function setViewerCommands(commands: CommandWithoutId[]) {
  viewerCommands = commands;
  for (const listener of viewerCommandsListeners) {
    listener();
  }
}

function subscribeToViewerCommands(listener: () => void) {
  viewerCommandsListeners.add(listener);
  return () => {
    viewerCommandsListeners.delete(listener);
  };
}

const getViewerCommands = () => viewerCommands;

enum DynamicCommands {
  viewDataset = "View Dataset ",
  viewAnnotation = "View Annotation ",
  switchOrganization = "Switch Organization ",
}

const cleanStringOfMostHTML = (dirtyString: string | undefined) => {
  if (dirtyString == null) return null;
  return DOMPurify.sanitize(dirtyString, { ALLOWED_TAGS: ["b"] });
};

function isEditableElement(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

const viewDatasetsItem: CommandWithoutId = {
  name: DynamicCommands.viewDataset,
  command: () => {},
  shortcut: "Enter to show list",
  color: commandEntryColor,
};

const viewAnnotationsItem: CommandWithoutId = {
  name: DynamicCommands.viewAnnotation,
  shortcut: "Enter to show list",
  command: () => {},
  color: commandEntryColor,
};

const switchOrganizationItem: CommandWithoutId = {
  name: DynamicCommands.switchOrganization,
  shortcut: "Enter to show list",
  command: () => {},
  color: commandEntryColor,
};

function getAuthCommands(activeUser: APIUser | null | undefined): CommandWithoutId[] {
  if (activeUser == null) return [];
  return [
    {
      name: "Copy Organization ID",
      command: async () => {
        await copyToClipboard(activeUser.organization, "organization ID");
      },
      color: commandEntryColor,
    },
    {
      name: "Copy User ID",
      command: async () => {
        await copyToClipboard(activeUser.id, "user ID");
      },
      color: commandEntryColor,
    },
    {
      name: "Copy Auth Token",
      command: async () => {
        try {
          const token = await getAuthToken();
          await copyToClipboard(token, "auth token");
        } catch (error) {
          Toast.error("Failed to fetch auth token. Please refresh the page to try again.");
          console.error("Failed to fetch auth token:", error);
        }
      },
      color: commandEntryColor,
    },
  ];
}

function getSuperUserItems(activeUser: APIUser | null | undefined): CommandWithoutId[] {
  if (!activeUser?.isSuperUser) {
    return [];
  }
  return [
    {
      name: "Toggle Action Logging",
      command: () => (WkDevFlags.logActions = !WkDevFlags.logActions),
      color: commandEntryColor,
    },
  ];
}

function getNavigationEntries(
  activeUser: APIUser | null | undefined,
  activeOrganization: APIOrganization | null,
  navigate: NavigateFunction,
): CommandWithoutId[] {
  if (activeUser == null) return [];
  // Some pages are linked from several menus (e.g., the organization settings from the user menu
  // and the Administration menu). Offer each of them only once, named after its first menu entry.
  const seenPaths = new Set<string>();
  // Name each entry after its menu (e.g., "Tasks (Dashboard)" vs. "Tasks (Task Management)").
  return getNavigationEntryGroups(activeUser, activeOrganization).flatMap(({ group, entries }) =>
    entries
      .filter((entry) => {
        // Hide pages the organization's plan doesn't include (the navbar greys them out). Until
        // the organization has loaded, list them all instead of hiding them for a moment.
        if (
          activeOrganization != null &&
          entry.requiredPricingPlan != null &&
          !isFeatureAllowedByPricingPlan(activeOrganization, entry.requiredPricingPlan)
        ) {
          return false;
        }
        if (seenPaths.has(entry.path)) return false;
        seenPaths.add(entry.path);
        return true;
      })
      .map((entry) => ({
        name: group != null ? `Go to ${entry.title} (${group})` : `Go to ${entry.title}`,
        command: () => {
          navigate(entry.path);
        },
        color: commandEntryColor,
      })),
  );
}

function getThemeEntries(
  activeUser: APIUser | null | undefined,
  dispatch: Dispatch,
): CommandWithoutId[] {
  if (activeUser == null) return [];
  const commands: CommandWithoutId[] = [];

  const themesWithNames = [
    ["auto", "System-default"],
    ["light", "Light"],
    ["dark", "Dark"],
    ["christmas", "Christmas"],
  ] as const;

  for (const [selectableTheme, name] of themesWithNames) {
    commands.push({
      name: `Switch to “${name}” color theme`,
      command: async () => {
        const newUser = await updateSelectedThemeOfUser(activeUser.id, selectableTheme);
        dispatch(setActiveUserAction(newUser));
      },
      color: commandEntryColor,
    });
  }

  return commands;
}

export const CommandPalette = () => {
  const dispatch = useDispatch();

  const activeUser = useWkSelector((state) => state.activeUser);
  const activeOrganization = useWkSelector((state) => state.activeOrganization);
  const viewerCommands = useSyncExternalStore(subscribeToViewerCommands, getViewerCommands);

  const navigate = useNavigate();
  const [paletteKey, setPaletteKey] = useState(0);
  const [isOpenRequested, setIsOpenRequested] = useState(false);

  // The palette's own hotkey handling ignores key events from text inputs, so the browser's
  // print dialog would open instead. Handle the hotkey for those elements here.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const isHotkey =
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey &&
        // event.code also covers non-Latin keyboard layouts, where event.key isn't "p".
        (event.key.toLowerCase() === "p" || event.code === "KeyP");
      if (isHotkey && isEditableElement(event.target)) {
        event.preventDefault();
        setIsOpenRequested(true);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  const theme = useWkSelector(getActiveTheme);

  const getDatasetItems = useCallback(async () => {
    const datasets = await getDatasets();
    return datasets.map((dataset) => ({
      name: `View Dataset: ${dataset.name} (id ${dataset.id})`,
      command: () => {
        window.location.href = getViewDatasetURL(dataset);
      },
      color: commandEntryColor,
      id: dataset.id,
    }));
  }, []);

  const getAnnotationItems = useCallback(async () => {
    const annotations = await getReadableAnnotations(false);
    const sortedAnnotations = sortBy(annotations, (a) => a.modified).reverse();
    return sortedAnnotations.map((annotation) => {
      return {
        name: `View Annotation: ${annotation.name.length > 0 ? `${annotation.name} (id ${annotation.id})` : annotation.id}`,
        command: () => {
          window.location.href = `/annotations/${annotation.id}`;
        },
        color: commandEntryColor,
        id: annotation.id,
      };
    });
  }, []);

  const getOrganizationItems = useCallback(async () => {
    const organizations = await getUsersOrganizations();
    const otherOrganizations = organizations.filter((orga) => orga.id !== activeUser?.organization);
    return otherOrganizations.map((organization) => {
      return {
        name: `Switch to Organization: ${organization.name}`,
        command: async () => {
          await switchTo(organization);
        },
        color: commandEntryColor,
        id: organization.id,
      };
    });
  }, [activeUser?.organization]);

  // Built from the current user, organization and viewer state, so the palette always offers the
  // commands that are currently available (e.g., the navigation entries once the user has loaded).
  // Memoized because the palette treats every new commands array as a change (the commands' closures
  // differ by reference) and then resets its suggestions, which would drop the user's current filter.
  const staticCommands = useMemo(
    () => [
      viewDatasetsItem,
      viewAnnotationsItem,
      switchOrganizationItem,
      ...getNavigationEntries(activeUser, activeOrganization, navigate),
      ...getThemeEntries(activeUser, dispatch),
      ...viewerCommands,
      ...getSuperUserItems(activeUser),
      ...getAuthCommands(activeUser),
    ],
    [activeUser, activeOrganization, navigate, dispatch, viewerCommands],
  );

  // The list of datasets, annotations or organizations the user drilled into. null shows the
  // static commands.
  const [dynamicCommands, setDynamicCommands] = useState<CommandWithoutId[] | null>(null);
  const commands = dynamicCommands ?? staticCommands;

  const closePalette = () => {
    setIsOpenRequested(false);
    setDynamicCommands(null);
    setPaletteKey((prevKey) => prevKey + 1);
  };

  // type annotation due to the library
  const handleSelect = async (command: Record<string, unknown>) => {
    if (command.name == null) {
      return;
    }

    if (command.name === DynamicCommands.viewDataset) {
      try {
        const items = await getDatasetItems();
        if (items.length > 0) {
          setDynamicCommands(items);
        } else {
          Toast.info("No datasets available.");
        }
      } catch (_e) {
        Toast.error("Failed to load datasets.");
      }
      return;
    }

    if (command.name === DynamicCommands.viewAnnotation) {
      try {
        const items = await getAnnotationItems();
        if (items.length > 0) {
          setDynamicCommands(items);
        } else {
          Toast.info("No annotations available.");
        }
      } catch (_e) {
        Toast.error("Failed to load annotations.");
      }
      return;
    }

    if (command.name === DynamicCommands.switchOrganization) {
      try {
        const organizations = await getOrganizationItems();
        if (organizations.length > 0) {
          setDynamicCommands(organizations);
        } else {
          Toast.info("No other organizations available.");
        }
      } catch (_e) {
        Toast.error("Failed to load organizations.");
      }
      return;
    }

    closePalette();
  };

  const commandsWithIds = useMemo(() => {
    return commands.map((command, index) => {
      return { id: index, ...command };
    });
  }, [commands]);

  return (
    <ReactCommandPalette
      commands={commandsWithIds}
      key={paletteKey}
      hotKeys={["ctrl+p", "command+p"]}
      open={isOpenRequested}
      trigger={null}
      maxDisplayed={100}
      theme={theme === "light" ? commandPaletteLightTheme : commandPaletteDarkTheme}
      onSelect={handleSelect}
      showSpinnerOnSelect={false}
      resetInputOnOpen
      onRequestClose={() => {
        setIsOpenRequested(false);
        setDynamicCommands(null);
      }}
      closeOnSelect={false}
      renderCommand={(command) => {
        const { shortcut, highlight: maybeDirtyString, name } = command as ExtendedCommand;
        const cleanString = cleanStringOfMostHTML(maybeDirtyString);
        return (
          <div
            className="item"
            style={{ display: "flex", justifyContent: "space-between", width: "100%" }}
          >
            {cleanString ? (
              // biome-ignore lint/security/noDangerouslySetInnerHtml: modified from https://github.com/asabaylus/react-command-palette/blob/main/src/default-command.js
              <span dangerouslySetInnerHTML={{ __html: cleanString }} />
            ) : (
              <span>{name}</span>
            )}
            <span>{shortcut}</span>
          </div>
        );
      }}
    />
  );
};
