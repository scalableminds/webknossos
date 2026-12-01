import { Tooltip } from "antd";
import { useWkSelector } from "libs/react_hooks";
import { OrthoViews, type Viewport } from "viewer/constants";
import {
  APPLY_EXPLANATION,
  OTHER_SIDE,
  OVERLAY_COLORS,
  ROLE_NAMES,
  type Side,
} from "./helpers/layer_registration_helpers";
import {
  getLandmarkIframeLayerName,
  isLayerRegistrationFixedLandmarkIframe,
  isLayerRegistrationLandmarkIframe,
} from "./layer_registration_protocol";

// The names that registration tools like elastix and BigWarp use, for users who know them.
const TECHNICAL_ROLE_NAMES: Record<Side, string> = { fixed: "fixed", moving: "moving" };

const OVERLAY_COLOR_NAMES: Record<Side, string> = { fixed: "green", moving: "magenta" };

// otherLayerName is null unless the view shows both layers in the overlay colors.
function getTooltip(side: Side, layerName: string, otherLayerName: string | null): string {
  const role = ROLE_NAMES[side];
  const tooltip = `This view shows the ${role} ("${TECHNICAL_ROLE_NAMES[side]}") layer ${layerName}. ${APPLY_EXPLANATION}`;
  if (otherLayerName == null) {
    return tooltip;
  }
  return (
    `${tooltip} Here, ${layerName} is shown in ${OVERLAY_COLOR_NAMES[side]} and ${otherLayerName} ` +
    `in ${OVERLAY_COLOR_NAMES[OTHER_SIDE[side]]}. Matching structures look gray. To keep the ` +
    `original layer colors, switch off "Green / magenta" under "View" in the side panel.`
  );
}

function LayerName({ name, colorSide }: { name: string; colorSide: Side | null }) {
  return (
    <span className="landmark-iframe-layer-label-name">
      {colorSide != null ? (
        <span
          className="landmark-iframe-layer-label-color"
          style={{ backgroundColor: `rgb(${OVERLAY_COLORS[colorSide].join(",")})` }}
        />
      ) : null}
      {name}
    </span>
  );
}

/** Names the layer of a landmark iframe in the top left corner of its plane viewports, because
 * the views have no title of their own. A long layer name is cut off with "…", and the tooltip
 * shows the full name and what the role of the layer means. While the view shows both layers in
 * the overlay colors, the label also names the other layer and shows the color of each layer.
 * The colors of the label don't depend on the theme, because the label lies on the data.
 */
export function LandmarkIframeLayerLabel({ viewportID }: { viewportID: Viewport }) {
  const otherLayerName = useWkSelector((state) => {
    const { viewState } = state.layerRegistrationLandmarkIframe;
    return viewState?.areOverlayColorsShown ? viewState.otherLayerName : null;
  });
  if (!isLayerRegistrationLandmarkIframe() || viewportID === OrthoViews.TDView) {
    return null;
  }
  const layerName = getLandmarkIframeLayerName();
  const side: Side = isLayerRegistrationFixedLandmarkIframe() ? "fixed" : "moving";
  // Not a FastTooltip: react-tooltip only finds anchors that are added after its first scan of the
  // page through a MutationObserver, and it sometimes misses this label, which is added late.
  return (
    <Tooltip title={getTooltip(side, layerName, otherLayerName)} placement="bottomLeft">
      <div className="landmark-iframe-layer-label">
        <span className="landmark-iframe-layer-label-role">{ROLE_NAMES[side]}</span>
        <div className="landmark-iframe-layer-label-names">
          <LayerName name={layerName} colorSide={otherLayerName != null ? side : null} />
          {otherLayerName != null ? (
            <LayerName name={otherLayerName} colorSide={OTHER_SIDE[side]} />
          ) : null}
        </div>
      </div>
    </Tooltip>
  );
}
