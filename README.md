# Plan Files for DeepSeek Harness

[中文说明](README.zh-CN.md)

DSH Plan Files keeps DeepSeek Harness (DSH) plans in independent Markdown files while using DSH's native Plan Review for feedback and approval.

The plugin supports DSH `0.2.2-rc.3`, `0.2.2-rc.4`, `0.2.2-rc.5`, `0.3.0-rc.1`, and `0.3.0-rc.2`. It requires Node.js 22 or later.

## Installation

### Local source

Clone this repository and install its root directory into the DSH profile you use. This example uses the native `tui` profile.

```bash
git clone https://github.com/paigeman/dsh-plan-files.git
cd dsh-plan-files
dsh plugin --profile tui add "link:$PWD"
dsh --profile tui --dump-config
```

Check for component ID `plan-files` and package name `dsh-plan-files` in the configuration. Keep the source directory after installing a local link.

In DSH Desktop, open **Plugins**, choose **Add plugin**, select a local directory, and enter the repository's absolute path. Enable the bundle and its **Plan Files** component.

### npm package

Install the published package into your profile.

```bash
dsh plugin --profile tui add dsh-plan-files
```

In Desktop's plugin manager, choose the npm registry source and enter `dsh-plan-files`.

## Workflow

```text
/plan
  → Create and save a Markdown plan
  → Open native Plan Review
  → Receive natural-language feedback
  → Apply localized edits to the same file
  → Open native Plan Review again
  → Approve, exit Plan Mode, and keep the file
```

Give feedback in ordinary language. The Agent locates the relevant passages and applies exact replacements or localized patches to the same file. Text outside a patch is preserved verbatim. Ambiguous feedback or a significantly broader change calls for clarification.

The plugin retains the native `/plan`, `exit_plan_mode`, **Approve**, **Keep planning**, and feedback flow.

## Plan files

Plans live in `~/.dsh/plans/`, with names following this pattern. A configured `DSH_HOME` changes the base directory.

```text
~/.dsh/plans/YYYY-MM-DD-task-summary-short-id.md
```

The `plan_file` tool creates the initial file and provides `read` and `edit` actions for revisions. An edit supplies the version from the last read and literal `old_text`/`new_text` replacements. The Agent handles these arguments while you give ordinary feedback.

Each session has one plan file. Feedback, session resume, and leaving and re-entering Plan Mode all reuse that file. A fork copies the latest plan content recorded in its inherited history into an independent file for the new session. Small association records live under the plans directory's `.state/` subdirectory. File creation records its identity before publishing the Markdown so an interrupted first write can retry the same path.

## Editing and approval checks

Exact edits preserve text outside their matches, including line endings, a UTF-8 BOM, and the presence or absence of a final newline. Ambiguous matches, overlapping edits, stale versions, and whole-file replacements are rejected. Native filesystem writes to the managed directory are directed to `plan_file`, including nested tool dispatches.

To open native Plan Review, the Agent calls `plan_file` with `{"action":"submit","version":"<saved version>"}`. The plugin reads that version from disk and passes the complete Markdown to the native reviewer, including when the tool output was clipped. If the version is unavailable, `{"action":"submit"}` selects the current saved version. The plugin checks the file again before the card opens and when the user approves. Existing `exit_plan_mode` calls that supply the exact saved Markdown still work. Reads, searches, temporary-directory operations, and other tools retain DSH's existing permissions.

Shell and other independent processes run under their existing DSH permissions. A process with write access to the plans directory can bypass file-tool restrictions. Version checks detect observed external changes. DSH's filesystem backend still has a check-to-publication race with non-cooperating external writers.

## Compatibility

| Plugin version        | Supported DSH versions                                     |
| --------------------- | ---------------------------------------------------------- |
| 0.1.0                 | 0.2.2-rc.3                                                 |
| 0.1.1                 | 0.2.2-rc.3                                                 |
| 0.1.2                 | 0.2.2-rc.3, 0.2.2-rc.4, 0.2.2-rc.5                         |
| 0.1.3                 | 0.2.2-rc.3, 0.2.2-rc.4, 0.2.2-rc.5                         |
| 0.1.4                 | 0.2.2-rc.3, 0.2.2-rc.4, 0.2.2-rc.5, 0.3.0-rc.1             |
| 0.1.5 (this checkout) | 0.2.2-rc.3, 0.2.2-rc.4, 0.2.2-rc.5, 0.3.0-rc.1, 0.3.0-rc.2 |

The supported DSH versions match `engines.dsh` and the pinned test workspaces. GitHub Actions runs native compatibility tests and packed-plugin checks for each version on Linux, macOS, and Windows. Linux sandbox behavior remains unverified.

Real-model acceptance on macOS covers the following combinations.

| Frontend       | DSH                                            | Tested workflow                      |
| -------------- | ---------------------------------------------- | ------------------------------------ |
| DSH Desktop    | 0.2.2-rc.3, 0.2.2-rc.5, 0.3.0-rc.1, 0.3.0-rc.2 | Standard and PTC presets             |
| dsh-TUI 0.20.1 | 0.2.2-rc.3                                     | `/plan` and Shift+Tab read-only mode |
| dsh-TUI 0.20.2 | 0.2.2-rc.3, 0.2.2-rc.5                         | `/plan` and Shift+Tab read-only mode |
| dsh-TUI 0.21.2 | 0.2.2-rc.3, 0.2.2-rc.5, 0.3.0-rc.1             | `/plan` and Shift+Tab read-only mode |
| dsh-TUI 0.21.3 | 0.2.2-rc.3, 0.2.2-rc.5, 0.3.0-rc.1, 0.3.0-rc.2 | `/plan` and Shift+Tab read-only mode |

### Plan path in the review card

The review card shows the saved Markdown path for plans managed by this plugin. Click the path in Desktop to copy it. In dsh-TUI the path appears below the approval question.

| Frontend       | DSH versions verified for path display         |
| -------------- | ---------------------------------------------- |
| DSH Desktop    | 0.2.2-rc.5 (bundled)                           |
| dsh-TUI 0.20.2 | 0.2.2-rc.3, 0.2.2-rc.5                         |
| dsh-TUI 0.21.2 | 0.2.2-rc.3, 0.2.2-rc.5, 0.3.0-rc.1             |
| dsh-TUI 0.21.3 | 0.2.2-rc.3, 0.2.2-rc.5, 0.3.0-rc.1, 0.3.0-rc.2 |

The table records frontend verification for path display. The plugin version table above covers file saving, editing, and approval. Desktop uses the frontend's review actions slot, which is optional for the native approval flow.

## Contributing

Development setup, formatting rules, lint commands, and CI checks are documented in [CONTRIBUTING.md](CONTRIBUTING.md).

MIT licensed.
