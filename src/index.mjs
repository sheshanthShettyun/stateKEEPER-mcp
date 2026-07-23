import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import {
  stashPush,
  stashPop,
  stashList,
  stashClear,
  storeRef,
  getRef,
  deleteRef,
  listRefs,
  diffStash,
  diffRefs,
  applyPatch,
  isGitRepo,
  hasChanges,
  getHead,
} from "./git.mjs";

import {
  initStateDir,
  readCounter,
  writeCounter,
  appendHistory,
  readHistory,
} from "./state.mjs";

import { takeScreenshot } from "./screenshot.mjs";

function ok(data) {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function fail(message) {
  return { content: [{ type: "text", text: JSON.stringify({ error: message }, null, 2) }], isError: true };
}

function getCwd() {
  return process.cwd();
}

function registerSaveState(server) {
  server.tool(
    "save_state",
    "Save the current working tree state as a numbered step. Stashes changes via git stash push and increments the step counter.",
    { description: z.string().optional().describe("Optional description for this save point") },
    async ({ description }) => {
      const cwd = getCwd();
      if (!isGitRepo(cwd)) return fail("Not a git repository. Run this from inside a git project.");
      if (!getHead(cwd)) return fail("No commits in this repository. Create at least one commit first.");

      const counter = readCounter(cwd);
      const nextIndex = counter.currentIndex + 1;
      const msg = description
        ? `step-${nextIndex}: ${description}`
        : `step-${nextIndex}`;

      const { exitCode, stderr } = stashPush(msg, cwd);
      if (exitCode !== 0) return fail(`Failed to stash: ${stderr}`);

      writeCounter(nextIndex, cwd);
      appendHistory({ action: "save_state", index: nextIndex, description: description || null }, cwd);

      return ok({ saved: `step-${nextIndex}`, description: description || null });
    }
  );
}

function registerSaveNative(server) {
  server.tool(
    "save_native",
    "Save the current working tree as the native (golden) baseline. Stashes current WIP if dirty and stores a named ref.",
    {},
    async () => {
      const cwd = getCwd();
      if (!isGitRepo(cwd)) return fail("Not a git repository.");
      if (!getHead(cwd)) return fail("No commits. Create at least one commit first.");

      const dirty = hasChanges(cwd);
      if (dirty.length > 0) {
        const { exitCode, stderr } = stashPush("native-save", cwd);
        if (exitCode !== 0) return fail(`Failed to stash native: ${stderr}`);
        const stashes = stashList(cwd);
        if (stashes.length === 0) {
          return fail("No stashed state to save as native.");
        }
        const latest = stashes[0];
        const { exitCode: refExitCode, stderr: refStderr } = storeRef("native", latest.hash, cwd);
        if (refExitCode !== 0) return fail(`Failed to store native ref: ${refStderr}`);
        appendHistory({ action: "save_native", ref: latest.hash, from: "stash" }, cwd);
        return ok({ native: latest.hash, from: "stash" });
      }

      const head = getHead(cwd);
      const { exitCode: refExitCode, stderr: refStderr } = storeRef("native", head, cwd);
      if (refExitCode !== 0) return fail(`Failed to store native ref: ${refStderr}`);
      appendHistory({ action: "save_native", ref: head, from: "HEAD-clean" }, cwd);
      return ok({ native: head, from: "HEAD (clean working tree)" });
    }
  );
}

function registerTagState(server) {
  server.tool(
    "tag_state",
    "Create a named checkpoint (tag) at the current state. Stashes current WIP if dirty and stores a named ref.",
    { name: z.string().describe("Name for this tag. Must be a valid git ref name (alphanumeric, hyphens, underscores).") },
    async ({ name }) => {
      const cwd = getCwd();
      if (!isGitRepo(cwd)) return fail("Not a git repository.");
      if (!getHead(cwd)) return fail("No commits. Create at least one commit first.");
      if (!/^[a-zA-Z0-9_-]+$/.test(name)) return fail(`Invalid tag name "${name}". Use only alphanumeric, hyphens, underscores.`);

      const dirty = hasChanges(cwd);
      if (dirty.length > 0) {
        const { exitCode, stderr } = stashPush(`tag:${name}`, cwd);
        if (exitCode !== 0) return fail(`Failed to stash for tag: ${stderr}`);
      }

      const stashes = stashList(cwd);
      if (stashes.length === 0) return fail("No stashed state to tag.");

      const latest = stashes[0];
      const { exitCode, stderr } = storeRef(name, latest.hash, cwd);
      if (exitCode !== 0) return fail(`Failed to store tag: ${stderr}`);

      appendHistory({ action: "tag_state", name, ref: latest.hash }, cwd);
      return ok({ tag: name, ref: latest.hash });
    }
  );
}

function registerRevertStep(server) {
  server.tool(
    "revert_step",
    "Revert (undo) the last N saved steps. Pops the most recent N stashes from git stash.",
    { steps: z.number().int().min(1).describe("Number of steps to revert (go back). Minimum 1.") },
    async ({ steps }) => {
      const cwd = getCwd();
      if (!isGitRepo(cwd)) return fail("Not a git repository.");
      if (!getHead(cwd)) return fail("No commits.");

      const dirty = hasChanges(cwd);
      if (dirty.length > 0) {
        const { exitCode, stderr } = stashPush("auto-save-before-revert", cwd);
        if (exitCode !== 0) return fail(`Failed to auto-save current changes before reverting: ${stderr}`);
      }

      const stashes = stashList(cwd);
      if (stashes.length === 0) return fail("No saved states to revert. Use save_state first.");
      if (steps > stashes.length) return fail(`Cannot revert ${steps} steps — only ${stashes.length} saved.`);

      const counter = readCounter(cwd);

      for (let i = 0; i < steps; i++) {
        const { exitCode, stderr } = stashPop(0, cwd);
        if (exitCode !== 0) return fail(`Failed to revert step ${i + 1}: ${stderr}. Some stashes may be partially applied — check your working tree.`);
      }

      const newIndex = Math.max(0, counter.currentIndex - steps);
      writeCounter(newIndex, cwd);
      appendHistory({ action: "revert_step", steps, remainingIndex: newIndex }, cwd);

      return ok({ reverted: steps, remainingSteps: stashList(cwd).length, currentIndex: newIndex });
    }
  );
}

function registerRevertNative(server) {
  server.tool(
    "revert_native",
    "Revert the working tree to the native (golden) baseline.",
    {},
    async () => {
      const cwd = getCwd();
      if (!isGitRepo(cwd)) return fail("Not a git repository.");

      const ref = getRef("native", cwd);
      if (!ref) return fail("No native baseline set. Use save_native first.");

      const dirty = hasChanges(cwd);
      if (dirty.length > 0) {
        const { exitCode, stderr } = stashPush("auto-save-before-native-revert", cwd);
        if (exitCode !== 0) return fail(`Failed to auto-save current changes before reverting: ${stderr}`);
      }

      const stashes = stashList(cwd);
      const targetIndex = stashes.findIndex((s) => s.hash === ref);

      if (targetIndex === -1 && stashes.length === 0) {
        return fail("Native baseline exists but its stash is no longer available. Re-save as native.");
      }

      if (targetIndex === -1) {
        return fail("Native baseline's stash was cleared. Re-save as native. Currently saved stashes do not include the native ref.");
      }

      for (let i = 0; i <= targetIndex; i++) {
        const { exitCode, stderr } = stashPop(0, cwd);
        if (exitCode !== 0) return fail(`Failed to revert to native at step ${i + 1}: ${stderr}`);
      }

      appendHistory({ action: "revert_native", ref }, cwd);
      const counter = readCounter(cwd);
      writeCounter(Math.max(0, counter.currentIndex - targetIndex - 1), cwd);

      return ok({ revertedToNative: true, ref });
    }
  );
}

function registerRevertTag(server) {
  server.tool(
    "revert_tag",
    "Revert the working tree to a named tag checkpoint.",
    { name: z.string().describe("Name of the tag to revert to.") },
    async ({ name }) => {
      const cwd = getCwd();
      if (!isGitRepo(cwd)) return fail("Not a git repository.");

      const ref = getRef(name, cwd);
      if (!ref) return fail(`No tag named "${name}". Available tags: ${listRefs(cwd).map(r => r.name).join(", ") || "none"}`);

      const dirty = hasChanges(cwd);
      if (dirty.length > 0) {
        const { exitCode, stderr } = stashPush(`auto-save-before-tag-revert:${name}`, cwd);
        if (exitCode !== 0) return fail(`Failed to auto-save current changes: ${stderr}`);
      }

      const stashes = stashList(cwd);
      const targetIndex = stashes.findIndex((s) => s.hash === ref);

      if (targetIndex === -1) return fail(`Tag "${name}" exists but its stash is no longer available. The stash may have been cleared. Re-tag at the desired state.`);

      for (let i = 0; i <= targetIndex; i++) {
        const { exitCode, stderr } = stashPop(0, cwd);
        if (exitCode !== 0) return fail(`Failed to revert to tag at step ${i + 1}: ${stderr}`);
      }

      appendHistory({ action: "revert_tag", name, ref }, cwd);
      return ok({ revertedToTag: name, ref });
    }
  );
}

function registerListStates(server) {
  server.tool(
    "list_states",
    "List all saved states: native, tags, and numbered steps.",
    {},
    async () => {
      const cwd = getCwd();
      if (!isGitRepo(cwd)) return fail("Not a git repository.");

      const stashes = stashList(cwd);
      const refs = listRefs(cwd);
      const counter = readCounter(cwd);

      const nativeRef = refs.find((r) => r.name === "native");
      const tags = refs.filter((r) => r.name !== "native");

      return ok({
        native: nativeRef ? { hash: nativeRef.hash } : null,
        tags: tags.map((t) => ({ name: t.name, hash: t.hash })),
        steps: stashes.map((s) => ({ index: s.index, hash: s.hash, message: s.message })),
        currentIndex: counter.currentIndex,
        stepCount: stashes.length,
      });
    }
  );
}

function registerGetStatus(server) {
  server.tool(
    "get_status",
    "Get current status: dirty files, step count, whether native is set.",
    {},
    async () => {
      const cwd = getCwd();
      if (!isGitRepo(cwd)) return fail("Not a git repository.");

      const dirty = hasChanges(cwd);
      const stashes = stashList(cwd);
      const native = getRef("native", cwd);
      const counter = readCounter(cwd);

      return ok({
        dirtyFiles: dirty,
        dirtyCount: dirty.length,
        isDirty: dirty.length > 0,
        savedSteps: stashes.length,
        currentIndex: counter.currentIndex,
        nativeSet: native !== null,
      });
    }
  );
}

function registerDiffState(server) {
  server.tool(
    "diff_state",
    "Show a diff between two states. Use 'native', 'head', or a step index prefixed with 'step-' (e.g., 'step-3').",
    {
      from: z.string().optional().describe("Source state: 'native', 'head', or 'step-N' (e.g., 'step-3'). Default: 'head'."),
      to: z.string().optional().describe("Target state: 'native', 'head', or 'step-N' (e.g., 'step-5'). Default: latest stash."),
    },
    async ({ from = "head", to }) => {
      const cwd = getCwd();
      if (!isGitRepo(cwd)) return fail("Not a git repository.");

      function resolveRef(ref) {
        if (ref === "head") return "HEAD";
        if (ref === "native") {
          const r = getRef("native", cwd);
          if (!r) throw new Error("Native not set. Use save_native first.");
          return r;
        }
        if (ref.startsWith("step-")) {
          const index = parseInt(ref.replace("step-", ""));
          if (isNaN(index)) throw new Error(`Invalid step reference: ${ref}`);
          const stashes = stashList(cwd);
          const stash = stashes.find((s) => s.index === index);
          if (!stash) throw new Error(`Step ${index} not found. Available: ${stashes.map(s => s.index).join(", ") || "none"}`);
          return stash.hash;
        }
        throw new Error(`Unknown ref: ${ref}. Use 'native', 'head', or 'step-N'.`);
      }

      try {
        const fromRef = resolveRef(from);
        const toRef = to ? resolveRef(to) : (stashList(cwd)[0]?.hash || "HEAD");
        const { stdout, stderr, exitCode } = diffRefs(fromRef, toRef, cwd);
        if (exitCode !== 0 && stderr) return fail(`Diff failed: ${stderr}`);
        return ok({ from, to: to || "latest-stash", diff: stdout || "(no differences)" });
      } catch (err) {
        return fail(err.message);
      }
    }
  );
}

function registerHistoryLog(server) {
  server.tool(
    "history_log",
    "Show the timeline of all save/revert actions with timestamps.",
    {},
    async () => {
      const cwd = getCwd();
      const history = readHistory(cwd);
      if (history.length === 0) return ok({ actions: [], count: 0, message: "No actions recorded yet." });
      return ok({ actions: history, count: history.length });
    }
  );
}

function registerResetStates(server) {
  server.tool(
    "reset_states",
    "Clear all tracked steps. Optionally preserve the native tag.",
    {
      keepNative: z.boolean().optional().describe("If true, preserve the native tag while clearing steps. Default: false."),
    },
    async ({ keepNative = false }) => {
      const cwd = getCwd();
      if (!isGitRepo(cwd)) return fail("Not a git repository.");

      const nativeRef = keepNative ? getRef("native", cwd) : null;

      const { exitCode, stderr } = stashClear(cwd);
      if (exitCode !== 0) return fail(`Failed to clear stashes: ${stderr}`);

      writeCounter(0, cwd);

      if (!keepNative && nativeRef) {
        const delResult = deleteRef("native", cwd);
        if (delResult.exitCode !== 0) {
          return fail(`States cleared but failed to remove native: ${delResult.stderr}`);
        }
      }

      appendHistory({ action: "reset_states", keepNative }, cwd);

      return ok({ cleared: true, nativePreserved: keepNative && nativeRef !== null });
    }
  );
}

function registerExportState(server) {
  server.tool(
    "export_state",
    "Export a saved state as a .patch file. Defaults to the latest step if no ID specified.",
    {
      id: z.string().optional().describe("Step index (e.g., '3') or 'native' to export. Default: latest step."),
    },
    async ({ id }) => {
      const cwd = getCwd();
      if (!isGitRepo(cwd)) return fail("Not a git repository.");

      let diff;
      let label;

      if (!id) {
        const stashes = stashList(cwd);
        if (stashes.length === 0) return fail("No saved states to export.");
        const latest = stashes[0];
        const { stdout, stderr, exitCode } = diffStash(latest.index, cwd);
        if (exitCode !== 0) return fail(`Failed to get diff: ${stderr}`);
        diff = stdout;
        label = `step-${latest.index}`;
      } else if (id === "native") {
        const ref = getRef("native", cwd);
        if (!ref) return fail("Native not set.");
        const { stdout, stderr, exitCode } = diffRefs("HEAD", ref, cwd);
        if (exitCode !== 0) return fail(`Failed to get diff: ${stderr}`);
        diff = stdout;
        label = "native";
      } else {
        const index = parseInt(id);
        if (isNaN(index)) return fail(`Invalid step index: ${id}`);
        const { stdout, stderr, exitCode } = diffStash(index, cwd);
        if (exitCode !== 0) return fail(`Failed to get diff: ${stderr}`);
        diff = stdout;
        label = `step-${index}`;
      }

      const exportDir = join(cwd, "screenshots");
      if (!existsSync(exportDir)) mkdirSync(exportDir, { recursive: true });

      const filename = `state-${label}-${Date.now()}.patch`;
      const filepath = join(exportDir, filename);
      writeFileSync(filepath, diff, "utf-8");

      appendHistory({ action: "export_state", id: id || label, file: filepath }, cwd);
      return ok({ exported: filepath, label });
    }
  );
}

function registerSaveScreenshot(server) {
  server.tool(
    "save_screenshot",
    "Capture a screenshot of the running app. Saves PNG to the screenshots/ directory.",
    {
      url: z.string().optional().describe("URL to screenshot. Default: http://localhost:3000"),
      fullPage: z.boolean().optional().describe("Capture the full scrollable page. Default: true."),
      viewport: z.object({
        width: z.number().optional(),
        height: z.number().optional(),
      }).optional().describe("Viewport dimensions. Default: 1280x800."),
    },
    async ({ url, fullPage = true, viewport }) => {
      const cwd = getCwd();
      const result = await takeScreenshot({ url, fullPage, viewport }, cwd);
      if (result.error) return fail(`Screenshot failed: ${result.error}`);
      appendHistory({ action: "save_screenshot", file: result.path, url: url || "http://localhost:3000" }, cwd);
      return ok({ screenshot: result.path, url: url || "http://localhost:3000" });
    }
  );
}

async function main() {
  const server = new McpServer({
    name: "statekeeper",
    version: "1.0.0",
  });

  registerSaveState(server);
  registerSaveNative(server);
  registerTagState(server);
  registerRevertStep(server);
  registerRevertNative(server);
  registerRevertTag(server);
  registerListStates(server);
  registerGetStatus(server);
  registerDiffState(server);
  registerHistoryLog(server);
  registerResetStates(server);
  registerExportState(server);
  registerSaveScreenshot(server);

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("Statekeeper server crashed:", err);
  process.exit(1);
});