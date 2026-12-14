### Changed
- Reading LZ4-compressed WKW datasets is faster and allocates much less memory. Corrupt LZ4 chunks and WKW headers with an invalid voxel size are now rejected with a clear error.
