import { Button, Typography, theme } from "antd";
import { useDevicePixelRatio, useWkSelector } from "libs/react_hooks";
import throttle from "lodash-es/throttle";
import { useEffect, useRef, useState } from "react";
import { useDispatch } from "react-redux";
import { setActiveNodeAction } from "viewer/model/actions/skeletontracing_actions";
import { drawTree, getIdFromPos, type NodeListItem } from "./abstract_tree_renderer";

export default function AbstractTreeTab() {
  const [isVisible, setIsVisible] = useState(false);
  return (
    <div className="flex-center">
      {isVisible ? (
        <AbstractTreeCanvas />
      ) : (
        <>
          <Button type="primary" onClick={() => setIsVisible(true)}>
            Show Abstract Tree
          </Button>
          <Typography.Text type="secondary" style={{ marginTop: 6 }}>
            This may be slow for very large tracings.
          </Typography.Text>
        </>
      )}
    </div>
  );
}

function AbstractTreeCanvas() {
  const activeTree = useWkSelector((state) => {
    const { activeTreeId } = state.localSkeletonState;
    return activeTreeId != null ? state.annotation.skeleton?.trees.getNullable(activeTreeId) : null;
  });
  const activeNodeId = useWkSelector((state) => state.annotation.skeleton?.activeNodeId);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const nodes = useRef<NodeListItem[]>([]);
  const dispatch = useDispatch();
  const pixelRatio = useDevicePixelRatio();
  const [size, setSize] = useState<DOMRectReadOnly | null>(null);
  const {
    token: { colorText: foreground, colorError: comment },
  } = theme.useToken();

  // Keep one throttle across renders and pass the latest drawing work to it.
  const [scheduleDraw] = useState(() => throttle((draw: () => void) => draw(), 1000));
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(([entry]) => setSize(entry.contentRect));
    observer.observe(canvas);
    return () => {
      observer.disconnect();
      scheduleDraw.cancel();
    };
  }, [scheduleDraw]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !size) return;
    scheduleDraw(() => {
      nodes.current = drawTree(
        canvas,
        activeTree,
        activeNodeId,
        { foreground, comment },
        pixelRatio,
        size,
      );
    });
  }, [activeTree, activeNodeId, foreground, comment, pixelRatio, scheduleDraw, size]);

  return (
    <canvas
      id="abstract-tree-canvas"
      ref={canvasRef}
      onClick={({ nativeEvent: { offsetX, offsetY } }) => {
        const id = getIdFromPos(offsetX, offsetY, nodes.current);
        if (id != null) dispatch(setActiveNodeAction(id));
      }}
    />
  );
}
