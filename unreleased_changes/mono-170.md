### Changed
- In live collaboration, new segment groups, bounding boxes and bookmarks now get their ids from blocks of ids that each browser tab reserves in advance. This keeps ids unique across users and tabs without waiting for the server on every create.

### Postgres Evolutions
- [200-id-reservation-counters.sql](schema/evolutions/200-id-reservation-counters.sql)
