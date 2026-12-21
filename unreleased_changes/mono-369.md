### Added
- Added a filter and sort button to the skeleton list. Filter trees by visibility, name, tree ID, creation time, number of nodes, group or metadata, and sort them by creation time, tree ID, name, number of nodes or a metadata key.

### Changed
- The skeleton list now always shows groups before trees. The shortcuts for the previous and next tree follow the order of the list and skip trees hidden by a filter.

### Breaking Changes
- The user setting `sortTreesByName` was replaced by `treeListSort`, which also holds the other orders of the skeleton list. Scripts that use `api.user.setConfiguration("sortTreesByName", …)` need to use the new setting. A saved order by name is reset to the default order.
