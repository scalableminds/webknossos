### Changed
- Reading precomputed segmentation layers that use the `compressed_segmentation` encoding is faster and allocates less memory. Such layers with 32-bit segment ids now show the correct ids.
