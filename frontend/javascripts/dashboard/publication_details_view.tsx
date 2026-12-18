import { ArrowLeftOutlined } from "@ant-design/icons";
import { getPublication } from "admin/rest_api";
import { Button, Flex, Result, Spin, theme } from "antd";
import PublicationCard from "dashboard/publication_card";
import { useApi, useWkSelector } from "libs/react_hooks";
import { Link, useParams } from "react-router";

function isNotFoundError(error: unknown): boolean {
  // The server answers with 400 if the id in the URL is malformed, e.g. because the link was truncated.
  return (
    typeof error === "object" &&
    error != null &&
    "status" in error &&
    (error.status === 404 || error.status === 400)
  );
}

function PublicationErrorView({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const isLoggedIn = useWkSelector((state) => state.activeUser != null);

  if (!isNotFoundError(error)) {
    return (
      <Result
        status="error"
        title="The publication could not be loaded"
        subTitle="The server could not be reached or responded with an error."
        extra={
          <Button type="primary" onClick={onRetry}>
            Try again
          </Button>
        }
      />
    );
  }

  return (
    <Result
      icon={<i className="drawing drawing-empty-list-public-gallery" />}
      title="Publication not found"
      subTitle="The link might be incorrect, or the publication was removed."
      extra={
        isLoggedIn ? (
          <Link to="/dashboard">
            <Button type="primary">Go to dashboard</Button>
          </Link>
        ) : (
          // Not a router link, so that webknossos.org is shown for the wkorg instance.
          <Button type="primary" href="/">
            Go to homepage
          </Button>
        )
      }
    />
  );
}

function PublicationDetailView() {
  const { id: publicationId = "" } = useParams();
  const { token } = theme.useToken();
  const isLoggedIn = useWkSelector((state) => state.activeUser != null);

  const {
    data: publication,
    error,
    isFetching,
    refetch,
  } = useApi({
    queryKey: ["publication", publicationId],
    // Errors are shown within the page.
    queryFn: () => getPublication(publicationId, { showErrorToast: false }),
    refetchOnWindowFocus: false,
  });

  // A cached publication might have been removed in the meantime.
  if (publication == null || isNotFoundError(error)) {
    return error != null && !isFetching ? (
      <PublicationErrorView error={error} onRetry={refetch} />
    ) : (
      <Flex justify="center" style={{ padding: token.paddingXL }}>
        <Spin size="large" />
      </Flex>
    );
  }

  return (
    <Flex
      vertical
      gap="small"
      style={{
        maxWidth: 1200,
        margin: "0 auto",
        padding: `${token.paddingLG}px ${token.padding}px`,
      }}
    >
      {isLoggedIn ? (
        <Link to="/dashboard">
          <Button type="link" icon={<ArrowLeftOutlined />} style={{ paddingInline: 0 }}>
            Go to dashboard
          </Button>
        </Link>
      ) : null}
      <PublicationCard publication={publication} showDetailedLink={false} defaultExpanded />
    </Flex>
  );
}

export default PublicationDetailView;
