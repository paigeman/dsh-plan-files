# Temporary Git repositories

- Create test repositories in a fresh run directory under this checkout's `.agent-tmp/`. Record each absolute path as temporary when you create it. Never reuse a project directory or sweep earlier runs.
- After Desktop or TUI acceptance, stop the test Agents or TUI process and clean up the run's `project/` repository, even if setup or a test failed. Keep plans, reports, logs, installation packages, and profile backups.
- Verify ownership and canonical paths. Compare the entire repository with its initial contents, including ignored files and Git metadata, before deleting anything. Recheck each path immediately before removal.
- Leave the repository in place if it is still in use, a path has changed, or you find unexpected files, edits, commits, or remotes. Report the path and reason in `repositoryCleanup` and fail the run.
