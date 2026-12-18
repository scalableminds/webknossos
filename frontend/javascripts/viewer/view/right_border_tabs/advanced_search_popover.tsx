import { CheckSquareOutlined, DownOutlined, UpOutlined } from "@ant-design/icons";
import { Input, type InputRef, Popover, Space, Tooltip, Typography, theme } from "antd";
import Shortcut from "libs/shortcut_component";
import { mod } from "libs/utils";
import memoizeOne from "memoize-one";
import type React from "react";
import { Fragment, PureComponent } from "react";
import ButtonComponent from "viewer/view/components/button_component";
import DomVisibilityObserver from "viewer/view/components/dom_visibility_observer";

type Props<S> = {
  data: S[];
  searchKey: keyof S | ((item: S) => string);
  onSelect: (arg0: S) => void;
  onSelectAllMatches?: (arg0: S[]) => void;
  children: React.ReactNode;
  provideShortcut?: boolean;
  targetId: string;
  // Shown below the search input, e.g., to point out that only part of the items is searched.
  hint?: React.ReactNode;
};

type State = {
  isVisible: boolean;
  searchQuery: string;
  currentPosition: number | null | undefined;
  areAllMatchesSelected: boolean;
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

export default class AdvancedSearchPopover<S extends Record<string, any>> extends PureComponent<
  Props<S>,
  State
> {
  state: State = {
    isVisible: false,
    searchQuery: "",
    currentPosition: null,
    areAllMatchesSelected: false,
  };

  getAvailableOptions = memoizeOne(
    (data: S[], searchQuery: string, searchKey: Props<S>["searchKey"]): S[] => {
      const searchKeyFn =
        typeof searchKey === "string"
          ? (element: S) => element[searchKey]
          : (searchKey as (s: S) => string);
      return searchQuery !== ""
        ? data.filter(
            (datum) => searchKeyFn(datum).toLowerCase().indexOf(searchQuery.toLowerCase()) > -1,
          )
        : [];
    },
  );

  selectNextOptionWithOffset = (offset: number) => {
    const { data, searchKey } = this.props;
    const { searchQuery } = this.state;
    let { currentPosition } = this.state;
    const availableOptions = this.getAvailableOptions(data, searchQuery, searchKey);
    const numberOfAvailableOptions = availableOptions.length;

    if (numberOfAvailableOptions === 0) {
      return;
    }

    if (currentPosition == null) {
      // If there was no previous currentPosition for the current search query,
      // set currentPosition to an initial value.
      currentPosition = offset >= 0 ? -1 : numberOfAvailableOptions;
    }

    // It can happen that currentPosition > availableOptions.length if trees are deleted.
    // In that case taking the min ensures that the last available option is treated as
    // selected and then the offset is added.
    currentPosition = Math.min(currentPosition, numberOfAvailableOptions - 1);
    currentPosition = mod(currentPosition + offset, numberOfAvailableOptions);
    this.setState({
      currentPosition,
      areAllMatchesSelected: false,
    });
    this.props.onSelect(availableOptions[currentPosition]);
  };

  selectNextOption = () => {
    this.selectNextOptionWithOffset(1);
  };

  selectPreviousOption = () => {
    this.selectNextOptionWithOffset(-1);
  };

  openSearchPopover = () => {
    this.setState({
      isVisible: true,
    });
  };

  closeSearchPopover = () => {
    this.setState({
      isVisible: false,
    });
  };

  autoFocus = (inputElement: InputRef) => {
    if (inputElement) {
      setTimeout(() => inputElement.focus(), 0);
    }
  };

  render() {
    const { data, searchKey, provideShortcut, children, targetId } = this.props;
    const { searchQuery, isVisible, areAllMatchesSelected } = this.state;
    let { currentPosition } = this.state;
    const availableOptions = this.getAvailableOptions(data, searchQuery, searchKey);
    const numberOfAvailableOptions = availableOptions.length;
    // Ensure that currentPosition to not higher than numberOfAvailableOptions.
    currentPosition =
      currentPosition == null ? -1 : Math.min(currentPosition, numberOfAvailableOptions - 1);
    const hasNoResults = numberOfAvailableOptions === 0;
    const availableOptionsToSelectAllMatches = availableOptions.filter((result) => {
      const resultType = result.type;
      return resultType == null || (resultType !== "Group" && resultType !== "group");
    });
    const isSelectAllMatchesDisabled = availableOptionsToSelectAllMatches.length < 2;
    const additionalInputStyle =
      hasNoResults && searchQuery !== ""
        ? {
            color: "var(--ant-color-error)",
          }
        : {};

    return (
      <Fragment>
        {provideShortcut ? (
          <DomVisibilityObserver targetId={targetId}>
            {(isVisibleInDom) =>
              isVisibleInDom && (
                <Shortcut
                  supportInputElements
                  keys="ctrl + shift + f"
                  onTrigger={this.openSearchPopover}
                />
              )
            }
          </DomVisibilityObserver>
        ) : null}
        <Popover
          title="Search"
          trigger="click"
          placement="left"
          classNames={{ root: "search-input-popover" }}
          open={isVisible}
          onOpenChange={(newVisibility) =>
            newVisibility ? this.openSearchPopover() : this.closeSearchPopover()
          }
          content={
            // Only render search components when the popover is visible
            // This ensures that the component is completely re-mounted when
            // the popover is opened. Thus unnecessary computations are avoided.
            isVisible && (
              <Fragment>
                <Shortcut supportInputElements keys="escape" onTrigger={this.closeSearchPopover} />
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
                    onPressEnter={(event) => {
                      if (event.shiftKey) {
                        this.selectPreviousOption();
                      } else {
                        this.selectNextOption();
                      }
                    }}
                    onChange={(evt) =>
                      this.setState({
                        searchQuery: evt.target.value,
                        currentPosition: null,
                        areAllMatchesSelected: false,
                      })
                    }
                    ref={this.autoFocus}
                    autoFocus
                  />
                  <ButtonComponent disabled>
                    {areAllMatchesSelected
                      ? "all"
                      : `${currentPosition + 1}/${numberOfAvailableOptions}`}
                  </ButtonComponent>
                  <Tooltip title="Previous (shift+enter)">
                    <ButtonComponent
                      onClick={this.selectPreviousOption}
                      disabled={hasNoResults}
                      icon={<UpOutlined />}
                    />
                  </Tooltip>
                  <Tooltip title="Next (enter)">
                    <ButtonComponent
                      onClick={this.selectNextOption}
                      disabled={hasNoResults}
                      icon={<DownOutlined />}
                    />
                  </Tooltip>
                  <Tooltip title="Select all matches (except groups)">
                    <ButtonComponent
                      type={areAllMatchesSelected ? "primary" : "default"}
                      onClick={
                        this.props.onSelectAllMatches != null
                          ? () => {
                              this.props.onSelectAllMatches!(availableOptionsToSelectAllMatches);
                              if (!areAllMatchesSelected)
                                this.setState({ areAllMatchesSelected: true });
                            }
                          : undefined
                      }
                      disabled={isSelectAllMatchesDisabled}
                      icon={<CheckSquareOutlined />}
                    />
                  </Tooltip>
                </Space.Compact>
                {this.props.hint != null ? <SearchHint>{this.props.hint}</SearchHint> : null}
              </Fragment>
            )
          }
        >
          {children}
        </Popover>
      </Fragment>
    );
  }
}
