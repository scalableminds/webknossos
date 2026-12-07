import { ConfigProvider, Layout } from "antd";
import app from "app";
import ErrorHandling from "libs/error_handling";
import Request from "libs/request";
import Toast from "libs/toast";
import window, { document, location } from "libs/window";
import { type RouteComponentProps, withRouter } from "libs/with_router_hoc";
import debounce from "lodash-es/debounce";
import messages from "messages";
import { Fragment, PureComponent } from "react";
import { connect } from "react-redux";
import type { Dispatch } from "redux";
import { getActiveTheme, getActiveThemeVariant, getNavAndStatusBarTheme } from "theme";
import type { APICompoundType } from "types/api_types";
import CrossOriginApi from "viewer/api/cross_origin_api";
import Constants, { type Vector3 } from "viewer/constants";
import type { ControllerStatus } from "viewer/controller";
import WebKnossosController from "viewer/controller";
import { applyState } from "viewer/controller/apply_url_state";
import MergerModeController from "viewer/controller/merger_mode_controller";
import { destroySceneController } from "viewer/controller/scene_controller_provider";
import UrlManager from "viewer/controller/url_manager";
import { mayEditAnnotation } from "viewer/model/accessors/annotation_accessor";
import { is2dDataset } from "viewer/model/accessors/dataset_accessor";
import { getPosition, getRotationInDegrees } from "viewer/model/accessors/flycam_accessor";
import { AnnotationTool, MeasurementTools } from "viewer/model/accessors/tool_accessor";
import { cancelSagaAction, resetStoreAction } from "viewer/model/actions/actions";
import { updateUserSettingAction } from "viewer/model/actions/settings_actions";
import { GlobalMeshChunkProvider } from "viewer/model/sagas/meshes/mesh_chunk_provider";
import rootSaga from "viewer/model/sagas/root_saga";
import { closeSaveErrorToasts } from "viewer/model/sagas/saving/save_queue_draining_saga";
import { Model, Store } from "viewer/singletons";
import { startSaga, type Theme, type TraceOrViewCommand, type WebknossosState } from "viewer/store";
import ActionBarView from "viewer/view/action_bar_view";
import { AiJobsDrawer } from "viewer/view/ai_jobs/ai_jobs_drawer";
import { CommandPaletteViewerCommands } from "viewer/view/components/command_palette_viewer_commands";
import WkContextMenu from "viewer/view/context_menu/wk_context_menu";
import DistanceMeasurementTooltip from "viewer/view/distance_measurement_tooltip";
import {
  initializeInputCatcherSizes,
  recalculateInputCatcherSizes,
} from "viewer/view/input_catcher";
import {
  getLastActiveLayout,
  getLayoutConfig,
  LayoutEvents,
  layoutEmitter,
  setActiveLayout,
  storeLayoutConfig,
} from "viewer/view/layouting/layout_persistence";
import { RenderToPortal } from "viewer/view/layouting/portal_utils";
import NmlUploadZoneContainer, {
  type NmlImportOptions,
} from "viewer/view/nml_upload/nml_upload_zone_container";
import WelcomeToast from "viewer/view/novel_user_experiences/welcome_toast";
import { importTracingFiles } from "viewer/view/right_border_tabs/skeleton_tab/import_tracing_files";
import TracingView from "viewer/view/tracing_view";
import VersionView from "viewer/view/version_restore_view/version_view";
import { getViewerCapabilities } from "viewer/viewer_capabilities";
import TabTitle from "../components/tab_title_component";
import VoxelValueTooltip from "../voxel_pipette_tooltip";
import { determineLayout } from "./default_layout_configs";
import FlexLayoutWrapper from "./flex_layout_wrapper";
import { FloatingMobileControls } from "./floating_mobile_controls";

const { Sider } = Layout;

type OwnProps = {
  initialMaybeCompoundType: APICompoundType | null;
  initialCommandType: TraceOrViewCommand;
  UITheme: Theme;
};
type StateProps = ReturnType<typeof mapStateToProps>;
type DispatchProps = {
  setAutoSaveLayouts: (arg0: boolean) => void;
};
type PropsWithRouter = OwnProps & StateProps & DispatchProps & RouteComponentProps;
type State = {
  activeLayoutName: string;
  hasError: boolean;
  status: ControllerStatus;
  model: Record<string, any>;
  showFloatingMobileButtons: boolean;
};
const canvasAndLayoutContainerID = "canvasAndLayoutContainer";

class TracingLayoutView extends PureComponent<PropsWithRouter, State> {
  lastTouchTimeStamp: number | null = null;

  static getDerivedStateFromError() {
    // DO NOT set hasError back to false EVER as this will trigger a remount of the Controller
    // with unforeseeable consequences
    return {
      hasError: true,
    };
  }

  constructor(props: PropsWithRouter) {
    super(props);
    const layoutType = determineLayout(
      this.props.initialCommandType.type,
      this.props.viewMode,
      this.props.is2d,
    );
    const lastActiveLayoutName = getLastActiveLayout(layoutType);
    const layout = getLayoutConfig(layoutType, lastActiveLayoutName);
    this.state = {
      activeLayoutName: lastActiveLayoutName,
      hasError: false,
      status: "loading",
      model: layout,
      showFloatingMobileButtons: false,
    };
  }

  componentDidCatch(error: Error) {
    ErrorHandling.notify(error);
    Toast.error(messages["react.rendering_error"]);
  }

  componentDidMount() {
    startSaga(rootSaga);
    document.addEventListener("paste", this.onPaste);
  }

  componentWillUnmount() {
    document.removeEventListener("paste", this.onPaste);
    UrlManager.stopUrlUpdater();
    Model.reset();
    destroySceneController();
    GlobalMeshChunkProvider.clear();
    Store.dispatch(resetStoreAction());
    Store.dispatch(cancelSagaAction());
    closeSaveErrorToasts();

    const { activeUser } = Store.getState();
    if (activeUser?.isSuperUser) {
      // For super users, we don't enforce a page reload.
      // They'll act as a guinea pig for this performance
      // improvement for now.
      window.measuredTimeToFirstRender = false;
      return;
    }

    // Enforce a reload to absolutely ensure a clean slate.

    // Replace entire document with loading message
    if (document.body != null) {
      const mainContainer = document.getElementById("main-container");
      if (mainContainer) {
        document.body.removeChild(mainContainer);
      }
    }
    window.removeEventListener("resize", this.debouncedOnLayoutChange);
    window.removeEventListener("touchstart", this.handleTouch);
    window.removeEventListener("mouseover", this.handleMouseOver);

    const refreshMessageContainer = document.createElement("div");
    refreshMessageContainer.style.display = "grid";
    // @ts-expect-error
    refreshMessageContainer.style["place-items"] = "center";
    refreshMessageContainer.style.height = "75vh";

    const refreshMessage = document.createElement("div");
    refreshMessage.innerHTML = "Reloading WEBKNOSSOS...";
    refreshMessageContainer.appendChild(refreshMessage);

    if (document.body != null) {
      document.body.appendChild(refreshMessageContainer);
    }
    // Do a complete page refresh to make sure all tracing data is garbage
    // collected and all events are canceled, etc.
    location.reload();
  }

  setControllerStatus = (newStatus: ControllerStatus) => {
    this.setState({
      status: newStatus,
    });
    if (newStatus !== "loaded") {
      return;
    }
    // After the data is loaded recalculate the layout type and the active layout.
    const { initialCommandType, viewMode, is2d } = this.props;
    const layoutType = determineLayout(initialCommandType.type, viewMode, is2d);
    const lastActiveLayoutName = getLastActiveLayout(layoutType);
    const layout = getLayoutConfig(layoutType, lastActiveLayoutName);
    this.setState({
      activeLayoutName: lastActiveLayoutName,
      model: layout,
    });
    initializeInputCatcherSizes();
    window.addEventListener("resize", this.debouncedOnLayoutChange);
    window.addEventListener("touchstart", this.handleTouch);
    window.addEventListener("mouseover", this.handleMouseOver, false);

    if (window.screen.width <= 1080) {
      // Simply assume mobile.
      const { left, right } = Store.getState().uiInformation.borderOpenStatus;
      if (left) {
        layoutEmitter.emit(LayoutEvents.toggleBorder, "left");
      }
      if (right) {
        layoutEmitter.emit(LayoutEvents.toggleBorder, "right");
      }
      // Immediately show mobile buttons
      this.handleTouch();
    }
  };

  handleTouch = () => {
    this.lastTouchTimeStamp = Date.now();
    this.setState({ showFloatingMobileButtons: true });
  };

  handleMouseOver = () => {
    if (this.lastTouchTimeStamp && Date.now() - this.lastTouchTimeStamp < 1000) {
      // Ignore mouse move events when they are shortly after touch events because the browser
      // emulates these events when touch is used.
      // Also ignore the event when touch was never used, because then the mobile buttons
      // were never shown, anyway.
      return;
    }

    this.setState({ showFloatingMobileButtons: false });
    this.lastTouchTimeStamp = null;
  };

  onLayoutChange = (model?: Record<string, any>, layoutName?: string) => {
    recalculateInputCatcherSizes();
    app.vent.emit("rerender");

    if (model != null) {
      this.setState({ model }, () => {
        if (this.props.autoSaveLayouts) {
          this.saveCurrentLayout(layoutName);
        }
      });
    }
  };

  debouncedOnLayoutChange = debounce(() => this.onLayoutChange(), Constants.RESIZE_THROTTLE_TIME);

  saveCurrentLayout = (layoutName?: string) => {
    const layoutKey = determineLayout(
      this.props.initialCommandType.type,
      this.props.viewMode,
      this.props.is2d,
    );
    storeLayoutConfig(this.state.model, layoutKey, layoutName || this.state.activeLayoutName);
  };

  getTabTitle = () => {
    const getDescriptors = () => {
      switch (this.state.status) {
        case "loading":
          return ["Loading"];

        case "failedLoading":
          return ["Error"];

        default:
          return [this.props.displayName, this.props.organization];
      }
    };

    const titleArray: Array<string> = [...getDescriptors(), "WEBKNOSSOS"];
    return titleArray.filter((elem) => elem).join(" | ");
  };

  // @ts-expect-error ts-migrate(7006) FIXME: Parameter 'layoutKey' implicitly has an 'any' type... Remove this comment to see the full error message
  getLayoutNamesFromCurrentView = (layoutKey): Array<string> =>
    this.props.storedLayouts[layoutKey] ? Object.keys(this.props.storedLayouts[layoutKey]) : [];

  onPaste = (event: ClipboardEvent) => {
    const target = event.target as HTMLElement;

    // Check if the target is an editable input or textarea
    const isFormField =
      target?.tagName === "INPUT" || target?.tagName === "TEXTAREA" || target?.isContentEditable;

    if (isFormField) {
      // Let the browser handle the paste normally
      return;
    }

    // Otherwise, prevent default and handle paste
    event.preventDefault();

    const pastedText = event.clipboardData?.getData("text");

    if (!pastedText) {
      return;
    }

    const hashPos = pastedText.indexOf("#");
    if (hashPos > -1) {
      UrlManager.updateToHash(pastedText.slice(hashPos + 1));
    } else {
      const numbers = pastedText.split(",").map(Number);
      if (numbers.length === 3 && !numbers.some(Number.isNaN)) {
        applyState({ position: numbers as Vector3 });
      }
    }
  };

  render() {
    if (this.state.hasError) {
      return (
        <div
          style={{
            marginTop: 50,
            textAlign: "center",
          }}
        >
          {messages["react.rendering_error"]}
        </div>
      );
    }

    const { status, activeLayoutName } = this.state;
    if (!getViewerCapabilities().hasScene) {
      // Loads the annotation and offers the cross-origin API, but shows no UI.
      return (
        <Fragment>
          <WebKnossosController
            initialMaybeCompoundType={this.props.initialMaybeCompoundType}
            initialCommandType={this.props.initialCommandType}
            controllerStatus={status}
            setControllerStatus={this.setControllerStatus}
          />
          <CrossOriginApi />
        </Fragment>
      );
    }
    const layoutType = determineLayout(
      this.props.initialCommandType.type,
      this.props.viewMode,
      this.props.is2d,
    );
    const currentLayoutNames = this.getLayoutNamesFromCurrentView(layoutType);
    const { isUpdateTracingAllowed } = this.props;

    const createNewTracing = async (
      files: Array<File>,
      { createGroupForEachFile }: NmlImportOptions,
    ): Promise<void> => {
      const { flycam } = Store.getState();
      const response = await Request.sendMultipartFormReceiveJSON("/api/annotations/upload", {
        data: {
          nmlFile: files,
          createGroupForEachFile,
          datasetId: this.props.datasetId,
          fallbackEditPosition: getPosition(flycam).map(Math.round).join(","),
          fallbackEditRotation: getRotationInDegrees(flycam).join(","),
          fallbackZoomLevel: flycam.zoomStep,
        },
      });
      // E.g., volume layers whose data ZIP was not part of the upload.
      for (const warning of response.warnings ?? []) {
        Toast.warning(warning, { sticky: true });
      }
      this.props.navigate(`/annotations/${response.annotation.typ}/${response.annotation.id}`);
    };

    return (
      <Fragment>
        {this.state.showFloatingMobileButtons && <FloatingMobileControls />}

        {status === "loaded" && <WkContextMenu />}

        <NmlUploadZoneContainer
          onImport={isUpdateTracingAllowed ? importTracingFiles : createNewTracing}
          isUpdateAllowed={isUpdateTracingAllowed}
        >
          <TabTitle title={this.getTabTitle()} />
          <WebKnossosController
            initialMaybeCompoundType={this.props.initialMaybeCompoundType}
            initialCommandType={this.props.initialCommandType}
            controllerStatus={status}
            setControllerStatus={this.setControllerStatus}
          />
          <CrossOriginApi />
          <CommandPaletteViewerCommands />
          <Layout className="tracing-layout">
            <RenderToPortal portalId="navbarTracingSlot">
              <ConfigProvider theme={getNavAndStatusBarTheme(this.props.themeVariant)}>
                {status === "loaded" ? (
                  <div
                    style={{
                      flex: "0 1 auto",
                      zIndex: 210,
                      display: "flex",
                    }}
                  >
                    <ActionBarView
                      layoutProps={{
                        storedLayoutNamesForView: currentLayoutNames,
                        activeLayout: activeLayoutName,
                        layoutKey: layoutType,
                        setCurrentLayout: (layoutName) => {
                          this.setState({
                            activeLayoutName: layoutName,
                          });
                          setActiveLayout(layoutType, layoutName);
                        },
                        saveCurrentLayout: this.saveCurrentLayout,
                        setAutoSaveLayouts: this.props.setAutoSaveLayouts,
                        autoSaveLayouts: this.props.autoSaveLayouts,
                      }}
                    />
                  </div>
                ) : null}
              </ConfigProvider>
            </RenderToPortal>
            <Layout
              style={{
                display: "flex",
              }}
            >
              <MergerModeController />
              <div
                id={canvasAndLayoutContainerID}
                style={{
                  width: "100%",
                  height: "100%",
                }}
              >
                {status === "loaded" && this.props.activeTool === AnnotationTool.VOXEL_PIPETTE && (
                  <VoxelValueTooltip />
                )}
                {status === "loaded" && MeasurementTools.includes(this.props.activeTool) && (
                  <DistanceMeasurementTooltip />
                )}
                {status !== "failedLoading" && <TracingView />}
                {status === "loaded" ? (
                  <Fragment>
                    <FlexLayoutWrapper
                      onLayoutChange={this.onLayoutChange}
                      layoutKey={layoutType}
                      layoutName={activeLayoutName}
                    />
                    <WelcomeToast />
                  </Fragment>
                ) : null}
              </div>
              <AiJobsDrawer isOpen={this.props.aiJobDrawerState !== "invisible"} />

              {this.props.showVersionRestore ? (
                <Sider id="version-restore-sider" width={400} theme={this.props.UITheme}>
                  <VersionView />
                </Sider>
              ) : null}
            </Layout>
          </Layout>
        </NmlUploadZoneContainer>
      </Fragment>
    );
  }
}

const mapDispatchToProps = (dispatch: Dispatch<any>) => ({
  setAutoSaveLayouts(value: boolean) {
    dispatch(updateUserSettingAction("autoSaveLayouts", value));
  },
});

function mapStateToProps(state: WebknossosState) {
  return {
    viewMode: state.temporaryConfiguration.viewMode,
    autoSaveLayouts: state.userConfiguration.autoSaveLayouts,
    isUpdateTracingAllowed: mayEditAnnotation(state),
    showVersionRestore: state.uiInformation.showVersionRestore,
    storedLayouts: state.uiInformation.storedLayouts,
    datasetId: state.dataset.id,
    is2d: is2dDataset(state.dataset),
    displayName: state.annotation.name ? state.annotation.name : state.dataset.name,
    organization: state.dataset.owningOrganization,
    activeTool: state.uiInformation.activeTool,
    additionalCoordinates: state.flycam.additionalCoordinates,
    UITheme: getActiveTheme(state),
    themeVariant: getActiveThemeVariant(state),
    aiJobDrawerState: state.uiInformation.aIJobDrawerState,
  };
}

const connector = connect(mapStateToProps, mapDispatchToProps);
export default connector(withRouter(TracingLayoutView));
