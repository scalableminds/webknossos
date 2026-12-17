import { PauseCircleFilled } from "@ant-design/icons";
import backgroundMixedCellsDrawn from "@images/backgrounds/background-mixed-cells-drawn.svg";
import { Button, Card, ConfigProvider, Result, Row, Typography } from "antd";
import useInterval from "beautiful-react-hooks/useInterval";
import { ColorWKBlue, getAntdTheme } from "theme";

// Sent by the proxy (e.g. the vite dev server) if the backend itself cannot be reached.
const UNREACHABLE_STATUS_CODES = [502, 503, 504];

// Expects an error rejected by the Request module.
function isErrorResponseOfBackend(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error != null &&
    "status" in error &&
    typeof error.status === "number" &&
    error.status >= 400 &&
    !UNREACHABLE_STATUS_CODES.includes(error.status)
  );
}

export function FailedToLoadView({ error }: { error: unknown }) {
  // In dev mode, the page reloads until the backend is up. If the backend has a compile error, each
  // reload would make Play compile again, so that the developer has to retry explicitly instead.
  const isReloadPaused = import.meta.env.DEV && isErrorResponseOfBackend(error);

  useInterval(() => {
    if (import.meta.env.DEV && !isReloadPaused) {
      window.location.reload();
    }
  }, 5000);

  return (
    <ConfigProvider theme={getAntdTheme("light")}>
      <Row
        justify="center"
        align="middle"
        style={{
          height: "100vh",
          marginTop: "calc(-1 * var(--navbar-height))",
          backgroundImage: `url("${backgroundMixedCellsDrawn}")`,
          backgroundSize: "cover",
          backgroundRepeat: "no-repeat",
          backgroundAttachment: "fixed",
          backgroundColor: ColorWKBlue,
        }}
      >
        <Card>
          {isReloadPaused ? (
            <Result
              status="warning"
              icon={<PauseCircleFilled />}
              title="Automatic reloading is paused"
              subTitle={
                <Typography.Text>
                  The server responded with an error. Please check the console output and retry once
                  the error is fixed.
                </Typography.Text>
              }
              extra={[
                <Button key="retry" type="primary" onClick={() => window.location.reload()}>
                  Retry
                </Button>,
              ]}
            />
          ) : (
            <Result
              status="error"
              title="Failed to load WEBKNOSSOS"
              subTitle={
                <Typography.Text>
                  The server might still be starting up, please try again in a few seconds or check
                  console output.
                </Typography.Text>
              }
              extra={[
                <Button key="reload" type="primary" onClick={() => window.location.reload()}>
                  Reload Page
                </Button>,
              ]}
            />
          )}
        </Card>
      </Row>
    </ConfigProvider>
  );
}
