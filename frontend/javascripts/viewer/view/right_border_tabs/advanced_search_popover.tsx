import { CheckSquareOutlined, DownOutlined, SearchOutlined, UpOutlined } from "@ant-design/icons";
import { Input, type InputRef, Popover, Space, Tooltip, Typography, theme } from "antd";
import Shortcut from "libs/shortcut_component";
import { mod } from "libs/utils";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import ButtonComponent from "viewer/view/components/button_component";

type Props<T> = {
  data: T[];
  getSearchText: (item: T) => string;
  onSelect: (item: T) => void;
  onSelectAllMatches?: (items: T[]) => void;
  isTabVisible?: boolean;
  hint?: ReactNode;
};

const SEARCH_WIDTH = 450;

function SearchHint({ children }: { children: ReactNode }) {
  const { token } = theme.useToken();
  return (
    <Typography.Text
      type="secondary"
      style={{
        display: "block",
        maxWidth: SEARCH_WIDTH,
        marginTop: token.marginXXS,
        fontSize: token.fontSizeSM,
      }}
    >
      {children}
    </Typography.Text>
  );
}

export default function AdvancedSearchPopover<T extends object>({
  data,
  getSearchText,
  onSelect,
  onSelectAllMatches,
  isTabVisible = true,
  hint,
}: Props<T>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [position, setPosition] = useState<number | null>(null);
  const [allSelected, setAllSelected] = useState(false);
  const openSearch = useCallback(() => setOpen(true), []);
  const closeSearch = useCallback(() => setOpen(false), []);

  const visible = open && isTabVisible;
  const inputRef = useRef<InputRef>(null);
  // Wait for the popover to mount before focusing. Cancel if it closes immediately.
  useEffect(() => {
    if (!visible) return;
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [visible]);
  const matches = useMemo(() => {
    if (!visible || !query) return [];
    const needle = query.toLowerCase();
    return data.filter((item) => getSearchText(item).toLowerCase().includes(needle));
  }, [visible, query, data, getSearchText]);
  // Group names are searchable, but only individual trees and segments can be selected together.
  const supportsSelectAll = onSelectAllMatches != null;
  const selectable = useMemo(
    () =>
      !supportsSelectAll
        ? []
        : matches.filter((item) => !("type" in item) || item.type !== "group"),
    [matches, supportsSelectAll],
  );

  const showAllSelected = allSelected && selectable.length >= 2;

  // A deletion can shorten the list while the popover is open.
  const current = position == null ? null : Math.min(position, matches.length - 1);
  function move(direction: 1 | -1) {
    if (!matches.length) return;
    const next =
      current == null
        ? direction === 1
          ? 0
          : matches.length - 1
        : mod(current + direction, matches.length);
    setPosition(next);
    setAllSelected(false);
    onSelect(matches[next]);
  }

  return (
    <>
      {isTabVisible && (
        <Shortcut supportInputElements keys="control + shift + f" onTrigger={openSearch} />
      )}
      <Popover
        title="Search"
        trigger="click"
        placement="left"
        open={visible}
        onOpenChange={setOpen}
        content={
          visible && (
            <>
              <Shortcut supportInputElements keys="escape" onTrigger={closeSearch} />
              <Space.Compact style={{ width: SEARCH_WIDTH }}>
                <Input
                  ref={inputRef}
                  style={{
                    flex: 1,
                    color: query && !matches.length ? "var(--ant-color-error)" : undefined,
                  }}
                  value={query}
                  placeholder="Enter your search keywords"
                  onPressEnter={(event) => move(event.shiftKey ? -1 : 1)}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setPosition(null);
                    setAllSelected(false);
                  }}
                />
                <ButtonComponent disabled>
                  {showAllSelected ? "all" : `${(current ?? -1) + 1}/${matches.length}`}
                </ButtonComponent>
                <Tooltip title="Previous (shift+enter)">
                  <ButtonComponent
                    aria-label="Previous match"
                    onClick={() => move(-1)}
                    disabled={!matches.length}
                    icon={<UpOutlined />}
                  />
                </Tooltip>
                <Tooltip title="Next (enter)">
                  <ButtonComponent
                    aria-label="Next match"
                    onClick={() => move(1)}
                    disabled={!matches.length}
                    icon={<DownOutlined />}
                  />
                </Tooltip>
                {onSelectAllMatches && (
                  <Tooltip title="Select all matches (except groups)">
                    <ButtonComponent
                      aria-label="Select all matches"
                      type={showAllSelected ? "primary" : "default"}
                      onClick={() => {
                        onSelectAllMatches(selectable);
                        setAllSelected(true);
                      }}
                      disabled={selectable.length < 2}
                      icon={<CheckSquareOutlined />}
                    />
                  </Tooltip>
                )}
              </Space.Compact>
              {hint != null && <SearchHint>{hint}</SearchHint>}
            </>
          )
        }
      >
        <ButtonComponent
          icon={<SearchOutlined />}
          title="Open search via CTRL + Shift + F"
          variant="text"
          color="default"
        />
      </Popover>
    </>
  );
}
