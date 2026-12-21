### Fixed
- Fixed that exploring a Neuroglancer URI could read local data outside `datastore.localDirectoryWhitelist` through the layer sources nested in it. Nested sources now follow the same rules as the explored URI: local paths must be in the whitelist (symlinks and `..` are resolved first), and the global data vault credentials are not used for them.
