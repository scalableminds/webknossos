import { setupWebknossosForTesting, type WebknossosTestContext } from "test/helpers/apiHelpers";
import { makeTranslationMatrix } from "viewer/model/accessors/dataset_layer_transformation_accessor";
import { hasRootSagaCrashed } from "viewer/model/sagas/root_saga";
import Store from "viewer/store";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Makes the server return a stored view configuration of the dataset with the given
 * natively rendered layer, as if the user had stored it, e.g., before the transforms of the
 * dataset were removed.
 */
function mockStoredNativelyRenderedLayerName(context: WebknossosTestContext, layerName: string) {
  vi.mocked(context.mocks.Request.sendJSONReceiveJSON).mockImplementation(async (url: string) =>
    url.startsWith("/api/datasetConfigurations/") ? { nativelyRenderedLayerName: layerName } : {},
  );
}

describe("Initializing the natively rendered layer", () => {
  afterEach<WebknossosTestContext>(async (context) => {
    expect(hasRootSagaCrashed()).toBe(false);
    await context.api.tracing.save();
  });

  it<WebknossosTestContext>("resets it if the dataset has no transforms", async (context) => {
    await setupWebknossosForTesting(context, "volume", (data) => {
      mockStoredNativelyRenderedLayerName(context, "color");
      return data;
    });
    expect(Store.getState().datasetConfiguration.nativelyRenderedLayerName).toBeNull();
  });

  it<WebknossosTestContext>("keeps it if the dataset has transforms", async (context) => {
    await setupWebknossosForTesting(context, "volume", (data) => {
      mockStoredNativelyRenderedLayerName(context, "color");
      const dataLayers = data.dataset.dataSource.dataLayers.map((layer) =>
        layer.name === "color"
          ? { ...layer, coordinateTransformations: [makeTranslationMatrix(10, 0, 0)] }
          : layer,
      );
      return {
        ...data,
        dataset: { ...data.dataset, dataSource: { ...data.dataset.dataSource, dataLayers } },
      };
    });
    expect(Store.getState().datasetConfiguration.nativelyRenderedLayerName).toBe("color");
  });
});
