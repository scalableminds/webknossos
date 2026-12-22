// @vitest-environment jsdom
import { onElementAvailable } from "libs/utils";
import type { SceneControllerType } from "viewer/controller/scene_controller";
import {
  destroySceneController,
  setSceneController,
  waitForPendingSceneControllerTeardown,
} from "viewer/controller/scene_controller_provider";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

it("cancels viewport setup even if the viewport already exists during mount", async () => {
  const panel = document.createElement("div");
  panel.id = "viewport";
  document.body.appendChild(panel);
  const setup = vi.fn();
  const cancel = onElementAvailable(panel.id, setup);
  cancel();
  await Promise.resolve();
  expect(setup).not.toHaveBeenCalled();
});

it("only attaches the active controller when a viewport appears after a mode switch", async () => {
  vi.useFakeTimers();
  const oldSetup = vi.fn();
  const newSetup = vi.fn();
  const cancel = onElementAvailable("viewport", oldSetup);
  await Promise.resolve();
  cancel();
  expect(vi.getTimerCount()).toBe(0);
  onElementAvailable("viewport", newSetup);
  await Promise.resolve();
  const panel = document.createElement("div");
  panel.id = "viewport";
  document.body.appendChild(panel);
  vi.advanceTimersToNextFrame();
  expect(oldSetup).not.toHaveBeenCalled();
  expect(newSetup).toHaveBeenCalledExactlyOnceWith(panel);
});

it("reports a failed teardown to current waiters and allows the next scene to start", async () => {
  const destroy = vi.fn().mockRejectedValue(new Error("teardown failed"));
  setSceneController({ destroy } as unknown as SceneControllerType);
  destroySceneController();
  await expect(waitForPendingSceneControllerTeardown()).rejects.toThrow("teardown failed");
  await expect(waitForPendingSceneControllerTeardown()).resolves.toBeUndefined();
});
