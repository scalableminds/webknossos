import AiJobServicesPopover from "admin/ads/ai_job_services_popover";
import { hasAiPlan } from "admin/organization/pricing_plan_utils";
import { Drawer, Tabs, theme } from "antd";
import { useWkSelector } from "libs/react_hooks";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import { useDispatch } from "react-redux";
import type { APIJobCommand } from "types/api_types";
import type { Vector3 } from "viewer/constants";
import { setAIJobDrawerStateAction } from "viewer/model/actions/ui_actions";
import GenerateBoundingBoxesModal from "viewer/view/right_border_tabs/generate_bounding_boxes_modal";
import { type AIJobDrawerTab, getAvailableAIJobDrawerTabs } from "./ai_job_url_param";
import { AiImageAlignmentJob } from "./alignment/ai_image_alignment_job";
import { AiTrainingUnavailableNotice } from "./components/ai_training_unavailable_notice";
import type { StartAiJobDrawerState } from "./constants";
import { GenerateBBModalContext, type GenerateBBModalState } from "./generate_BB_modal_context";
import { AiImageSegmentationJob } from "./run_ai_model/ai_image_segmentation_job";
import { AiModelTrainingJob } from "./train_ai_model/ai_training_job";

export const AiJobsDrawer = ({ isOpen }: { isOpen: boolean }) => {
  const dispatch = useDispatch();
  const orgaHasAiPlan = useWkSelector((state) => hasAiPlan(state.activeOrganization));
  const activeUser = useWkSelector((state) => state.activeUser);
  const isSuperUser = activeUser?.isSuperUser ?? false;
  const { token } = theme.useToken();

  const ai_job_drawer_state = useWkSelector((state) => state.uiInformation.aIJobDrawerState);
  const dataStore = useWkSelector((state) => state.dataset.dataStore);
  const activeOrganization = useWkSelector((state) => state.activeOrganization);
  const availableTabs = useMemo(
    () => getAvailableAIJobDrawerTabs(dataStore, activeOrganization),
    [dataStore, activeOrganization],
  );
  const canTrainModels = isSuperUser || orgaHasAiPlan;

  const [generateBBModalState, setGenerateBBModalState] = useState<GenerateBBModalState>({
    isOpen: false,
    magnification: null,
    jobType: null,
  });

  const openGenerateBBModal = useCallback(
    (magnification: Vector3 | null, jobType: APIJobCommand | null) => {
      dispatch(setAIJobDrawerStateAction("invisible"));
      setGenerateBBModalState({ isOpen: true, magnification, jobType });
    },
    [dispatch],
  );

  const handleChange = useCallback(
    (key: string) => {
      dispatch(setAIJobDrawerStateAction(key as StartAiJobDrawerState));
    },
    [dispatch],
  );

  const handleClose = useCallback(() => {
    dispatch(setAIJobDrawerStateAction("invisible"));
  }, [dispatch]);

  const allItems: Array<{ label: string; key: AIJobDrawerTab; children: ReactNode }> = [
    {
      label: "Run Segmentation Model",
      key: "open_ai_inference",
      children: <AiImageSegmentationJob />,
    },
    {
      label: "Train Segmentation Model",
      key: "open_ai_training",
      children: canTrainModels ? <AiModelTrainingJob /> : <AiTrainingUnavailableNotice />,
    },
    {
      label: "Image Alignment",
      key: "open_ai_alignment",
      children: <AiImageAlignmentJob />,
    },
  ];
  // Only offer the tabs whose jobs a worker supports, e.g. a worker that only runs alignments
  // offers neither inference nor training.
  const items = allItems.filter((item) => availableTabs.includes(item.key));

  const activeKey =
    ai_job_drawer_state !== "invisible" && availableTabs.includes(ai_job_drawer_state)
      ? ai_job_drawer_state
      : availableTabs[0];

  const generateBBModalContextValue = useMemo(
    () => ({ openGenerateBBModal }),
    [openGenerateBBModal],
  );

  return (
    <GenerateBBModalContext.Provider value={generateBBModalContextValue}>
      <Drawer
        title="Run a WEBKNOSSOS AI Job"
        placement="right"
        size={1200}
        open={isOpen}
        onClose={handleClose}
        destroyOnHidden
        styles={{
          body: {
            background: token.colorBgLayout,
            padding: 24,
          },
        }}
      >
        <Tabs
          activeKey={activeKey}
          items={items}
          onChange={handleChange}
          tabBarExtraContent={<AiJobServicesPopover />}
        />
      </Drawer>
      {generateBBModalState.isOpen && (
        <GenerateBoundingBoxesModal
          isOpen={generateBBModalState.isOpen}
          onClose={() => setGenerateBBModalState((prev) => ({ ...prev, isOpen: false }))}
          magnification={generateBBModalState.magnification}
          jobType={generateBBModalState.jobType}
        />
      )}
    </GenerateBBModalContext.Provider>
  );
};
