### Fixed
- Fixed that ad-hoc meshes could be empty for annotations whose volume layer has a stored mapping, but where no mapping is active in the view. Ad-hoc meshes of unmodified volume layers are now requested from the data store directly.
- Fixed that volume layers with imported volume data were not marked as having changed bucket data, so ad-hoc meshes of the imported segments could be empty.
- Fixed that ad-hoc meshes with an active JSON mapping could fail to load when the data store serves the request and the layer has a segment index.
- Fixed that the tracingstore could keep reading volume tracing data with an outdated mapping after the mapping of the tracing was changed.
