### Fixed
- Fetching the logs of a Voxelytics task from Loki now fails after 5 minutes instead of possibly running for hours. The timeouts can be configured with `voxelytics.loki.batchedQueryTimeout` and `voxelytics.loki.queryTimeout`.
