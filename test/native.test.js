import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  lstatSync,
  realpathSync,
  symlinkSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { gte } from "semver";
import { controlPatch } from "../scripts/acceptance-control.mjs";
import { nativeRuntime } from "./native-runtime.js";

const runtime = nativeRuntime();
const entry = process.env.DSH_PLAN_FILES_ENTRY
  ? pathToFileURL(resolve(process.env.DSH_PLAN_FILES_ENTRY)).href
  : new URL("../index.js", import.meta.url).href;
// In production DSH supplies this peer. Route the plugin to the same pinned
// tools package as the Host in each matrix run, including packed-plugin tests.
const peer = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === entry && specifier === "@deepseek-ai/dsh-tools/pipeline")
      return next(specifier, { ...context, parentURL: runtime.toolsEntry });
    return next(specifier, context);
  },
});
const plugin = await import(entry).finally(() => peer.deregister());
const { Context } = await runtime.load("cordis");
const { default: LocalFileSystem } = await runtime.load("dsh-fs-local");
const { ToolsService, assertSupportedJsonSchema, projectToolSchema } =
  await runtime.load("dsh-tools");
const { ToolStep, ToolExecutionPipeline } = await runtime.load("dsh-tools/pipeline");
const sessions = await runtime.load("dsh-session");
const { PlanModeController } = await runtime.load("dsh-plan-mode");
const { Loader, Group } = await runtime.load("cordis-plugin-loader");
const fileTools = await runtime.load("dsh-tool-fs");
const stringEditor = await runtime.load("dsh-tool-str-replace-editor");

test("Desktop review actions show and copy a managed plan's path", async () => {
  const entry = process.env.DSH_PLAN_FILES_ENTRY
    ? new URL("./client.js", pathToFileURL(resolve(process.env.DSH_PLAN_FILES_ENTRY)))
    : new URL("../client.js", import.meta.url);
  let module;
  const clipboard = [];
  runInNewContext(readFileSync(entry, "utf8"), {
    __ModuleLoader__: { load: (declared) => (module = declared) },
    navigator: { clipboard: { writeText: (path) => clipboard.push(path) } },
  });
  assert.equal(module.id, "dsh-plan-files");
  const view = module.factory((name) => {
    assert.equal(name, "react");
    return {
      createElement: (type, props, ...children) => ({ type, props, children }),
      useState: () => [undefined, () => {}],
    };
  });
  let render;
  view.apply({
    effect: () => {},
    slots: {
      inject(slot, callback) {
        assert.equal(slot, "conversation.plan-review.actions");
        callback();
      },
      register(_options, component) {
        render = component;
      },
    },
  });
  const question = "Approve this plan?";
  assert.equal(render({ review: { question } }), null);
  for (const path of [
    "/plans/review checklist.md",
    "C:\\Plans\\review.md",
    "/plans/two\nlines.md",
  ]) {
    const display = path.includes("\n") ? JSON.stringify(path) : path;
    const button = render({
      review: { question: `${question}\nPlan file: ${display}` },
      t: (key) => key,
    });
    assert.equal(button.type, "button");
    assert.equal(button.children.map((span) => span.children[0]).join(""), display);
    await button.props.onClick();
    assert.equal(clipboard.at(-1), path);
  }
});

test("Desktop profile updates preserve settings appended inside the controller markers", () => {
  const end = "# END dsh-plan-files development acceptance";
  const first = controlPatch("# Existing profile\n", "cordis:first", "/test", "1".repeat(64));
  const settings = "- id: ui-cua\n  config:\n    enabled: true\n    blockSystemInput: false\n";
  const updated = first.replace(end, settings + end);
  const connected = controlPatch(updated, "cordis:second", "/test", "2".repeat(64));
  const disabled = controlPatch(connected, "cordis:second", "/test", "2".repeat(64), true);
  for (const patch of [connected, disabled]) {
    assert.equal(patch.split(settings).length, 2);
    assert(patch.indexOf(end) < patch.indexOf(settings));
    assert(!patch.includes("cordis:first"));
    assert.equal(patch.split("cordis:second").length, 2);
  }
  const shared = first.replace(end, "    - id: other-plugin\n" + end);
  assert.throws(() => controlPatch(shared, "cordis:second", "/test", "2".repeat(64)), /Malformed/);
});

test("Desktop controller revisions replace their loader entry without restarting the Host", async (t) => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(Loader);
  const loader = ctx.get("loader");
  const activated = [];
  loader.builtins.first = { apply: () => activated.push("first") };
  loader.builtins.second = { apply: () => activated.push("second") };
  const first = controlPatch("# Existing profile\n", "cordis:first", "/test", "1".repeat(64));
  assert.throws(
    () =>
      controlPatch(
        "# END dsh-plan-files development acceptance\n# BEGIN dsh-plan-files development acceptance",
        "cordis:first",
        "/test",
        "1".repeat(64),
      ),
    /Malformed/,
  );
  const firstId = first.match(/id: (\S+)/)[1];
  await loader.root.update([{ id: firstId, name: "cordis:first" }]);
  await loader.await();
  assert.deepEqual(activated, ["first"]);
  // A URL-only update leaves the first module running in rc.3.
  await loader.root.update([{ id: firstId, name: "cordis:second" }]);
  await loader.await();
  assert.deepEqual(activated, ["first"]);
  const second = controlPatch(first, "cordis:second", "/test", "2".repeat(64));
  const secondId = second.match(/id: (\S+)/)[1];
  assert.notEqual(secondId, firstId);
  assert.equal((second.match(/# BEGIN/g) ?? []).length, 1);
  assert(second.startsWith("# Existing profile\n"));
  await loader.root.update([{ id: secondId, name: "cordis:second" }]);
  await loader.await();
  assert.deepEqual(activated, ["first", "second"]);
  const disabled = controlPatch(second, "cordis:second", "/test", "2".repeat(64), true);
  assert.match(disabled, /disabled: true/);
  await loader.root.update([{ id: secondId, name: "cordis:second", disabled: true }]);
  await loader.await();
  assert.equal(loader.resolve(secondId).fiber.uid, null);
});

async function createSession(ctx) {
  const id = `session-${randomUUID()}`;
  if (sessions.Session) return sessions.Session.create(id, undefined, undefined);
  const { Session } = await runtime.load("dsh-session-store");
  const { ArraySessionData, SessionDataService } = await runtime.load("dsh-session-data");
  const log = sessions.checkSessionLog(
    id,
    sessions.buildSessionHeader(id),
    undefined,
    undefined,
    "snapshot",
  );
  const data = new ArraySessionData(log, new SessionDataService(ctx));
  return Session.fromData(data, { mode: "create" });
}

async function setup(t, { ptc = false, allow } = {}) {
  const temporary = resolve(".agent-tmp");
  mkdirSync(temporary, { recursive: true });
  assert(!lstatSync(temporary).isSymbolicLink());
  assert(realpathSync(temporary).startsWith(realpathSync(process.cwd())));
  const directory = mkdtempSync(join(temporary, "native-plan-files-"));
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  ctx.provide("systemPrompt", {
    section() {},
    tools() {},
    getSectionOrder() {
      return 900;
    },
  });
  const agents = {
    list() {
      return [];
    },
    turnBoundaryOf() {
      return { openTurnStartSeq: null };
    },
  };
  ctx.provide("agents", agents);
  ctx.provide("sessionProjections", {
    async register(definition) {
      return {
        stateOf(session) {
          return session
            .snapshotEvents()
            .reduce((state, event) => definition.apply(state, event), definition.init());
        },
      };
    },
  });
  new LocalFileSystem(ctx, { cwd: directory, diffBasisMaxBytes: 1024 * 1024 });
  new ToolsService(ctx);
  let pipeline;
  let program;
  if (ptc) {
    const { PtcToolRegistry } = await runtime.load("dsh-tool-registry-ptc");
    program = new PtcToolRegistry(ctx, { name: "run_code" });
    program.mountRoot();
    pipeline = program.pipeline;
  } else if (ToolStep) {
    await ctx.plugin(await runtime.load("dsh-tool-registry-native"), { allow });
    pipeline = new ToolExecutionPipeline(ctx, ctx.tools);
  } else {
    const { NativeToolExecutor } = await runtime.load("dsh-tool-executor-native");
    const executor = new NativeToolExecutor(ctx);
    ctx.tools.setExecutor(executor);
    pipeline = executor.pipeline;
  }
  await ctx.plugin(Loader);
  const loader = ctx.get("loader");
  loader.builtins.group = Group;
  loader.builtins.plan = PlanModeController;
  await loader.root.update([
    {
      id: "planning",
      name: "cordis:group",
      group: true,
      isolate: { planMode: true },
      config: [
        { id: "plan-mode", name: "cordis:plan", config: { section: "Use native Plan Mode." } },
      ],
    },
  ]);
  await loader.await();
  const plan = loader.resolve("plan-mode").ctx.get("planMode");
  assert(plan, "The isolated native planning service did not start.");
  assert.equal(ctx.get("planMode"), undefined);
  ctx.provide("userQuestions", {
    ask: (request) =>
      ctx.waterfall("user-questions/request", request, async () => {
        throw new Error("No test answerer.");
      }),
  });
  let answer = async () => ({ answers: [{ id: "plan-review", selected: ["Approve"] }] });
  // An already-mounted UI answerer must still be wrapped by the plugin's revalidation.
  ctx.on("user-questions/request", (request) => answer(request));
  const session = await createSession(ctx);
  const agent = { id: session.id, session, ctx, status: "idle", inject() {} };
  agents.list = () => [agent];
  const pluginFiber = await ctx.plugin(plugin, { plansDir: join(directory, "plans") });
  plan.set(agent, true);
  const signal = new AbortController().signal;
  const call = async (name, args, lineage = {}) => {
    const toolStep = lineage.toolStep ?? ToolStep?.capture(ctx.tools, agent);
    if (toolStep && !program && !lineage.parent) {
      const batch = await ctx.tools.execute({
        calls: [{ type: "tool-call", id: randomUUID(), name, arguments: args }],
        agent,
        signal,
        toolStep,
      });
      return batch.results[0].result;
    }
    const toolSet = await ctx.tools.resolve?.({
      agent,
      signal,
      modelSelection: { provider: "offline", model: "offline" },
    });
    try {
      const prepared = await pipeline.prepare({
        callId: randomUUID(),
        name,
        arguments: args,
        agent,
        signal,
        toolSet,
        toolStep,
        ...(program && { parent: { token: {}, host: undefined }, rootCallId: randomUUID() }),
        ...lineage,
      });
      const outcome =
        prepared.kind === "dispatch" ? await pipeline.dispatch(prepared.exec) : prepared;
      return await pipeline.complete(prepared.exec, outcome);
    } finally {
      toolSet?.dispose?.();
    }
  };
  return {
    ctx,
    agent,
    plan,
    call,
    directory,
    pluginFiber,
    program,
    answer: (handler) => {
      answer = handler;
    },
  };
}

if (ToolStep) {
  for (const ptc of [false, true]) {
    test(`${ptc ? "PTC" : "native"} registry scopes plan_file and pins the review tool per step`, async (t) => {
      const f = await setup(t, { ptc });
      const { ctx, agent, program, plan } = f;
      const visible = (scope) =>
        (program ? program.bindings(scope) : ctx.tools.getAll(scope)).some(
          (tool) => tool.name === "plan_file",
        );
      assert.equal(visible(agent), true);
      assert.equal(visible({}), false);
      assert.equal(visible({ session: { header: { origin: "subagent" } } }), false);
      plan.set(agent, false);
      assert.equal(visible(agent), false);
      plan.set(agent, true);
      const content = "# Registered plan\nKeep all of this text.";
      const created = await f.call("plan_file", { action: "create", title: "registry", content });
      assert.equal(created.isError, false, JSON.stringify(created));
      const step = ToolStep.capture(ctx.tools, agent);
      program?.bindings(agent, step);
      await ctx.loader.resolve("plan-mode").fiber.restart();
      await ctx.loader.await();
      let opened = 0;
      f.answer(async ({ questions: [question] }) => {
        opened++;
        assert.equal(question.detail, content);
        assert.equal(question.intent.callId, undefined);
        return { answers: [{ id: question.id, selected: ["Approve"] }] };
      });
      const submit = (lineage) =>
        f.call("plan_file", { action: "submit", version: created.value.version }, lineage);
      assert.equal((await submit({ toolStep: step })).isError, true);
      assert.equal(opened, 0);
      const unguard = ctx.tools.guard((exec) =>
        exec.name === "exit_plan_mode" ? "Review disabled" : undefined,
      );
      assert.match((await submit()).error.message, /Review disabled/);
      unguard();
      assert.equal(opened, 0);
      const approved = await submit();
      assert.equal(approved.isError, false, JSON.stringify(approved));
      assert.deepEqual(approved.value, { approved: true });
      assert.equal(opened, 1);
    });
  }
}

if (process.platform !== "win32") {
  test("new plans and session records remain private on POSIX", async (t) => {
    const f = await setup(t);
    const created = await f.call("plan_file", {
      action: "create",
      title: "private",
      content: "# Private\nOriginal",
    });
    assert.equal(created.isError, false, JSON.stringify(created));
    const state = join(f.directory, "plans", ".state");
    const records = readdirSync(state);
    assert.equal(records.length, 1);
    const paths = [created.value.path, join(state, records[0])];
    const modes = () => paths.map((path) => lstatSync(path).mode & 0o777);
    assert.deepEqual(modes(), [0o600, 0o600]);
    const edited = await f.call("plan_file", {
      action: "edit",
      version: created.value.version,
      edits: [{ old_text: "Original", new_text: "Revised" }],
    });
    assert.equal(edited.isError, false, JSON.stringify(edited));
    assert.deepEqual(modes(), [0o600, 0o600]);
  });
}

test("native schema, precise edits, feedback, and approval across Plan Mode re-entry", async (t) => {
  const f = await setup(t);
  const schema = ToolStep
    ? projectToolSchema(f.ctx.tools.get("plan_file", f.agent), false)
    : f.ctx.tools.schemas(f.agent).find((schema) => schema.name === "plan_file");
  assert(schema);
  assertSupportedJsonSchema(schema.parameters);
  const created = await f.call("plan_file", {
    action: "create",
    title: "native",
    content: "\ufeff# Native\r\nFirst\nKeep this",
  });
  assert.equal(created.isError, false, JSON.stringify(created));
  const first = created.value;
  assert.deepEqual(readFileSync(first.path), Buffer.from(first.content));
  const mismatch = await f.call("exit_plan_mode", { plan: "# Another" });
  assert.equal(mismatch.isError, true);
  f.answer(async ({ questions: [review] }) => {
    assert.equal(review.detail, first.content);
    assert.ok(review.intent.callId, "Legacy full-text reviews retain their logged plan resource.");
    assert.ok(review.question.endsWith(`\nPlan file: ${first.path}`));
    return {
      answers: [
        { id: "plan-review", selected: ["Keep planning"], custom: "Change First to Revised" },
      ],
    };
  });
  const feedback = await f.call("exit_plan_mode", { plan: first.content });
  assert.equal(feedback.isError, true);
  assert.match(JSON.stringify(feedback), /Change First to Revised/);
  assert.equal(f.plan.get(f.agent).active, true);
  const edited = await f.call("plan_file", {
    action: "edit",
    version: first.version,
    edits: [{ old_text: "First", new_text: "Revised" }],
  });
  assert.equal(edited.isError, false, JSON.stringify(edited));
  assert.equal(edited.value.path, first.path);
  assert.equal(edited.value.content, "\ufeff# Native\r\nRevised\nKeep this");
  f.answer(async ({ questions: [review] }) => {
    assert.equal(review.detail, edited.value.content);
    assert.ok(review.question.endsWith(`\nPlan file: ${first.path}`));
    return { answers: [{ id: "plan-review", selected: ["Approve"] }] };
  });
  const approved = await f.call("exit_plan_mode", { plan: edited.value.content });
  assert.equal(approved.isError, false, JSON.stringify(approved));
  assert.equal(f.plan.get(f.agent).pending, false);
  f.plan.onBoundary(f.agent.session);
  assert.equal(f.plan.get(f.agent).active, false);
  assert.deepEqual(readFileSync(first.path), Buffer.from(edited.value.content));
  f.plan.set(f.agent, true);
  const reopened = await f.call("plan_file", { action: "read" });
  assert.equal(reopened.isError, false, JSON.stringify(reopened));
  assert.equal(reopened.value.path, first.path);
  assert.equal(reopened.value.content, edited.value.content);
  const continued = await f.call("plan_file", {
    action: "edit",
    version: reopened.value.version,
    edits: [{ old_text: "Revised", new_text: "Revised again" }],
  });
  assert.equal(continued.isError, false, JSON.stringify(continued));
  assert.equal(continued.value.path, first.path);
  assert.equal(continued.value.content, "\ufeff# Native\r\nRevised again\nKeep this");
  f.answer(async ({ questions: [review] }) => {
    assert.equal(review.detail, continued.value.content);
    assert.ok(review.question.endsWith(`\nPlan file: ${first.path}`));
    return { answers: [{ id: "plan-review", selected: ["Approve"] }] };
  });
  const reapproved = await f.call("exit_plan_mode", { plan: continued.value.content });
  assert.equal(reapproved.isError, false, JSON.stringify(reapproved));
  f.plan.onBoundary(f.agent.session);
  assert.equal(f.plan.get(f.agent).active, false);
});

test("an external edit during the question fails before native pending exit is set", async (t) => {
  const f = await setup(t);
  const created = await f.call("plan_file", {
    action: "create",
    title: "concurrency",
    content: "# Review\nOriginal",
  });
  assert.equal(created.isError, false, JSON.stringify(created));
  const saved = created.value;
  f.answer(async () => {
    const target = await f.ctx.fs.resolve(saved.path);
    await f.ctx.fs.writeText(target, "# Review\nExternal");
    return { answers: [{ id: "plan-review", selected: ["Approve"] }] };
  });
  const result = await f.call("exit_plan_mode", { plan: saved.content });
  assert.equal(result.isError, true);
  assert.match(JSON.stringify(result), /changed during review/);
  assert.deepEqual(f.plan.get(f.agent), { active: true });
});

test("a clipped plan receipt can submit the entire saved version through native review", async (t) => {
  const f = await setup(t);
  const section = "Verify each saved Markdown paragraph.\r\n".repeat(1200);
  const content = `\ufeff# 合成计划\r\n${section}唯一中间标记\n${section}唯一结尾标记`;
  // Simulate a deployment's model-facing output budget after plan_file saves.
  f.ctx.on("tools/post-execute", async (exec, result, next) =>
    exec.name === "plan_file" && exec.arguments.action === "create" && !result.isError
      ? { kind: "accept", content: [{ type: "text", text: result.content[0].text.slice(0, 2048) }] }
      : next(),
  );
  const created = await f.call("plan_file", { action: "create", title: "long", content });
  assert.equal(created.isError, false);
  const echo = created.content[0].text;
  assert.equal(echo.length, 2048);
  assert(!echo.includes("唯一中间标记") && !echo.includes("唯一结尾标记"));
  const version = JSON.parse(echo.match(/"version":("(?:[^"\\]|\\.)*")/)[1]);
  const disk = readFileSync(created.value.path);
  assert.deepEqual(disk, Buffer.from(content));
  const submit = { action: "submit", version };
  let asked = 0;
  for (const [args, selected, custom] of [
    [submit, ["Keep planning"]],
    [submit, [], "Please revise the middle section."],
    [{ action: "submit" }, ["Approve"]],
  ]) {
    f.answer(async ({ questions: [review] }) => {
      asked++;
      assert.equal(review.intent.kind, "plan-review");
      assert.equal(
        review.intent.callId,
        undefined,
        "Desktop should preview the inline disk snapshot.",
      );
      assert.deepEqual(Buffer.from(review.detail), disk);
      return { answers: [{ id: review.id, selected, custom }] };
    });
    const result = await f.call("plan_file", args);
    if (selected[0] === "Approve") {
      assert.deepEqual(result.value, { approved: true });
    } else {
      assert.equal(result.isError, true);
      assert(result.error.message.includes(custom ?? "keep planning"));
    }
    f.plan.onBoundary(f.agent.session);
    assert.equal(f.plan.get(f.agent).active, selected[0] !== "Approve");
  }
  assert.equal(asked, 3);
});

test("submit rejects a stale version before opening and after an external edit in review", async (t) => {
  const f = await setup(t);
  const { value: saved } = await f.call("plan_file", {
    action: "create",
    title: "stale",
    content: "# First",
  });
  let opened = 0;
  f.answer(async ({ questions: [review] }) => {
    opened++;
    assert.equal(review.detail, "# First");
    await f.ctx.fs.writeText(await f.ctx.fs.resolve(saved.path), "# Changed");
    return { answers: [{ id: review.id, selected: ["Approve"] }] };
  });
  const submit = () => f.call("plan_file", { action: "submit", version: saved.version });
  assert.match((await submit()).error.message, /changed during review/);
  assert.match((await submit()).error.message, /changed/);
  assert.equal(opened, 1);
  assert.deepEqual(f.plan.get(f.agent), { active: true });
});

test("submit honors native exit tool guards and availability", async (t) => {
  const f = await setup(t);
  await f.call("plan_file", { action: "create", title: "guarded", content: "# Guarded" });
  let opened = false;
  f.answer(async () => {
    opened = true;
    throw new Error("Unexpected review.");
  });
  const unguard = f.ctx.tools.guard((exec) =>
    exec.name === "exit_plan_mode" ? "Review disabled" : undefined,
  );
  const submit = () => f.call("plan_file", { action: "submit" });
  assert.match((await submit()).error.message, /Review disabled/);
  unguard();
  await f.ctx.loader.root.update([]);
  await f.ctx.loader.await();
  assert.equal((await submit()).isError, true);
  assert.equal(opened, false);
  assert.deepEqual(f.plan.get(f.agent), { active: true });
});

if (gte(runtime.version, "0.4.0-rc.1")) {
  test("a native session fork copies the saved plan at the selected boundary", async (t) => {
    const { ctx, agent: parent } = await setup(t);
    const { ArraySessionData, buildForkCreation } = await runtime.load("dsh-session-data");
    const { Session } = await runtime.load("dsh-session-store");
    const run = async (agent, args) => {
      const batch = await ctx.tools.execute({
        calls: [{ type: "tool-call", id: randomUUID(), name: "plan_file", arguments: args }],
        agent,
        signal: new AbortController().signal,
        toolStep: ToolStep.capture(ctx.tools, agent),
        log: { turn: 0, step: agent.session.seq },
      });
      const { result } = batch.results[0];
      assert.equal(result.isError, false, JSON.stringify(result));
      return result.value;
    };
    const first = await run(parent, {
      action: "create",
      title: "fork",
      content: "# Plan\nOriginal",
    });
    const at = parent.session.seq - 1;
    const edit = (version, text) => ({
      action: "edit",
      version,
      edits: [{ old_text: "Original", new_text: text }],
    });
    const latest = await run(parent, edit(first.version, "Parent"));
    assert.equal(latest.path, first.path);
    assert.equal(latest.content, "# Plan\nParent");

    // DSH 0.4 builds seeded sessions from SessionData, outside agents.create().
    const id = `session-${randomUUID()}`;
    const { header, options } = buildForkCreation(parent.session.data, id, { at });
    const log = sessions.checkSessionLog(
      id,
      header,
      options.seed,
      options.inheritedEventCount,
      "snapshot",
    );
    const data = new ArraySessionData(log, parent.session.data.service);
    const child = { ...parent, id, session: Session.fromData(data, { mode: "create" }) };
    const copy = await run(child, { action: "read" });
    assert.notEqual(copy.path, first.path);
    assert.equal(copy.content, first.content);
    const revised = await run(child, edit(copy.version, "Child"));
    assert.equal(revised.path, copy.path);
    assert.equal(readFileSync(copy.path, "utf8"), "# Plan\nChild");
    assert.equal(readFileSync(first.path, "utf8"), latest.content);
  });
}

if (gte(runtime.version, "0.3.0-rc.3")) {
  test("submit respects a native allowlist that omits exit_plan_mode", async (t) => {
    const f = await setup(t, { allow: ["plan_file"] });
    assert.equal(f.ctx.tools.get("exit_plan_mode", f.agent), undefined);
    const created = await f.call("plan_file", {
      action: "create",
      title: "restricted",
      content: "# Restricted",
    });
    assert.equal(created.isError, false, JSON.stringify(created));
    let opened = false;
    f.answer(async () => {
      opened = true;
      throw new Error("Unexpected review.");
    });
    const result = await f.call("plan_file", { action: "submit", version: created.value.version });
    assert.equal(result.isError, true);
    assert.match(result.error.message, /unknown tool "exit_plan_mode"/);
    assert.equal(opened, false);
    assert.deepEqual(f.plan.get(f.agent), { active: true });
  });
}

test("submit stays bound to the saved version while native dispatch is being admitted", async (t) => {
  const f = await setup(t);
  const { value: saved } = await f.call("plan_file", {
    action: "create",
    title: "version",
    content: "# Same bytes",
  });
  f.ctx.on("tools/pre-execute", async (exec, next) => {
    if (exec.name === "exit_plan_mode") {
      const target = await f.ctx.fs.resolve(saved.path);
      const replacement = await f.ctx.fs.writeText(target, saved.content);
      assert.notEqual(replacement.version, saved.version);
    }
    return next();
  });
  let asked = false;
  f.answer(async () => {
    asked = true;
    return { answers: [{ id: "plan-review", selected: ["Approve"] }] };
  });
  const result = await f.call("plan_file", { action: "submit", version: saved.version });
  assert.match(result.error.message, /changed before review opened/);
  assert.equal(asked, false);
  assert.deepEqual(f.plan.get(f.agent), { active: true });
});

test("native and nested dispatch enforce managed-file denials while other paths retain access", async (t) => {
  const f = await setup(t);
  f.ctx.provide("workingDirectory", { ensure: async () => f.directory });
  await f.ctx.plugin(fileTools, {
    read: false,
    readImage: false,
    write: true,
    edit: true,
    applyPatch: true,
  });
  f.ctx.on("tools/pre-execute", async () => ({ kind: "allow" }));
  const path = join(f.directory, "plans", "any.md");
  const denied = await f.call("write", { file_path: path, content: "# Overwrite" });
  assert.equal(denied.isError, true);
  assert.match(JSON.stringify(denied), /plan_file/);
  assert.equal(existsSync(path), false);
  const ordinary = join(f.directory, "ordinary.md");
  const allowed = await f.call("write", { file_path: ordinary, content: "Ordinary text" });
  assert.equal(allowed.isError, false, JSON.stringify(allowed));
  assert.equal(readFileSync(ordinary, "utf8"), "Ordinary text");
  f.ctx.tools.register({
    name: "nested_write_probe",
    parameters: { type: "object", properties: {} },
    output: { schema: { type: "boolean" }, render: () => [] },
    async execute(_args, exec) {
      const result = await f.call(
        "write",
        { file_path: path, content: "# Nested overwrite" },
        {
          parent: ToolStep ? { token: exec.token, host: exec.host } : exec.token,
          rootCallId: exec.rootCallId,
        },
      );
      return result.isError;
    },
  });
  const nested = await f.call("nested_write_probe", {});
  assert.equal(nested.value, true);
  assert.equal(existsSync(path), false);
  const patch = await f.call("apply_patch", {
    input: `*** Begin Patch\n*** Add File: ${path}\n+# Patch overwrite\n*** End Patch`,
  });
  assert.equal(patch.isError, true);
  assert.match(JSON.stringify(patch), /plan_file/);
  assert.equal(existsSync(path), false);
  const saved = (
    await f.call("plan_file", { action: "create", title: "guarded", content: "# Guarded\nBody" })
  ).value;
  const alias = join(f.directory, "alias.md");
  symlinkSync(saved.path, alias);
  const edited = await f.call("edit", {
    file_path: alias,
    old_string: "Body",
    new_string: "Changed",
  });
  assert.equal(edited.isError, true);
  assert.match(JSON.stringify(edited), /plan_file/);
  assert.equal(readFileSync(saved.path, "utf8"), saved.content);
  await f.ctx.plugin(stringEditor);
  const viewed = await f.call("str_replace_editor", { command: "view", path: saved.path });
  assert.equal(viewed.isError, false, JSON.stringify(viewed));
  const replaced = await f.call("str_replace_editor", {
    command: "str_replace",
    path: saved.path,
    old_str: "Body",
    new_str: "Changed",
  });
  assert.equal(replaced.isError, true);
  assert.match(JSON.stringify(replaced), /plan_file/);
  assert.equal(readFileSync(saved.path, "utf8"), saved.content);
  const target = await f.ctx.fs.resolve(join(f.directory, "plans", "direct.md"));
  await assert.rejects(
    f.ctx.waterfall("fs/write-intent", target, {}, async () => undefined),
    /plan_file/,
  );
});

test("a change between submission and opening the review never reaches the answerer", async (t) => {
  const f = await setup(t);
  const saved = (
    await f.call("plan_file", {
      action: "create",
      title: "opening",
      content: "# Opening\nOriginal",
    })
  ).value;
  let asked = false;
  f.answer(async () => {
    asked = true;
    return { answers: [{ id: "plan-review", selected: ["Approve"] }] };
  });
  f.ctx.on("tools/execute", async (exec, next) => {
    if (exec.name === "exit_plan_mode")
      await f.ctx.fs.writeText(await f.ctx.fs.resolve(saved.path), "# Opening\nExternal");
    return next();
  });
  const result = await f.call("exit_plan_mode", { plan: saved.content });
  assert.equal(result.isError, true);
  assert.equal(asked, false);
  assert.deepEqual(f.plan.get(f.agent), { active: true });
});

test("plugin reload restores the same file through fresh scoped capabilities", async (t) => {
  const f = await setup(t);
  const saved = (
    await f.call("plan_file", { action: "create", title: "reload", content: "# Reload\nBody" })
  ).value;
  await f.pluginFiber.restart();
  const read = await f.call("plan_file", { action: "read" });
  assert.equal(read.isError, false, JSON.stringify(read));
  assert.equal(read.value.path, saved.path);
  assert.equal(read.value.content, saved.content);
});
