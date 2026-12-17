import { Card, Typography, theme } from "antd";
import type React from "react";

type Props = {
  title: string;
  children: React.ReactNode;
};

/** Shared layout of the public legal pages (imprint and privacy statement). */
export function LegalPage({ title, children }: Props) {
  const { token } = theme.useToken();

  return (
    <div className="legal-page" style={{ padding: `${token.paddingXL}px ${token.padding}px` }}>
      <Card
        variant="borderless"
        style={{ maxWidth: 800, margin: "0 auto", boxShadow: token.boxShadow }}
        styles={{ body: { padding: token.paddingXL } }}
      >
        {/* Typography also styles the plain paragraphs and lists within the children. */}
        <Typography>
          <Typography.Title level={2}>{title}</Typography.Title>
          {children}
        </Typography>
      </Card>
    </div>
  );
}
