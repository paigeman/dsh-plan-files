import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { artifactDirectory, withTestRepository } from "../scripts/acceptance-control.mjs";

// Tests that deliberately block cleanup own their synthetic files until teardown.
function fixture(t) {
  const directory = mkdtempSync(join(artifactDirectory(resolve(".agent-tmp")), "cleanup-test-"));
  const files = new Map();
  function track(path) {
    assert.equal(realpathSync(path), path);
    const stat = lstatSync(path);
    const content = stat.isFile() ? readFileSync(path) : undefined;
    files.set(path, { stat, content });
    if (stat.isDirectory()) {
      for (const child of readdirSync(path)) track(join(path, child));
    }
  }
  track(directory);
  t.after(() => {
    for (const [path, { stat, content }] of [...files].reverse()) {
      assert.equal(realpathSync(path), path);
      const current = lstatSync(path);
      assert.equal(current.dev, stat.dev);
      assert.equal(current.ino, stat.ino);
      if (stat.isDirectory()) rmdirSync(path);
      else {
        assert.deepEqual(readFileSync(path), content);
        unlinkSync(path);
      }
    }
  });
  const report = {};
  const progress = (update) => Object.assign(report, update);
  return { directory, project: join(directory, "project"), track, report, progress };
}

test("acceptance removes only its fresh repository and retains the run artifacts", async (t) => {
  const { directory, project, track, report, progress } = fixture(t);
  const artifacts = ["report.json", "plan.md", "terminal.log", "candidate.tgz"];
  for (const file of artifacts) {
    writeFileSync(join(directory, file), "keep");
    track(join(directory, file));
  }
  const result = await withTestRepository(
    directory,
    (cwd) => {
      assert.equal(cwd, project);
      assert(existsSync(join(cwd, ".git", "HEAD")));
      return { cases: ["passed"] };
    },
    { progress },
  );
  assert.deepEqual(result.cases, ["passed"]);
  assert.deepEqual(result.repositoryCleanup, [{ project, deleted: true }]);
  assert.deepEqual(report.repositoryCleanup, result.repositoryCleanup);
  assert(!existsSync(project));
  for (const file of artifacts) assert.equal(readFileSync(join(directory, file), "utf8"), "keep");
});

test("a failed acceptance still removes the repository and returns the original error", async (t) => {
  const { directory, project, report, progress } = fixture(t);
  const failure = new Error("model unavailable");
  await assert.rejects(
    withTestRepository(
      directory,
      async () => {
        throw failure;
      },
      { progress },
    ),
    (error) => error === failure,
  );
  assert.deepEqual(report.repositoryCleanup, [{ project, deleted: true }]);
  assert(!existsSync(project));
});

test("a failed Git launch leaves no empty project", async (t) => {
  const { directory, project, report, progress } = fixture(t);
  const original = process.env.PATH;
  try {
    process.env.PATH = directory;
    await assert.rejects(withTestRepository(directory, assert.fail, { progress }), {
      code: "ENOENT",
    });
  } finally {
    process.env.PATH = original;
  }
  assert.deepEqual(report.repositoryCleanup, [{ project, deleted: true }]);
  assert(!existsSync(project));
});

test("acceptance rejects existing projects and paths outside .agent-tmp", async (t) => {
  const { directory, project, track } = fixture(t);
  mkdirSync(project);
  writeFileSync(join(project, "notes"), "keep");
  track(project);
  await assert.rejects(withTestRepository(directory, assert.fail), { code: "EEXIST" });
  assert.equal(readFileSync(join(project, "notes"), "utf8"), "keep");
  await assert.rejects(withTestRepository(process.cwd(), assert.fail), /under .agent-tmp/);
});

for (const [name, change] of [
  ["an unexpected hidden file", (path) => writeFileSync(join(path, ".notes"), "keep")],
  [
    "a new branch ref",
    (path) => writeFileSync(join(path, ".git", "refs", "heads", "work"), "a".repeat(40) + "\n"),
  ],
  [
    "a remote",
    (path) =>
      writeFileSync(join(path, ".git", "config"), '[remote "origin"]\n\turl = ../other\n', {
        flag: "a",
      }),
  ],
  [
    "a same-size edit",
    (path) => {
      const head = join(path, ".git", "HEAD");
      writeFileSync(head, Buffer.alloc(lstatSync(head).size, "x"));
    },
  ],
  ["an active user", () => {}],
]) {
  test(`acceptance preserves the entire repository with ${name}`, async (t) => {
    const { directory, project, track, report, progress } = fixture(t);
    await assert.rejects(
      withTestRepository(
        directory,
        (cwd) => {
          change(cwd);
          track(cwd);
        },
        { progress, inUse: () => name === "an active user" },
      ),
      /repository cleanup failed/,
    );
    const [kept] = report.repositoryCleanup;
    assert.equal(kept.project, project);
    assert.equal(kept.deleted, false);
    assert.match(kept.error, /Repository changed|Unexpected repository entry|still uses/);
    assert(existsSync(join(project, ".git", "HEAD")));
  });
}

test("a replaced project cannot redirect cleanup or hide an acceptance failure", async (t) => {
  const { directory, project, track, report, progress } = fixture(t);
  const moved = join(directory, "moved");
  const failure = new Error("review failed");
  await assert.rejects(
    withTestRepository(
      directory,
      (cwd) => {
        renameSync(cwd, moved);
        track(moved);
        symlinkSync(moved, cwd, "junction");
        throw failure;
      },
      { progress },
    ),
    (error) => {
      assert(error instanceof AggregateError);
      assert.equal(error.errors[0], failure);
      assert.match(error.errors[1].message, /Repository path changed/);
      return true;
    },
  );
  assert.equal(report.repositoryCleanup[0].deleted, false);
  assert(existsSync(join(moved, ".git", "HEAD")));
  assert.throws(() => artifactDirectory(join(project, "nested")), /symlink/);
  assert(!existsSync(join(moved, "nested")));
  assert(lstatSync(project).isSymbolicLink());
  assert.equal(realpathSync(project), moved);
  unlinkSync(project);
});
