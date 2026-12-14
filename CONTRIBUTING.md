# Contributing

Contributions can improve plan-file editing, native approval, compatibility, tests, or documentation. Installation and everyday use are covered in the [English README](README.md) and [Chinese README](README.zh-CN.md).

## Report a problem

Include the DSH version, frontend and its version, operating system, steps to reproduce, and the expected and actual results. For an editing problem, provide a small Markdown example and the requested change. Keep private plan contents, personal paths, and model credentials out of public reports.

## Set up a development checkout

Fork the repository and create a branch for your change. The plugin requires Node.js 22 or later. To match CI locally, use the version in [`.github/.node-version`](.github/.node-version) for this shell. You can keep your default Node.js version.

Install the locked development dependencies from the repository root.

```bash
npm ci --ignore-scripts
```

This installs the development tools and private test workspaces under `test/runtimes/`. Each workspace pins the DSH and Cordis libraries for one version of the native tests.

To update Node.js for CI and Release, edit `.github/.node-version`. Each workflow resolves the version once and passes it to the remaining jobs. When you run Release manually for an older tag that lacks this file, Release reads it from the commit that supplied the workflow.

## Make and check a change

Keep the change focused. Format the files you edit with the repository's Prettier configuration. For example, after editing the English README, run the following command.

```bash
npx --no-install prettier --write README.md
```

For code changes, run the full check before opening a pull request.

```bash
npm run check
```

This checks formatting, JavaScript, and Markdown, runs the native regression suite, and verifies the packed plugin. CI runs the declared DSH test matrix on Linux, macOS, and Windows.

For documentation-only changes, format the affected Markdown files and run `npm run lint:markdown`.

| Command                  | What it checks                                                     |
| ------------------------ | ------------------------------------------------------------------ |
| `npm run format:check`   | Formatting against the repository's Prettier configuration         |
| `npm run lint`           | JavaScript and Markdown rules                                      |
| `npm test`               | Unit, native integration, compatibility, and release regressions   |
| `npm run test:native`    | Pinned DSH runtimes with zero skipped tests                        |
| `npm run verify:package` | Package contents and native editing and approval through its entry |

Native tests exercise DSH's compatibility gate, tool pipeline, filesystem, and PlanMode controller with scripted review answers. The runner checks package versions and shared Cordis identity before testing. Fixtures and verification output stay under `.agent-tmp/`.

To inspect the matrix or select a supported runtime, use the following commands.

```bash
node scripts/test-native.mjs --list
npm run test:native -- --version 0.2.2-rc.3
```

Set `DSH_NATIVE_PACKAGE` to an installed DSH `package.json` to check that installation against the same pinned versions.

Use synthetic plans in regression tests. Changes to editing and approval should preserve text outside exact replacements, reuse the session's file after resume and Plan Mode re-entry, and keep review content consistent with the saved file. Update both READMEs when installation or configuration changes.

## Maintain DSH compatibility

The current runtime matrix covers DSH `0.2.2-rc.3`, `0.2.2-rc.4`, `0.2.2-rc.5`, and `0.3.0-rc.1`. Compatibility tests compare the private workspaces, `engines.dsh`, the `@deepseek-ai/dsh-tools` peer range, and both README support tables. They also run DSH's own compatibility checker.

DSH 0.2 uses the native tool executor. In `0.3.0-rc.1`, the tests build sessions with the separate session store and exercise both native and PTC registries. The PTC root exposes `run_code` directly and makes `exit_plan_mode` available as a program binding. Recheck the internal `selectBaseRoot` lookup on each DSH upgrade. A submission must fail if the current review tool differs from the one declared for the model step.

To add a supported DSH version, follow these steps.

1. Check the filesystem's versioned writes, tool guards and execution wrappers, PlanMode controller, and native review contracts against the existing implementation.
2. Add a private workspace under `test/runtimes/<DSH version>/package.json`. Pin the packages used by the existing workspace to exact matching DSH, Cordis, and Loader versions.
3. Update `engines.dsh`, the tools peer range, and both README support tables, then update the lockfile with `npm install --ignore-scripts`.
4. Run `npm run check`. CI derives its operating-system and DSH-version matrix from the workspaces automatically.

List tested DSH release candidates explicitly in the engine declaration. When changing the supported versions, update the workspaces, engine declaration, and support tables together.

## Validate in DSH Desktop

Keep DSH Desktop open, signed in, and idle, then run this from the checkout.

```bash
npm run test:desktop
```

The runner installs or refreshes the private `dsh-plan-files-dev` package with a `plan-files-dev` component and `[DEV]` titles. It connects a development controller through an owned block in the Desktop profile's `cordis.patch.yml`. Profile backups, candidate packages, synthetic projects, plans, and reports stay under `.agent-tmp/acceptance/`. Keep the checkout in place while using the controller.

Acceptance uses Desktop's configured real model and normal model quota. It checks plan creation, the path passed to the frontend, natural-language feedback, exact revision, native approval, and reuse of the file after Plan Mode re-entry with the standard and PTC presets. The runner checks for active conversations before switching this project's plugin.

Cleanup stops the owned test Agents, removes their saved conversations, restores the stable component states, and turns off the development bundle, component, and controller. Plan files and reports are retained for inspection. Cleanup failures fail the acceptance run.

The Desktop adapter has passed on macOS with DSH `0.2.2-rc.3` and `0.2.2-rc.5`. The runner checks the bundled CLI version and the development archive's identity before installation. Set `DSH_DESKTOP_CLI` to the bundled launcher if the installation is outside `/Applications/DeepSeek Harness.app`.

For controller diagnostics, use the following commands after preparing a matching candidate with `npm run test:desktop`.

```bash
npm run acceptance -- connect
npm run acceptance -- status
npm run acceptance -- run
npm run acceptance -- off
```

Finish diagnostic sessions with `off`. Inspect the retained report before retrying an interrupted run.

## Validate dsh-TUI compatibility

With dsh-TUI installed and Python 3 available on macOS or Linux, run the terminal acceptance test.

```bash
npm run test:tui
```

The runner loads a development component through an isolated overlay and operates the real frontend in a pseudo-terminal. It exercises the `/plan` picker, Shift+Tab read-only mode, visible plan paths, natural-language feedback, exact edits, and native approval. Model requests use the saved TUI model route or DSH's default and consume normal model quota.

On re-entry the runner expands the saved Markdown and clips the model-facing plan receipt to 2,048 characters. It compares the full native review body with the file before and after feedback. The receipt budget belongs to this test fixture.

Preferences, storage, session records, plans, and terminal output stay under a fresh `.agent-tmp/tui-*` directory. The runner removes its test conversations after exit, and the development component stops with the process. Reports and approved plans are retained.

The runner checks the actual CLI version against the plugin's test matrix and the frontend's DSH peer range. Set `DSH_TUI_PACKAGE` to the frontend's `package.json` and `DSH_CLI` to the engine command when using other installation paths. For a configuration-only check, run `npm run test:tui:config`.

To upgrade a mise-managed DSH installation and its `dsh-tui` profile before running terminal acceptance, supply the exact target versions.

```bash
npm run test:tui:upgrade -- 0.2.2-rc.5 0.20.2
```

For the upgrade from `0.20.1` and `rc.3`, the runner updates the TUI profile under `rc.3` first because `0.20.2` supports both cores. It then installs `rc.5` through mise and checks both installed versions. If only the installed frontend supports both cores, the runner installs the core first. A transition with no compatible intermediate pair requires a separate upgrade to a compatible release before retrying. Plain `test:tui` uses the installed versions as-is.

## Open a pull request

Target `main`. Describe the problem, the resulting behavior, and the checks you ran. Include reproduction steps for a bug fix and explain any compatibility limit the change introduces.

Write commit messages in English. Use `type(scope): short summary` for the subject and a bullet list for the body. For example, an approval fix could use this message.

```text
fix(plan-files): revalidate saved content before approval

- check the saved plan after the review answer returns
- cover external edits while Plan Review is open
```

Use the module as the scope when possible. Supported types are `feat`, `fix`, `refactor`, `perf`, `test`, `docs`, `build`, `ci`, `chore`, and `revert`.
