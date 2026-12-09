import { CopyOutlined } from "@ant-design/icons";
import { Button, Image, Tooltip, Typography, theme } from "antd";
import { copyToClipboard } from "libs/clipboard";
import Markdown from "libs/markdown_adapter";
import { createContext, type ReactNode, useCallback, useContext, useRef, useState } from "react";

// Screenshots from the documentation are shown in a box of fixed height, so that the conversation
// does not jump when they finish loading. A click opens the full image.
const CHAT_IMAGE_HEIGHT = 200;
// The assistant may only show images from the documentation (the server also drops image URLs
// that are not in its prompt). Anything else, e.g. a tracking pixel, is not loaded.
const CHAT_IMAGE_ORIGIN = "https://docs.webknossos.org";

function isDocsImage(src: string): boolean {
  try {
    return new URL(src).origin === CHAT_IMAGE_ORIGIN;
  } catch {
    return false; // relative or malformed URL
  }
}

type ImagePreview = { src: string; alt?: string };
const OpenImagePreviewContext = createContext<(preview: ImagePreview) => void>(() => {});

function CodeBlock({ children }: { children: ReactNode }) {
  const preRef = useRef<HTMLPreElement>(null);
  const copy = () => {
    const code = preRef.current?.textContent;
    if (code) copyToClipboard(code.replace(/\n$/, ""), "code");
  };
  return (
    <div style={{ position: "relative" }}>
      {/* The right padding keeps the first line clear of the copy button. */}
      <pre ref={preRef} style={{ paddingRight: 36 }}>
        {children}
      </pre>
      <Tooltip title="Copy code">
        <Button
          size="small"
          type="text"
          icon={<CopyOutlined />}
          aria-label="Copy code"
          onClick={copy}
          style={{ position: "absolute", top: 4, right: 4 }}
        />
      </Tooltip>
    </div>
  );
}

/**
 * An image of an assistant reply. It is rendered with plain inline elements (instead of antd's
 * <Image>, which renders a <div>) because Markdown puts images inside paragraphs.
 */
function ChatImage({ src, alt }: { src?: string; alt?: string }) {
  const { cssVar } = theme.useToken();
  const openPreview = useContext(OpenImagePreviewContext);
  const [hasFailed, setHasFailed] = useState(false);
  // A broken image would only be noise. The server already drops unknown image URLs, but an
  // image can still be missing, e.g. while the docs site is being redeployed.
  if (!src || !isDocsImage(src) || hasFailed) return null;
  return (
    <span style={{ display: "block", margin: `${cssVar.marginXS} 0` }}>
      <button
        type="button"
        aria-label={alt ? `Enlarge image: ${alt}` : "Enlarge image"}
        onClick={(event) => {
          // An image inside a Markdown link should only open the preview, not the link as well.
          event.preventDefault();
          event.stopPropagation();
          openPreview({ src, alt });
        }}
        style={{
          display: "block",
          width: "100%",
          padding: 0,
          border: `1px solid ${cssVar.colorBorderSecondary}`,
          borderRadius: cssVar.borderRadius,
          background: cssVar.colorFillQuaternary,
          overflow: "hidden",
          cursor: "zoom-in",
        }}
      >
        <img
          src={src}
          alt={alt ?? ""}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setHasFailed(true)}
          style={{
            display: "block",
            width: "100%",
            height: CHAT_IMAGE_HEIGHT,
            // Shrinks large screenshots, but does not blow up small ones (e.g. tool icons).
            objectFit: "scale-down",
          }}
        />
      </button>
      {alt && (
        <Typography.Text
          type="secondary"
          style={{ display: "block", marginTop: cssVar.marginXXS, fontSize: cssVar.fontSizeSM }}
        >
          {alt}
        </Typography.Text>
      )}
    </span>
  );
}

const CHAT_MARKDOWN_COMPONENTS = {
  h1: ({ children }: { children: ReactNode }) => (
    <Typography.Title level={1} style={{ fontSize: 15, margin: "16px 0" }}>
      {children}
    </Typography.Title>
  ),
  h2: ({ children }: { children: ReactNode }) => (
    <Typography.Title level={2} style={{ fontSize: 14, margin: "12px 0" }}>
      {children}
    </Typography.Title>
  ),
  h3: ({ children }: { children: ReactNode }) => (
    <Typography.Title level={3} style={{ fontSize: 13, margin: "8px 0" }}>
      {children}
    </Typography.Title>
  ),
  h4: ({ children }: { children: ReactNode }) => (
    <Typography.Title level={4} style={{ fontSize: 13, margin: "6px 0" }}>
      {children}
    </Typography.Title>
  ),
  h5: ({ children }: { children: ReactNode }) => (
    <Typography.Title level={5} style={{ fontSize: 13, margin: "4px 0" }}>
      {children}
    </Typography.Title>
  ),
  hr: () => <hr style={{ margin: "10px 0" }} />,
  pre: ({ children }: { children: ReactNode }) => <CodeBlock>{children}</CodeBlock>,
  img: ({ src, alt }: { src?: string; alt?: string }) => <ChatImage src={src} alt={alt} />,
};

export function HelpChatMarkdown({ text }: { text: string }) {
  // The last opened image stays mounted after closing, so that the preview can animate out.
  const [preview, setPreview] = useState<ImagePreview | null>(null);
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  // Stable, so that opening the preview does not re-render every image of the reply.
  const openPreview = useCallback((image: ImagePreview) => {
    setPreview(image);
    setIsPreviewOpen(true);
  }, []);
  // The Typography container styles the lists, inline code, keys and code blocks of the reply.
  return (
    <OpenImagePreviewContext.Provider value={openPreview}>
      <Typography>
        <Markdown components={CHAT_MARKDOWN_COMPONENTS}>{text}</Markdown>
      </Typography>
      {preview && (
        <Image.PreviewGroup
          items={[{ ...preview, referrerPolicy: "no-referrer" }]}
          preview={{
            open: isPreviewOpen,
            onOpenChange: setIsPreviewOpen,
            // The preview takes its alt text from here, not from the item.
            alt: preview.alt,
            // A single image needs no "1 / 1" counter.
            countRender: () => null,
          }}
        />
      )}
    </OpenImagePreviewContext.Provider>
  );
}
