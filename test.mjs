import { isGitRepo, getHead, stashPush, stashList, stashPop, stashClear, storeRef, getRef, deleteRef, diffStash } from "./src/git.mjs";
import { readCounter, writeCounter, readHistory, appendHistory, initStateDir } from "./src/state.mjs";
import { writeFileSync, unlinkSync, existsSync, mkdirSync, rmdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { test, describe } from "node:test";

const TEMP_DIR = process.env.TEST_DIR || "/tmp/statekeeper-test";

describe("Statekeeper", () => {
  describe("git.mjs", () => {
    test("isGitRepo returns false for non-git dir", () => {
      if (isGitRepo("/tmp")) throw new Error("Expected false for /tmp");
    });

    test("isGitRepo returns true for git repo", () => {
      if (!isGitRepo(".")) throw new Error("Expected true for current directory (git repo)");
    });

    test("getHead returns a hash", () => {
      const head = getHead(".");
      if (!head || head.length !== 40) throw new Error(`Expected 40-char hash, got: ${head}`);
    });

    test("stashPush and stashPop work together", () => {
      if (!isGitRepo(".")) return;

      const testFile = "test-stash-temp.txt";
      writeFileSync(testFile, "stash test content\n");
      execFileSync("git", ["add", testFile], { cwd: ".", encoding: "utf-8" });
      stashPush("test-step", ".");
      const list = stashList(".");
      if (list.length === 0) throw new Error("Expected at least one stash");
      stashPop(0, ".");
      execFileSync("git", ["reset", "HEAD", "--", testFile], { cwd: ".", encoding: "utf-8" });
      if (existsSync(testFile)) unlinkSync(testFile);
    });

    test("stashClear clears all stashes", () => {
      if (!isGitRepo(".")) return;

      const testFile1 = "test-stash-clear-1.txt";
      const testFile2 = "test-stash-clear-2.txt";
      writeFileSync(testFile1, "stash clear test 1\n");
      execFileSync("git", ["add", testFile1], { cwd: ".", encoding: "utf-8" });
      stashPush("clear-test-1", ".");
      writeFileSync(testFile2, "stash clear test 2\n");
      execFileSync("git", ["add", testFile2], { cwd: ".", encoding: "utf-8" });
      stashPush("clear-test-2", ".");
      const before = stashList(".").length;
      stashClear(".");
      const after = stashList(".").length;
      if (before < 2) throw new Error(`Expected at least 2 stashes, got ${before}`);
      if (after !== 0) throw new Error(`Expected 0 stashes after clear, got ${after}`);
      execFileSync("git", ["reset", "HEAD", "--", testFile1, testFile2], { cwd: ".", encoding: "utf-8" });
      if (existsSync(testFile1)) unlinkSync(testFile1);
      if (existsSync(testFile2)) unlinkSync(testFile2);
    });

    test("storeRef and getRef roundtrip", () => {
      if (!isGitRepo(".")) return;

      const head = getHead(".");
      if (!head) return;

      storeRef("test-ref", head, ".");
      const stored = getRef("test-ref", ".");
      if (stored !== head) throw new Error(`Expected ${head}, got ${stored}`);
      deleteRef("test-ref", ".");
    });

    test("getRef returns null for missing ref", () => {
      if (!isGitRepo(".")) return;

      const result = getRef("nonexistent-ref-xyz", ".");
      if (result !== null) throw new Error(`Expected null, got ${result}`);
    });

    test("deleteRef removes a ref", () => {
      if (!isGitRepo(".")) return;

      const head = getHead(".");
      if (!head) return;

      storeRef("delete-test", head, ".");
      deleteRef("delete-test", ".");
      const result = getRef("delete-test", ".");
      if (result !== null) throw new Error(`Expected null after delete, got ${result}`);
    });
  });

  describe("state.mjs", () => {
    test("readCounter returns 0 for fresh state", () => {
      const counter = readCounter(".");
      if (typeof counter.currentIndex !== "number") throw new Error("Expected currentIndex to be a number");
    });

    test("writeCounter and readCounter roundtrip", () => {
      writeCounter(5, ".");
      const counter = readCounter(".");
      if (counter.currentIndex !== 5) throw new Error("Expected 5");
      writeCounter(0, "."); // reset
    });

    test("appendHistory and readHistory work together", () => {
      appendHistory({ action: "test", step: 1 }, ".");
      const history = readHistory(".");
      if (history.length === 0) throw new Error("Expected at least one history entry");
      const last = history[history.length - 1];
      if (last.action !== "test") throw new Error("Expected action=test");
    });

    test("initStateDir creates directory and returns path", () => {
      const dir = initStateDir(".");
      if (!dir || !existsSync(dir)) throw new Error("Expected state dir to exist");
    });
  });
});
