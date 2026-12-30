# Plan Files for DeepSeek Harness

[中文说明](README.zh-CN.md)

DSH Plan Files saves a separate Markdown plan for each DeepSeek Harness (DSH) session. When you give feedback in DSH's native Plan Review, the Agent updates the same file and submits it for review again.

This checkout supports DSH `0.2.2-rc.3` through `0.2.2-rc.5`, `0.3.0-rc.1` through `0.3.0-rc.5`, and `0.4.0-rc.1` through `0.4.0-rc.2`. If you install from npm, check the plugin version in the [compatibility table](#compatibility).

## Installation

The plugin requires Node.js 22 or later. For the DSH 0.3 and 0.4 releases listed above, use Node.js 24.x starting at 24.22.3, or Node.js 26.13.1 or later.

The commands below use DSH's built-in `tui` profile. If you normally start DSH with `dsh --profile dsh-tui`, replace `--profile tui` with `--profile dsh-tui` in each command.

### npm package

```bash
dsh plugin --profile tui add dsh-plan-files
```

In DSH Desktop, open **Plugins**, choose **Add plugin**, and install `dsh-plan-files` from the npm registry. Enable the bundle and its **Plan Files** component.

### Local source

To use the code in this checkout, clone the repository and install the plugin from its root directory.

```bash
git clone https://github.com/paigeman/dsh-plan-files.git
cd dsh-plan-files
dsh plugin --profile tui add "link:$PWD"
dsh --profile tui --dump-config
```

Look for the component ID `plan-files` and package name `dsh-plan-files` in the output. Keep the source directory in place because DSH loads the plugin from it.

To add the local plugin in Desktop, choose the local directory option and enter the absolute path to the repository root. Enable the bundle and its **Plan Files** component.

## Workflow

Enter Plan Mode with `/plan` and tell the Agent what you want to do. The Agent saves the plan and opens DSH's native Plan Review.

To revise the plan, choose **Keep planning** or type feedback directly into the review card. For example, try “Add integration tests to the Verification section. Leave everything else unchanged.” The Agent preserves the text and formatting outside the edit. If your request is ambiguous or would significantly expand the scope, the Agent asks for clarification.

When the plan is ready, choose **Approve**. DSH exits Plan Mode and keeps the file on disk.

## Plan files

Look for plans in `~/.dsh/plans/` by default, or in `$DSH_HOME/plans/` if you set `DSH_HOME`. Each filename includes the date, a task summary, and a short ID.

```text
~/.dsh/plans/YYYY-MM-DD-task-summary-short-id.md
```

When you resume a session or re-enter Plan Mode, the Agent uses the same file. A forked session gets its own copy of the latest plan it inherits. Changes in the new session leave the original file untouched.

## Editing and approval checks

If the same passage appears more than once, mention the section you want to change. The plugin accepts only edits that identify a unique passage. It rejects overlapping edits, edits based on an outdated version, and attempts to replace the entire plan.

Even if the tool output shows only part of a long plan, the plugin submits the full file for review. It checks the file before the review card opens and again when you approve. If it detects a change, the Agent must resubmit the plan.

Other programs with write access can still modify the file. Avoid editing it in another program while the Agent is making changes or while you review the plan.

## Compatibility

| Plugin version        | Supported DSH versions                                                                                                 |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 0.1.0                 | 0.2.2-rc.3                                                                                                             |
| 0.1.1                 | 0.2.2-rc.3                                                                                                             |
| 0.1.2                 | 0.2.2-rc.3, 0.2.2-rc.4, 0.2.2-rc.5                                                                                     |
| 0.1.3                 | 0.2.2-rc.3, 0.2.2-rc.4, 0.2.2-rc.5                                                                                     |
| 0.1.4                 | 0.2.2-rc.3, 0.2.2-rc.4, 0.2.2-rc.5, 0.3.0-rc.1                                                                         |
| 0.1.5                 | 0.2.2-rc.3, 0.2.2-rc.4, 0.2.2-rc.5, 0.3.0-rc.1, 0.3.0-rc.2                                                             |
| 0.1.6                 | 0.2.2-rc.3, 0.2.2-rc.4, 0.2.2-rc.5, 0.3.0-rc.1, 0.3.0-rc.2, 0.3.0-rc.3, 0.3.0-rc.4                                     |
| 0.1.7                 | 0.2.2-rc.3, 0.2.2-rc.4, 0.2.2-rc.5, 0.3.0-rc.1, 0.3.0-rc.2, 0.3.0-rc.3, 0.3.0-rc.4, 0.3.0-rc.5                         |
| 0.1.8                 | 0.2.2-rc.3, 0.2.2-rc.4, 0.2.2-rc.5, 0.3.0-rc.1, 0.3.0-rc.2, 0.3.0-rc.3, 0.3.0-rc.4, 0.3.0-rc.5, 0.4.0-rc.1             |
| 0.1.9 (this checkout) | 0.2.2-rc.3, 0.2.2-rc.4, 0.2.2-rc.5, 0.3.0-rc.1, 0.3.0-rc.2, 0.3.0-rc.3, 0.3.0-rc.4, 0.3.0-rc.5, 0.4.0-rc.1, 0.4.0-rc.2 |

Linux sandbox behavior remains unverified.

The following frontend and DSH versions passed tests with a real model on macOS.

| Frontend       | DSH                                                                                                        | Tested workflow                      |
| -------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| DSH Desktop    | 0.2.2-rc.3, 0.2.2-rc.5, 0.3.0-rc.1, 0.3.0-rc.2, 0.3.0-rc.4, 0.3.0-rc.5, 0.4.0-rc.1, 0.4.0-rc.2             | Standard and PTC presets             |
| dsh-TUI 0.20.1 | 0.2.2-rc.3                                                                                                 | `/plan` and Shift+Tab read-only mode |
| dsh-TUI 0.20.2 | 0.2.2-rc.3, 0.2.2-rc.5                                                                                     | `/plan` and Shift+Tab read-only mode |
| dsh-TUI 0.21.2 | 0.2.2-rc.3, 0.2.2-rc.5, 0.3.0-rc.1                                                                         | `/plan` and Shift+Tab read-only mode |
| dsh-TUI 0.21.3 | 0.2.2-rc.3, 0.2.2-rc.5, 0.3.0-rc.1, 0.3.0-rc.2                                                             | `/plan` and Shift+Tab read-only mode |
| dsh-TUI 0.21.4 | 0.2.2-rc.3, 0.2.2-rc.5, 0.3.0-rc.1, 0.3.0-rc.2, 0.3.0-rc.3, 0.3.0-rc.4, 0.3.0-rc.5                         | `/plan` and Shift+Tab read-only mode |
| dsh-TUI 0.22.1 | 0.2.2-rc.3, 0.2.2-rc.5, 0.3.0-rc.1, 0.3.0-rc.2, 0.3.0-rc.3, 0.3.0-rc.4, 0.3.0-rc.5, 0.4.0-rc.1             | `/plan` and Shift+Tab read-only mode |
| dsh-TUI 0.22.2 | 0.2.2-rc.3, 0.2.2-rc.5, 0.3.0-rc.1, 0.3.0-rc.2, 0.3.0-rc.3, 0.3.0-rc.4, 0.3.0-rc.5, 0.4.0-rc.1, 0.4.0-rc.2 | `/plan` and Shift+Tab read-only mode |

### Plan path in the review card

In dsh-TUI, the plan file path appears below the approval question. In Desktop versions that show the path, click it to copy it. You can still approve a plan if the card does not show the path.

| Frontend       | DSH versions verified for path display                                                                     |
| -------------- | ---------------------------------------------------------------------------------------------------------- |
| DSH Desktop    | 0.2.2-rc.5 (bundled)                                                                                       |
| dsh-TUI 0.20.2 | 0.2.2-rc.3, 0.2.2-rc.5                                                                                     |
| dsh-TUI 0.21.2 | 0.2.2-rc.3, 0.2.2-rc.5, 0.3.0-rc.1                                                                         |
| dsh-TUI 0.21.3 | 0.2.2-rc.3, 0.2.2-rc.5, 0.3.0-rc.1, 0.3.0-rc.2                                                             |
| dsh-TUI 0.21.4 | 0.2.2-rc.3, 0.2.2-rc.5, 0.3.0-rc.1, 0.3.0-rc.2, 0.3.0-rc.3, 0.3.0-rc.4, 0.3.0-rc.5                         |
| dsh-TUI 0.22.1 | 0.2.2-rc.3, 0.2.2-rc.5, 0.3.0-rc.1, 0.3.0-rc.2, 0.3.0-rc.3, 0.3.0-rc.4, 0.3.0-rc.5, 0.4.0-rc.1             |
| dsh-TUI 0.22.2 | 0.2.2-rc.3, 0.2.2-rc.5, 0.3.0-rc.1, 0.3.0-rc.2, 0.3.0-rc.3, 0.3.0-rc.4, 0.3.0-rc.5, 0.4.0-rc.1, 0.4.0-rc.2 |

## Contributing

See the [contributing guide](CONTRIBUTING.md) to get started.

MIT licensed.
