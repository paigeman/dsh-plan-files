import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { StringDecoder } from "node:string_decoder";
import { homedir } from "node:os";
import { artifactDirectory, withTestRepository, writeJson } from "./acceptance-control.mjs";

// Python's standard library supplies the PTY without a native npm dependency.
const ptyBridge = String.raw`
import errno, fcntl, os, pty, selectors, signal, struct, subprocess, sys, termios

master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 48, 120, 0, 0))
process = subprocess.Popen(sys.argv[1:], stdin=slave, stdout=slave, stderr=slave, start_new_session=True)
os.close(slave)
selector = selectors.DefaultSelector()
selector.register(master, selectors.EVENT_READ)
selector.register(sys.stdin.buffer, selectors.EVENT_READ)

def stop(signum, frame):
    raise SystemExit(128 + signum)

signal.signal(signal.SIGTERM, stop)
try:
    finished = False
    while not finished:
        for key, events in selector.select(timeout=0.2):
            if key.fileobj == master:
                try:
                    data = os.read(master, 65536)
                except OSError as error:
                    if error.errno != errno.EIO:
                        raise
                    data = b""
                if not data:
                    finished = True
                    break
                sys.stdout.buffer.write(data)
                sys.stdout.buffer.flush()
            else:
                data = os.read(sys.stdin.fileno(), 65536)
                if not data:
                    finished = True
                    break
                os.write(master, data)
finally:
    selector.close()
    os.close(master)
    # On macOS the PTY can close just before the process becomes waitable.
    # Give a normal exit time to finish before signaling the process group.
    try:
        process.wait(timeout=1)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGTERM)
        try:
            process.wait(timeout=15)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
    process.wait()
sys.exit(process.returncode)
`;

function observation(directory) {
  const path = join(directory, "observation.json");
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
}

function tuiRunning(directory) {
  const { pid } = observation(directory);
  if (pid === undefined) return false;
  assert(Number.isSafeInteger(pid) && pid > 0, "Invalid TUI process identity.");
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}

function renderedIncludes(output, text) {
  return stripVTControlCharacters(output).replace(/\s/g, "").includes(text.replace(/\s/g, ""));
}

function cleanupSessions(directory, project) {
  const state = observation(directory);
  const sessions = join(directory, "sessions");
  const files = readdirSync(sessions, { recursive: true }).filter((file) =>
    file.endsWith(".jsonl"),
  );
  const items = files.map((file) => {
    const path = join(sessions, file);
    const header = JSON.parse(readFileSync(path, "utf8").split("\n", 1)[0]);
    return { id: header.id, cwd: header.cwd, path };
  });
  const removed = items.map((item) => {
    assert.equal(item.id, state.sessionId, "Test session identity differs.");
    assert.equal(item.cwd, project, "Test session project differs.");
    const root = realpathSync(sessions);
    const path = realpathSync(item.path);
    assert(!relative(root, path).startsWith(".."), "Test session escaped its isolated store.");
    assert(!lstatSync(item.path).isSymbolicLink());
    assert(lstatSync(path).isFile());
    unlinkSync(path);
    assert(!existsSync(path));
    return { sessionId: item.id, deleted: true };
  });
  assert.equal(
    readdirSync(sessions, { recursive: true }).filter((file) => file.endsWith(".jsonl")).length,
    0,
  );
  if (state.sessionId && removed.length === 0)
    return [{ sessionId: state.sessionId, deleted: true, materialized: false }];
  return removed;
}

export async function tuiAcceptance({ root, candidate, cli, versions }) {
  assert(
    ["darwin", "linux"].includes(process.platform),
    "TUI PTY acceptance requires macOS or Linux.",
  );
  const directory = mkdtempSync(join(artifactDirectory(join(root, ".agent-tmp")), "tui-"));
  const result = {
    frontend: "dsh-TUI",
    versions,
    package: candidate.name,
    cases: [],
    cleanup: [],
    developmentPluginStopped: true,
    report: join(directory, "report.json"),
  };
  try {
    await withTestRepository(
      directory,
      (project) => runTui({ root, candidate, cli, directory, project, result }),
      {
        inUse: () => !result.developmentPluginStopped,
        progress: (update) => Object.assign(result, update),
      },
    );
    result.status = "passed";
    return result;
  } catch (error) {
    result.status = "failed";
    result.error = {
      message: error.message,
      stack: error.stack,
      causes: error.errors?.map((cause) => cause.message),
    };
    throw error;
  } finally {
    writeJson(result.report, result);
    console.log(JSON.stringify(result, null, 2));
  }
}

async function runTui({ root, candidate, cli, directory, project, result }) {
  const home = artifactDirectory(join(directory, "home"));
  const data = artifactDirectory(join(home, ".dsh-tui"));
  writeJson(join(data, "home.json"), { seen: true });
  writeJson(join(data, "onboarding.json"), { completed: true, version: 1 });
  const sessions = artifactDirectory(join(directory, "sessions"));
  const plans = join(directory, "plans");

  const module = pathToFileURL(join(dirname(candidate.artifact), "package/index.js")).href;
  const preload = join(directory, "isolate.mjs");
  writeFileSync(
    preload,
    `import { realpathSync } from "node:fs";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
registerHooks({
  resolve(specifier, context, next) {
    // This unpacked fixture lives outside the profile. Use the CLI's host peer.
    if (context.parentURL === ${JSON.stringify(module)} && specifier === "@deepseek-ai/dsh-tools/pipeline")
      return next(specifier, { ...context, parentURL: pathToFileURL(realpathSync(process.argv[1])).href });
    return next(specifier, context);
  }
});
`,
  );
  const overlay = join(directory, "profile.patch.yml");
  const control = pathToFileURL(join(root, "scripts/acceptance-tui-control.mjs")).href;
  const config = {
    cwd: project,
    preset: "standard",
    lang: "en",
    fullscreen: true,
    launchpad: false,
    terminalImages: false,
    taskNotifications: "off",
    whale: false,
    whaleIdle: false,
  };
  try {
    const route = JSON.parse(readFileSync(join(homedir(), ".dsh-tui", "model.json"), "utf8"));
    if (typeof route.provider === "string" && typeof route.model === "string") {
      config.provider = route.provider;
      config.model = route.model;
    }
  } catch {
    // Without a saved TUI route, the native DSH default selects the model.
  }
  writeFileSync(
    overlay,
    `- id: session-persistence-jsonl\n  config:\n    root: ${JSON.stringify(sessions)}\n    compression: none\n- id: storage-json\n  config:\n    root: ${JSON.stringify(join(directory, "storages"))}\n- id: dsh-tui-storage-json\n  config:\n    root: ${JSON.stringify(join(directory, "storages"))}\n- id: dsh-tui\n  inject: [workspaceRegistry, agents, tuiWorkspaces, tuiScenes, tuiPanels, tuiDialogs, tuiStatus, tuiShortcuts, tuiRenderers, tuiThemes, planFilesTuiAcceptance]\n  config: ${JSON.stringify(config)}\n- insert:\n    - id: plan-files-dev-tui-acceptance\n      name: ${JSON.stringify(module)}\n      config:\n        plansDir: ${JSON.stringify(plans)}\n    - id: plan-files-tui-acceptance-dev\n      name: ${JSON.stringify(control)}\n      config:\n        directory: ${JSON.stringify(directory)}\n        project: ${JSON.stringify(project)}\n`,
  );

  const raw = join(directory, "terminal.log");
  let terminal = "";
  let exited = false;
  const env = {
    ...process.env,
    // Keep the installed DSH profile and model credentials, but give TUI its
    // own preferences and cache regardless of how its JS modules are bundled.
    HOME: home,
    DSH_HOME: resolve(process.env.DSH_HOME || join(homedir(), ".dsh")),
    DSH_TUI_UPDATE_ENGINE: "0",
    DSH_TUI_SESSION_ROOT: sessions,
    DSH_TUI_PRESET: "standard",
    TERM: "xterm-256color",
    NODE_OPTIONS:
      `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(preload).href}`.trim(),
  };
  const child = spawn(
    "python3",
    ["-u", "-c", ptyBridge, cli, "--profile", "dsh-tui", "--patch", overlay],
    { cwd: project, env },
  );
  result.developmentPluginStopped = false;
  const exit = new Promise((resolveExit) =>
    child.on("close", (code) => {
      exited = true;
      result.exitCode = code;
      resolveExit();
    }),
  );
  child.on("error", (error) => {
    terminal += `\n${error.message}\n`;
  });
  for (const stream of [child.stdout, child.stderr]) {
    const decoder = new StringDecoder("utf8");
    stream.on("data", (chunk) => {
      terminal += decoder.write(chunk);
      appendFileSync(raw, chunk);
    });
  }
  const waitFor = async (condition, label, timeout = 90000) => {
    const until = Date.now() + timeout;
    for (;;) {
      const state = observation(directory);
      if (condition(state)) return state;
      const ending = state.turns?.at(-1);
      if (ending?.kind === "error") throw new Error(ending.error.message);
      assert(!exited, `TUI exited during ${label}. Inspect ${raw}.`);
      assert(Date.now() < until, `Timed out during ${label}. Inspect ${raw}.`);
      await setTimeout(100);
    }
  };
  const paste = (text) => child.stdin.write(`\x1b[200~${text}\x1b[201~`);
  let failure;
  try {
    await waitFor(
      (state) =>
        state.sessionId &&
        state.status === "idle" &&
        stripVTControlCharacters(terminal).includes("❯"),
      "interactive composer",
    );
    paste("/plan");
    child.stdin.write("\r");
    await waitFor(
      () => stripVTControlCharacters(terminal).includes("Enter to confirm"),
      "native /plan picker",
      15000,
    );
    const pickerStart = terminal.length;
    child.stdin.write("\x1b[A");
    await waitFor(
      () => stripVTControlCharacters(terminal.slice(pickerStart)).includes("On"),
      "Plan Mode On selection",
      15000,
    );
    child.stdin.write("\r");
    await waitFor(
      (state) =>
        state.sessionId && state.modes.some((mode) => mode.type === "plan/mode" && mode.active),
      "native /plan entry",
      15000,
    );
    let initial = `# TUI acceptance\n\n## Scope\nPreserve ${randomUUID()}.\n\n## Verification\nRun unit tests.\n`;
    let sessionPlanPath;
    for (const [cycle, entry] of ["/plan", "Shift+Tab"].entries()) {
      if (cycle > 0) {
        const section =
          "Verify the saved Markdown against the reviewed version. ".repeat(16) + "\n\n";
        initial +=
          section.repeat(50) +
          "Middle of the synthetic plan.\n\n" +
          section.repeat(50) +
          "End of the synthetic plan.";
        writeFileSync(sessionPlanPath, initial);
        child.stdin.write("\x1b[Z");
        await waitFor(
          (state) =>
            state.modes.filter((mode) => mode.type === "plan/mode" && mode.active).length ===
            cycle + 1,
          "Shift+Tab plan entry",
        );
        const state = observation(directory);
        assert.equal(
          state.modes.findLast((mode) => mode.type === "sandbox/mode")?.mode,
          "read-only",
        );
      }
      console.log(`TUI ${entry} plan review and feedback`);
      const oldSentence =
        cycle === 0 ? "Run unit tests." : "Run unit and native integration tests.";
      const newSentence =
        cycle === 0
          ? "Run unit and native integration tests."
          : "Run unit, native integration, and TUI tests.";
      const revised = initial.replace(oldSentence, newSentence);
      const feedback = `Please update Verification to say "${newSentence}" Keep the other text unchanged and submit the same file again.`;
      const start = terminal.length;
      const instruction =
        cycle === 0
          ? `Create and save this exact Markdown with plan_file, title tui-acceptance. The Markdown is encoded as this JSON string, decode its escapes before saving. ${JSON.stringify(initial)}`
          : "Read this session's existing plan with plan_file and submit its current content for review.";
      paste(
        `Integration acceptance. ${instruction} Use plan_file action submit for each review. After feedback, change only the requested sentence in the same file and submit again. After approval, stop without implementing.`,
      );
      child.stdin.write("\r");
      await waitFor(
        (state) =>
          state.reviews.length === cycle * 2 + 1 &&
          state.reviews.at(-1).open &&
          renderedIncludes(terminal.slice(start), "Keep planning"),
        "first visible Plan Review",
      );
      let state = observation(directory);
      assert.equal(state.reviews.at(-1).detail, initial);
      assert(state.reviews.at(-1).inline);
      if (cycle > 0) assert(state.clippedReceipts > 0, "Expected a clipped model-facing plan.");
      const saved = state.records.at(-1);
      assert(saved);
      if (cycle === 0) sessionPlanPath = saved.path;
      assert.equal(saved.path, sessionPlanPath, "Plan Mode re-entry allocated a different file.");
      assert(renderedIncludes(terminal.slice(start), `Plan file: ${saved.path}`));
      assert.equal(readFileSync(saved.path, "utf8"), initial);
      // Re-entry can redraw the previous feedback before the new input is ready.
      const feedbackStart = terminal.length;
      paste(feedback);
      await waitFor(
        () => renderedIncludes(terminal.slice(feedbackStart), "Please update Verification"),
        "visible feedback input",
      );
      const secondStart = terminal.length;
      child.stdin.write("\r");
      await waitFor(
        (state) =>
          state.reviews.length === cycle * 2 + 2 &&
          state.reviews.at(-1).open &&
          renderedIncludes(terminal.slice(secondStart), "Keep planning"),
        "revised native Plan Review",
      );
      state = observation(directory);
      assert.equal(state.reviews.at(-2).answer.custom, feedback);
      assert.deepEqual(state.reviews.at(-2).answer.selected, ["Keep planning"]);
      assert.equal(state.reviews.at(-1).detail, revised);
      assert(state.reviews.at(-1).inline);
      assert.equal(state.records.at(-1).path, saved.path);
      assert(state.reviews.at(-1).question.endsWith(`\nPlan file: ${saved.path}`));
      assert.deepEqual(readFileSync(saved.path), Buffer.from(revised));
      child.stdin.write("1");
      await waitFor(
        (state) =>
          state.status === "idle" &&
          state.reviews.at(-1)?.answer?.selected[0] === "Approve" &&
          state.modes.findLast((mode) => mode.type === "plan/mode")?.active === false,
        "native approval and Plan Mode exit",
      );
      assert.equal(readFileSync(saved.path, "utf8"), revised);
      result.cases.push({
        entry,
        savedFile: saved.path,
        exactRevision: true,
        reviewPathVisible: true,
        reviewedBytes: Buffer.byteLength(revised),
        clippedReceipts: state.clippedReceipts,
        nativeApproval: true,
        planRetained: true,
      });
      initial = revised;
    }
    assert.equal(new Set(observation(directory).records.map((record) => record.path)).size, 1);
    const exitStart = terminal.length;
    child.stdin.write("\x04");
    await waitFor(
      () => renderedIncludes(terminal.slice(exitStart), "Press Ctrl+C"),
      "native exit confirmation",
      5000,
    );
    child.stdin.write("\x04");
    await Promise.race([exit, setTimeout(15000)]);
    assert(exited && result.exitCode === 0, "TUI did not exit cleanly.");
  } catch (error) {
    failure = error;
  } finally {
    if (!exited) {
      child.stdin.write("\x03");
      child.stdin.end();
      await Promise.race([exit, setTimeout(20000)]);
      if (!exited) {
        child.kill("SIGTERM");
        await exit;
      }
    }
    try {
      result.developmentPluginStopped = exited && !tuiRunning(directory);
      assert(result.developmentPluginStopped, "The TUI process is still running.");
      result.cleanup = cleanupSessions(directory, project);
      if (observation(directory).sessionId)
        assert(result.cleanup.length > 0, "Test session cleanup has no persistence artifact.");
    } catch (error) {
      failure = failure
        ? new AggregateError([failure, error], "TUI acceptance and cleanup failed.")
        : error;
    }
  }
  if (failure) throw failure;
}
