import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { ToolExecutionPipeline } from "@deepseek-ai/dsh-tools/pipeline";
import { PlanStore, planning } from "./lib/plan-store.js";

export const name = "plan-files";
export const inject = ["fs", "tools", "systemPrompt"];

const parameters = {
  type: "object",
  additionalProperties: false,
  required: ["action"],
  properties: {
    action: { type: "string", enum: ["create", "read", "edit", "submit"] },
    title: { type: "string", description: "Short task summary used only when creating the plan." },
    content: {
      type: "string",
      description: "Complete initial Markdown, accepted only for create.",
    },
    version: {
      type: "string",
      description:
        "Saved file version. Required for edit. Supply it on submit to review that exact version, or omit it to review the current saved file.",
    },
    edits: {
      type: "array",
      description:
        "Localized literal replacements against the current file. Each old_text must match once.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["old_text", "new_text"],
        properties: {
          old_text: { type: "string" },
          new_text: { type: "string" },
        },
      },
    },
  },
};

function registerPlanTool(tools, tool) {
  if (!tools.include) {
    tools.register(tool, { when: ({ agent }) => planning(agent) });
    return;
  }
  // DSH 0.3 lists unscoped tools for configuration, then queries each Agent's
  // view for declarations and execution. Preset scopes have no session.
  const visible = (scope) => scope === undefined || (scope.session && planning(scope));
  tools.include({
    get: (name, scope) => (name === tool.name && visible(scope) ? tool : undefined),
    getAll: (scope) => (visible(scope) ? [tool] : []),
  });
}

function reviewPipeline(ctx, exec) {
  if (!ctx.tools.setRoot) return new ToolExecutionPipeline(ctx);
  return new ToolExecutionPipeline(ctx, {
    get(name, agent, step) {
      const entry = ctx.tools.get(name, agent);
      if (entry) return !step || step.declares(entry) ? entry : undefined;

      // A 0.3 PTC root exposes only run_code through tools.get(). Resolve
      // nested calls against both the captured SDK and the live bindings.
      if (!exec.parent) return;
      const root = ctx.tools.selectBaseRoot?.(agent);
      if (!root?.bindings || (step && !root.declaredBy(step))) return;
      const binding = root.bindings(agent, step).find((tool) => tool.name === name);
      if (binding && root.bindings(agent).includes(binding)) return binding;
    },
  });
}

export async function apply(ctx, config = {}) {
  const directory =
    config.plansDir ?? join(process.env.DSH_HOME || join(homedir(), ".dsh"), "plans");
  const stores = new WeakMap();
  const storeFor = (agent) => {
    if (!agent) throw new Error("A planning session is required.");
    if (!stores.has(agent.session)) stores.set(agent.session, new PlanStore(ctx, directory));
    return stores.get(agent.session);
  };
  const reviews = new Map();
  const submittedVersions = new Map();
  const denials = new Map();
  const lifetime = new AbortController();
  ctx.effect(() => () => lifetime.abort());

  registerPlanTool(ctx.tools, {
    name: "plan_file",
    description:
      "Read, create, precisely edit, or submit this session's Markdown plan. Read first on entering Plan Mode. Create only if this session has no plan. Reuse the file after feedback, resume, and re-entry. Use action submit to open native Plan Review from disk. Send the saved version when available. Omit the plan body and path.",
    parameters,
    output: {
      schema: {
        oneOf: [
          {
            type: "object",
            additionalProperties: false,
            required: ["protocol", "episode", "path", "version", "content"],
            properties: Object.fromEntries(
              ["protocol", "episode", "path", "version", "content"].map((key) => [
                key,
                { type: "string" },
              ]),
            ),
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["approved"],
            properties: { approved: { type: "boolean" } },
          },
        ],
      },
      render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const store = storeFor(exec.agent);
      if (args.action !== "submit") return store.tool(args, exec);
      if (Object.keys(args).some((key) => key !== "action" && key !== "version"))
        throw new Error("Submit accepts only the action and an optional saved version.");
      const saved = await store.tool({ action: "read" }, exec);
      if (args.version !== undefined && args.version !== saved.version)
        throw new Error("The plan changed. Read it again before submitting.");

      // Release the file lock before nested dispatch. The exit tool acquires it
      // again and checks the captured version, even if the bytes still match.
      const pipeline = reviewPipeline(ctx, exec);
      submittedVersions.set(exec.token, saved.version);
      try {
        const prepared = await pipeline.prepare({
          name: "exit_plan_mode",
          arguments: { plan: saved.content },
          callId: randomUUID(),
          ...(ctx.tools.setRoot
            ? { parent: { token: exec.token, host: exec.host }, toolStep: exec.toolStep }
            : { parent: exec.token, toolSet: exec.toolSet }),
          rootCallId: exec.rootCallId,
          agent: exec.agent,
          signal: AbortSignal.any([exec.signal, lifetime.signal]),
        });
        const outcome =
          prepared.kind === "dispatch" ? await pipeline.dispatch(prepared.exec) : prepared;
        const result = await pipeline.complete(prepared.exec, outcome);
        for (const context of result.additionalContexts ?? []) exec.deferContext(context);
        if (result.isError) throw new Error(result.error.message);
        if (result.concludesTurn) exec.concludeTurn();
        return result.value;
      } finally {
        submittedVersions.delete(exec.token);
      }
    },
  });

  ctx.systemPrompt.section({
    name: "plan-files:workflow",
    order: 910,
    text: ({ agent }) =>
      !planning(agent)
        ? ""
        : [
            "Use plan_file to keep one Markdown plan file for this session across Plan Mode entries.",
            "Saving and editing that plan through plan_file is permitted in Plan Mode. Keep implementation changes for approved execution.",
            "Read the session's existing plan when entering Plan Mode. Create an initial plan only when this session has none, before its first review. After approval and re-entry, continue reading and locally editing the same file.",
            "For feedback and later planning requests, use exact localized edits on that file, preserving unrelated content.",
            "The user gives ordinary natural-language feedback. Locate the relevant passages yourself. Clarify ambiguous feedback or a significantly expanded scope.",
            "Supply the version returned by plan_file when editing. Native write, edit, and apply_patch cannot modify managed plans.",
            'When the saved plan is ready, call plan_file with action "submit" and the latest version. If the tool output was clipped and the version is unavailable, send {"action":"submit"} to review the current saved file. The plugin opens native Plan Review with the full disk snapshot. Omit the body and path.',
            "Stay in Plan Mode on Keep planning or feedback. Only native Approve authorizes execution. A legacy exit_plan_mode call must supply the exact saved Markdown.",
            "Other tools retain their existing DSH permissions.",
          ].join("\n"),
  });

  ctx.on("tools/pre-execute", async (exec, next) => {
    const args = exec.arguments ?? {};
    const paths = [];
    if (
      ["write", "edit"].includes(exec.name) ||
      (exec.name === "str_replace_editor" && args.command !== "view")
    )
      paths.push(args.file_path ?? args.path);
    if (exec.name === "apply_patch" && typeof args.input === "string") {
      for (const match of args.input.matchAll(
        /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm,
      ))
        paths.push(match[1]);
    }
    if (paths.length === 0) return next();
    const fs = ctx.fs;
    if (!fs) return next();
    const root = await fs.resolve(directory, { signal: exec.signal });
    for (const path of paths.filter((path) => typeof path === "string")) {
      const target = await fs.resolve(path, {
        cwd: exec.agent?.session.header.cwd,
        signal: exec.signal,
      });
      if (fs.contains(root, target))
        denials.set(
          exec.token,
          "Use plan_file for managed plans so edits preserve all text outside the exact replacements.",
        );
    }
    return next();
  });
  ctx.tools.guard((exec) => denials.get(exec.token));
  ctx.on("tools/result", (exec) => {
    denials.delete(exec.token);
  });

  for (const event of ["fs/write-intent", "fs/edit-intent", "fs/delete-intent"]) {
    ctx.on(
      event,
      async (target, actor, next) => {
        const fs = ctx.fs;
        if (!fs) return next();
        const root = await fs.resolve(directory);
        if (fs.contains(root, target)) throw new Error("Use plan_file to modify managed plans.");
        return next();
      },
      { prepend: true },
    );
  }

  ctx.on("tools/execute", async (exec, next) => {
    if (
      exec.name !== "exit_plan_mode" ||
      !exec.agent ||
      exec.agent.session.header.origin === "subagent"
    )
      return next();
    const store = storeFor(exec.agent);
    return store.exclusive(exec.agent.session.id, async () => {
      const current = await store.current(exec.agent, exec.signal);
      const snapshot = await store.snapshot(current.path, exec.signal);
      const submittedVersion = submittedVersions.get(exec.parent?.token ?? exec.parent);
      if (submittedVersion !== undefined && submittedVersion !== snapshot.version)
        throw new Error(
          "The plan changed before review opened. Submit the current saved file again.",
        );
      if (exec.arguments.plan !== snapshot.content) {
        throw new Error(
          "Review content differs from the saved plan. Use plan_file with action submit to review the saved file.",
        );
      }
      const key = `${exec.agent.session.id}/${exec.callId}`;
      reviews.set(key, { store, path: current.path, ...snapshot, submittedVersion });
      try {
        return await next();
      } finally {
        reviews.delete(key);
      }
    });
  });

  ctx.on(
    "user-questions/request",
    async (request, next) => {
      const checks = request.questions
        .filter((question) => question.intent?.kind === "plan-review")
        .flatMap((question) => {
          const key = `${request.agent?.session.id}/${question.intent.callId}`;
          const review = reviews.get(key);
          if (!review) return [];
          if (question.detail !== review.content)
            throw new Error("Plan review differs from the saved-file submission.");
          return [{ question, review }];
        });
      for (const { review } of checks) {
        const current = await review.store.snapshot(review.path, request.signal);
        if (current.version !== review.version || current.content !== review.content) {
          throw new Error(
            "The plan changed before review opened. Submit the current saved file again.",
          );
        }
      }
      for (const { question, review } of checks) {
        // Desktop resolves callId against logged exit_plan_mode arguments. A
        // compact submission logs only plan_file, so preview its inline detail.
        if (review.submittedVersion !== undefined) delete question.intent.callId;
        // Both clients receive the question text. The detail remains the exact reviewed Markdown.
        const path = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(review.path)
          ? JSON.stringify(review.path).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (char) =>
              char
                .split("")
                .map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`)
                .join(""),
            )
          : review.path;
        question.question += `\nPlan file: ${path}`;
      }
      const answer = await next();
      for (const { question, review } of checks) {
        const item = answer.answers.find((item) => item.id === question.id);
        if (
          item?.selected.length !== 1 ||
          item.selected[0] !== question.intent.approve ||
          item.custom !== undefined
        )
          continue;
        const current = await review.store.snapshot(review.path, request.signal);
        if (
          lifetime.signal.aborted ||
          current.version !== review.version ||
          current.content !== review.content
        ) {
          throw new Error(
            "The plan changed during review. Present the current saved file again before approval.",
          );
        }
      }
      return answer;
    },
    { prepend: true },
  );
}
