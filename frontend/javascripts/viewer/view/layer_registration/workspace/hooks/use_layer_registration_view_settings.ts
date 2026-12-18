import Toast from "libs/toast";
import UserLocalStorage from "libs/user_local_storage";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { APIDataset } from "types/api_types";
import { Identity4x4 } from "viewer/constants";
import {
  getOverlayLayerColors,
  type LayerNames,
  OTHER_SIDE,
  SIDES,
  type Side,
} from "../../helpers/layer_registration_helpers";
import type { InactivePairs } from "../../helpers/layer_registration_moving_layers";
import type { TransformEstimation } from "../../helpers/layer_registration_transform_estimation";
import type { LayerRegistrationViewState } from "../../layer_registration_protocol";
import type { SendMessage } from "../layer_registration_iframe_bridge";

// The color overlay is a preference of the user. It is stored so that it survives switching the
// moving layer (which remounts the workspace) and reloading the page.
const COLOR_OVERLAY_STORAGE_KEY = "isLayerRegistrationColorOverlayEnabled";

// What the landmark iframes show besides their own layer. The panel footer and the toolbars of the
// landmark iframes offer the same switches.
export type ViewSettings = {
  // Whether a landmark iframe also shows the layer of the other landmark iframe. Each landmark
  // iframe initially shows only its own layer (see applyLayerRegistrationLandmarkIframeSettings).
  isOtherLayerVisible: Record<Side, boolean>;
  // Whether a landmark iframe shows the other layer transformed onto its own layer or
  // untransformed.
  isTransformShown: Record<Side, boolean>;
  // False if the layers can't be colored, see getOverlayLayerColors.
  canColorOverlay: boolean;
  isColorOverlayEnabled: boolean;
  toggleOtherLayer: (side: Side) => void;
  // The transform only moves the other layer, so showing it also shows that layer.
  toggleTransform: (side: Side) => void;
  setIsColorOverlayEnabled: (isEnabled: boolean) => void;
};

/** Holds the view settings of the two landmark iframes and sends them to the landmark iframes,
 * together with the transforms that the landmark iframes apply to the other layers.
 */
export function useViewSettings({
  dataset,
  layerNames,
  sendMessage,
  estimation,
  inactivePairs,
  isLandmarkPanelOpen,
}: {
  dataset: APIDataset;
  layerNames: LayerNames;
  sendMessage: SendMessage;
  // The transform estimation of the active moving layer.
  estimation: TransformEstimation;
  inactivePairs: InactivePairs;
  // Sent to the landmark iframes, too, because the moving iframe has the button that toggles the
  // panel.
  isLandmarkPanelOpen: boolean;
}): ViewSettings {
  const [isOtherLayerVisible, setIsOtherLayerVisible] = useState<Record<Side, boolean>>({
    fixed: false,
    moving: false,
  });
  const [isTransformShown, setIsTransformShown] = useState<Record<Side, boolean>>({
    fixed: true,
    moving: true,
  });
  // Enabled by default, because two grayscale layers can hardly be told apart without colors.
  const [isColorOverlayEnabled, setIsColorOverlayEnabledState] = useState(
    () => UserLocalStorage.getItem(COLOR_OVERLAY_STORAGE_KEY) !== "false",
  );
  // Whether the landmark iframes showed the other layer for a transform yet, see the effect below.
  const hasShownTransformRef = useRef(false);
  // The effects below depend on the names, not on the object, which is created anew on every
  // render.
  const { fixed: fixedLayerName, moving: movingLayerName } = layerNames;
  const overlayColors = useMemo(
    () => getOverlayLayerColors(dataset, { fixed: fixedLayerName, moving: movingLayerName }),
    [dataset, fixedLayerName, movingLayerName],
  );
  const canColorOverlay = overlayColors != null;
  const movingToFixedTransform =
    "errorMessage" in estimation ? null : estimation.movingToFixedTransform;
  const isTransformAvailable = movingToFixedTransform != null;

  // Shows the moving layer transformed in the fixed iframe and the fixed layer transformed
  // (inversely) in the moving iframe, in each landmark iframe only if the transform is shown there.
  useEffect(() => {
    const otherLayerNames = { fixed: movingLayerName, moving: fixedLayerName };
    const matrices = {
      fixed: movingToFixedTransform?.affineMatrix,
      moving: movingToFixedTransform?.affineMatrixInv,
    };
    for (const side of SIDES) {
      const matrix = isTransformShown[side] ? matrices[side] : null;
      sendMessage(side, "setAffineLayerTransforms", otherLayerNames[side], matrix ?? Identity4x4);
    }
  }, [sendMessage, fixedLayerName, movingLayerName, movingToFixedTransform, isTransformShown]);

  // The fixed iframe also gets the transforms of the inactive moving layers. They are
  // hidden there, but the user can show them in the layer settings to see all layers transformed.
  useEffect(() => {
    for (const [layerName, pair] of inactivePairs ?? []) {
      const { estimation: layerEstimation } = pair.estimate;
      const matrix =
        "errorMessage" in layerEstimation
          ? null
          : layerEstimation.movingToFixedTransform.affineMatrix;
      sendMessage("fixed", "setAffineLayerTransforms", layerName, matrix ?? Identity4x4);
    }
  }, [sendMessage, inactivePairs]);

  // The landmark iframes show this state in their toolbars and navbars.
  useEffect(() => {
    for (const side of SIDES) {
      const viewState: LayerRegistrationViewState = {
        otherLayerName: side === "fixed" ? movingLayerName : fixedLayerName,
        isOtherLayerVisible: isOtherLayerVisible[side],
        isTransformShown: isTransformShown[side],
        isTransformAvailable,
        // The same condition as in the effect that sends the overlay colors below.
        areOverlayColorsShown:
          canColorOverlay && isColorOverlayEnabled && isOtherLayerVisible[side],
        isLandmarkPanelOpen,
      };
      sendMessage(side, "setLayerRegistrationViewState", viewState);
    }
  }, [
    sendMessage,
    fixedLayerName,
    movingLayerName,
    isOtherLayerVisible,
    isTransformShown,
    isTransformAvailable,
    canColorOverlay,
    isColorOverlayEnabled,
    isLandmarkPanelOpen,
  ]);

  // While a landmark iframe shows both layers and the color overlay is enabled, the layers are
  // colored so that mismatches stand out. Otherwise, the landmark iframes keep the original colors.
  useEffect(() => {
    if (overlayColors == null) {
      return;
    }
    for (const side of SIDES) {
      const colors = isColorOverlayEnabled && isOtherLayerVisible[side] ? overlayColors : null;
      sendMessage(side, "setOverlayLayerColors", colors);
    }
  }, [sendMessage, overlayColors, isColorOverlayEnabled, isOtherLayerVisible]);

  const setIsColorOverlayEnabled = (isEnabled: boolean) => {
    setIsColorOverlayEnabledState(isEnabled);
    UserLocalStorage.setItem(COLOR_OVERLAY_STORAGE_KEY, String(isEnabled));
  };

  const setOtherLayerVisibility = (side: Side, isVisible: boolean) => {
    setIsOtherLayerVisible((previous) => ({ ...previous, [side]: isVisible }));
    sendMessage(side, "setLayerVisibility", layerNames[OTHER_SIDE[side]], isVisible);
  };

  // The first transform (e.g. right after loading) shows the other layer in both landmark iframes,
  // so that the user sees the result. Afterwards, the visibility is left to the user.
  const showOtherLayersForFirstTransform = useEffectEvent(() => {
    if (!hasShownTransformRef.current) {
      hasShownTransformRef.current = true;
      for (const side of SIDES) {
        setOtherLayerVisibility(side, true);
      }
    }
  });
  useEffect(() => {
    if (isTransformAvailable) {
      showOtherLayersForFirstTransform();
    }
  }, [isTransformAvailable]);

  const toggleTransform = (side: Side) => {
    if ("errorMessage" in estimation) {
      Toast.info(estimation.errorMessage);
      return;
    }
    const isShown = !isTransformShown[side];
    setIsTransformShown((previous) => ({ ...previous, [side]: isShown }));
    if (isShown && !isOtherLayerVisible[side]) {
      setOtherLayerVisibility(side, true);
    }
  };

  return {
    isOtherLayerVisible,
    isTransformShown,
    canColorOverlay,
    isColorOverlayEnabled,
    toggleOtherLayer: (side) => setOtherLayerVisibility(side, !isOtherLayerVisible[side]),
    toggleTransform,
    setIsColorOverlayEnabled,
  };
}
