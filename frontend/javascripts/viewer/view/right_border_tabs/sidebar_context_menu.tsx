import { Dropdown, type MenuProps } from "antd";
import Shortcut from "libs/shortcut_component";
import React from "react";
import { createPortal } from "react-dom";
import { ContextMenuContext } from "../context_menu/context_menu";
import { GenericContextMenuContainer } from "../context_menu/generic_context_menu_container";
import { getNoActionsAvailableMenu } from "../context_menu/generic_context_menu_helpers";

function ContextMenuInner(propsWithInputRef: ContextMenuProps) {
  const containerElement = React.useContext(ContextMenuContext);
  const { contextMenuPosition, hideContextMenu } = propsWithInputRef;
  let menu: MenuProps = { items: [] };

  if (contextMenuPosition != null) {
    menu = propsWithInputRef.menu || getNoActionsAvailableMenu(hideContextMenu);
  }

  if (containerElement == null) return null;

  return (
    <React.Fragment>
      <Shortcut supportInputElements keys="escape" onTrigger={hideContextMenu} />
      <Dropdown
        menu={menu}
        classNames={{ root: "dropdown-overlay-container-for-context-menu" }}
        open={contextMenuPosition != null}
        getPopupContainer={() => containerElement}
        destroyOnHidden
      >
        <div />
      </Dropdown>
    </React.Fragment>
  );
}

type ContextMenuProps = {
  contextMenuPosition: [number, number] | null | undefined;
  hideContextMenu: () => void;
  menu: MenuProps | null | undefined;
  className: string;
};

export function ContextMenuContainer(props: ContextMenuProps) {
  // Render into document.body instead of the sidebar tab. Otherwise, the tab's overflow
  // clipping cuts off the menu, e.g., when another tab is stacked below the current one.
  // Click positions are computed relative to the overlay's parent (see
  // getContextMenuPositionFromEvent), which is document.body here.
  return createPortal(
    <GenericContextMenuContainer
      {...props}
      className={`sidebar-context-menu-overlay ${props.className}`}
    >
      <ContextMenuInner {...props} />
    </GenericContextMenuContainer>,
    document.body,
  );
}
