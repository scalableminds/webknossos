import { CheckSquareOutlined, DownOutlined, UpOutlined } from "@ant-design/icons";
import { Input, type InputRef, Popover, Space, Tooltip, Typography, theme } from "antd";
import Shortcut from "libs/shortcut_component";
import { mod } from "libs/utils";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import ButtonComponent from "viewer/view/components/button_component";
import DomVisibilityObserver from "viewer/view/components/dom_visibility_observer";

type Props<S> = {
  data: S[];
  getSearchText: (item: S) => string;
  onSelect: (arg0: S) => void;
  onSelectAllMatches?: (arg0: S[]) => void;
  children: React.ReactNode;
  targetId: string;
  // Shown below the search input, e.g., to point out that only part of the items is searched.
  hint?: React.ReactNode;
};

const SEARCH_HINT_MAX_WIDTH = 450;

function SearchHint({ children }: { children: React.ReactNode }) {
  const { token } = theme.useToken();
  return (
    <Typography.Text
      type="secondary"
      style={{
        display: "block",
        maxWidth: SEARCH_HINT_MAX_WIDTH,
        marginTop: token.marginXXS,
        fontSize: token.fontSizeSM,
      }}
    >
      {children}
    </Typography.Text>
  );
}

function focusInput(input: InputRef | null) {
  if (input) setTimeout(() => input.focus(), 0);
}

export default function AdvancedSearchPopover<S extends object>({
  data,
  getSearchText,
  onSelect,
  onSelectAllMatches,
  targetId,
  children,
  hint,
}: Props<S>) {
  const [isVisible, setIsVisible] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [position, setPosition] = useState<number | null>(null);
  const [areAllMatchesSelected, setAllMatchesSelected] = useState(false);
  const openSearchPopover = useCallback(() => setIsVisible(true), []);
  const closeSearchPopover = useCallback(() => setIsVisible(false), []);

  const matches = useMemo(() => {
    const query = searchQuery.toLowerCase();
    return query ? data.filter((item) => getSearchText(item).toLowerCase().includes(query)) : [];
  }, [data, getSearchText, searchQuery]);
  const selectableMatches = matches.filter(
    (item) => !("type" in item) || (item.type !== "Group" && item.type !== "group"),
  );
  const hasNoResults = matches.length === 0;
  // Deleting items can shorten the list while the search is open.
  const currentPosition = Math.min(position ?? -1, matches.length - 1);

  function move(offset: 1 | -1) {
    if (hasNoResults) return;
    const start = position == null && offset < 0 ? 0 : currentPosition;
    const next = mod(start + offset, matches.length);
    setPosition(next);
    setAllMatchesSelected(false);
    onSelect(matches[next]);
  }

  const additionalInputStyle =
    hasNoResults && searchQuery !== ""
      ? {
          color: "var(--ant-color-error)",
        }
      : {};

  return (
    <>
      <DomVisibilityObserver targetId={targetId}>
        {(isVisibleInDom) =>
          isVisibleInDom && (
            <Shortcut supportInputElements keys="ctrl + shift + f" onTrigger={openSearchPopover} />
          )
        }
      </DomVisibilityObserver>
      <Popover
        title="Search"
        trigger="click"
        placement="left"
        classNames={{ root: "search-input-popover" }}
        open={isVisible}
        onOpenChange={setIsVisible}
        content={
          // Only render search components when the popover is visible
          // This ensures that the component is completely re-mounted when
          // the popover is opened. Thus unnecessary computations are avoided.
          isVisible && (
            <>
              <Shortcut supportInputElements keys="escape" onTrigger={closeSearchPopover} />
              <Space.Compact
                style={{
                  width: 450,
                }}
              >
                <Input
                  style={{
                    width: "calc(100% - 100px)",
                    ...additionalInputStyle,
                  }}
                  value={searchQuery}
                  placeholder="Enter your search keywords"
                  onPressEnter={(event) => move(event.shiftKey ? -1 : 1)}
                  onChange={(event) => {
                    setSearchQuery(event.target.value);
                    setPosition(null);
                    setAllMatchesSelected(false);
                  }}
                  ref={focusInput}
                  autoFocus
                />
                <ButtonComponent disabled>
                  {areAllMatchesSelected ? "all" : `${currentPosition + 1}/${matches.length}`}
                </ButtonComponent>
                <Tooltip title="Previous (shift+enter)">
                  <ButtonComponent
                    onClick={() => move(-1)}
                    disabled={hasNoResults}
                    icon={<UpOutlined />}
                  />
                </Tooltip>
                <Tooltip title="Next (enter)">
                  <ButtonComponent
                    onClick={() => move(1)}
                    disabled={hasNoResults}
                    icon={<DownOutlined />}
                  />
                </Tooltip>
                <Tooltip title="Select all matches (except groups)">
                  <ButtonComponent
                    type={areAllMatchesSelected ? "primary" : "default"}
                    onClick={() => {
                      onSelectAllMatches?.(selectableMatches);
                      setAllMatchesSelected(true);
                    }}
                    disabled={!onSelectAllMatches || selectableMatches.length < 2}
                    icon={<CheckSquareOutlined />}
                  />
                </Tooltip>
              </Space.Compact>
              {hint != null ? <SearchHint>{hint}</SearchHint> : null}
            </>
          )
        }
      >
        {children}
      </Popover>
    </>
  );
}
