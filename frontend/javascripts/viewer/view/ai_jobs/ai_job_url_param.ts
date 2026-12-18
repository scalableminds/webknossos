import { isJobAvailable } from "admin/organization/pricing_plan_utils";
import { isUserAdminOrManager } from "libs/utils";
import {
  type APIDataStore,
  type APIDataset,
  APIJobCommand,
  type APIOrganization,
  type APIUser,
} from "types/api_types";
import {
  getColorLayers,
  getViewDatasetURL,
  is2dDataset,
} from "viewer/model/accessors/dataset_accessor";
import type { StartAiJobDrawerState } from "viewer/view/ai_jobs/constants";

// Pages outside the viewer (e.g. the modal shown after an upload) import this module, so it must
// not import the viewer itself (e.g. the url manager or the store). See viewer/viewer_entry.ts.

// The URL param of the dataset view that opens the AI job drawer in the given state once the
// dataset is loaded, e.g. when the dataset is opened from the modal shown after an upload.
export const AI_JOB_URL_PARAM = "aiJob";

// The jobs that can be started from each tab of the AI job drawer. A tab is only offered if a worker
// supports one of its jobs, e.g. a worker that only runs alignments offers no inference or training.
const JOB_COMMANDS_BY_DRAWER_TAB = {
  open_ai_inference: [
    APIJobCommand.INFER_NEURONS,
    APIJobCommand.INFER_MITOCHONDRIA,
    APIJobCommand.INFER_INSTANCES,
  ],
  open_ai_training: [APIJobCommand.TRAIN_NEURON_MODEL, APIJobCommand.TRAIN_INSTANCE_MODEL],
  open_ai_alignment: [APIJobCommand.ALIGN_SECTIONS],
} satisfies Record<Exclude<StartAiJobDrawerState, "invisible">, APIJobCommand[]>;

export type AIJobDrawerTab = keyof typeof JOB_COMMANDS_BY_DRAWER_TAB;

// In the order of the tabs of the drawer.
const AI_JOB_DRAWER_TABS = Object.keys(JOB_COMMANDS_BY_DRAWER_TAB) as AIJobDrawerTab[];

// The drawer tabs that can be linked to.
const LINKABLE_DRAWER_TABS = ["open_ai_alignment", "open_ai_inference"] as const;

export type LinkableAIJobDrawerState = (typeof LINKABLE_DRAWER_TABS)[number];

export function isLinkableAIJobDrawerState(
  value: string | null,
): value is LinkableAIJobDrawerState {
  return LINKABLE_DRAWER_TABS.some((tab) => tab === value);
}

// The drawer tabs of which a job is available, in the order of the tabs of the drawer.
export function getAvailableAIJobDrawerTabs(
  dataStore: APIDataStore,
  activeOrganization: APIOrganization | null,
): AIJobDrawerTab[] {
  return AI_JOB_DRAWER_TABS.filter((tab) =>
    JOB_COMMANDS_BY_DRAWER_TAB[tab].some((jobCommand) =>
      isJobAvailable(dataStore, jobCommand, activeOrganization),
    ),
  );
}

export function getViewDatasetUrlWithAIJob(
  dataset: { name: string; id: string },
  drawerState: LinkableAIJobDrawerState,
): string {
  return `${getViewDatasetURL(dataset)}?${AI_JOB_URL_PARAM}=${drawerState}`;
}

// Why no AI job can run on the dataset, or null if they can. The "AI Analysis" menu
// (action_bar_view.tsx) shows the reason as the tooltip of its disabled button.
export function getAIJobsUnsupportedReason(dataset: APIDataset): string | null {
  const colorLayers = getColorLayers(dataset);
  if (colorLayers.length === 0) {
    return "The dataset needs to have a color layer to start AI processing jobs.";
  }
  if (is2dDataset(dataset)) {
    return "AI Analysis is not supported for 2D datasets.";
  }
  if ((colorLayers[0]?.additionalAxes ?? []).length > 0) {
    return "AI Analysis is not supported for ND datasets.";
  }
  return null;
}

// Whether the user can start a job of the given drawer state from the "AI Analysis" menu
// (action_bar_view.tsx).
export function canRunAIJob(
  drawerState: LinkableAIJobDrawerState,
  dataset: APIDataset,
  activeUser: APIUser | null | undefined,
  activeOrganization: APIOrganization | null,
) {
  return (
    activeUser != null &&
    isUserAdminOrManager(activeUser) &&
    getAIJobsUnsupportedReason(dataset) == null &&
    getAvailableAIJobDrawerTabs(dataset.dataStore, activeOrganization).includes(drawerState)
  );
}
