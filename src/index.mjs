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
  diffStash,
  diffRefs,
  diffToHead,
  checkoutClean,
  applyPatch,
  isGitRepo,
  hasChanges,
  getHead,
  gitRoot,
} from "./git.mjs";

import {
  initStateDir,
  readCounter,
  writeCounter,
  appendHistory,
  readHistory,
  savePatch,
  readPatch,
  deletePatch,
  hasPatch,
} from "./state.mjs";

import { takeScreenshot } from "./screenshot.mjs";

function ok(data) {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function fail(message) {
  return { content: [{ type: "text", text: JSON.stringify({ error: message }, null, 2) }], isError: true };
}

function getCwd() {
  if (process.env.STATEKEEPER_PROJECT) return process.env.STATEKEEPER_PROJECT;
  const root = gitRoot(process.cwd());
  return root || process.cwd();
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
    "Save the current working tree as the native (golden) baseline. Stores a patch file in .statekeeper/ that survives stash operations.",
    {},
    async () => {
      const cwd = getCwd();
      if (!isGitRepo(cwd)) return fail("Not a git repository.");
      if (!getHead(cwd)) return fail("No commits. Create at least one commit first.");

      const dirty = hasChanges(cwd);
      if (dirty.length > 0) {
        const { stdout, stderr, exitCode } = diffToHead(cwd);
        if (exitCode !== 0) return fail(`Failed to capture diff: ${stderr}`);
        savePatch("native", stdout, cwd);
        appendHistory({ action: "save_native", dirtyCount: dirty.length, dirtyFiles: dirty }, cwd);
        return ok({ native: "saved", dirtyFiles: dirty.length });
      }

      savePatch("native", "", cwd);
      appendHistory({ action: "save_native", from: "HEAD (clean working tree)" }, cwd);
      return ok({ native: "saved", from: "HEAD (clean working tree)" });
    }
  );
}

function registerTagState(server) {
  server.tool(
    "tag_state",
    "Create a named checkpoint (tag) at the current state. Stores a patch file in .statekeeper/.",
    { name: z.string().describe("Name for this tag. Must be a valid git ref name (alphanumeric, hyphens, underscores).") },
    async ({ name }) => {
      const cwd = getCwd();
      if (!isGitRepo(cwd)) return fail("Not a git repository.");
      if (!getHead(cwd)) return fail("No commits. Create at least one commit first.");
      if (!/^[a-zA-Z0-9_-]+$/.test(name)) return fail(`Invalid tag name "${name}". Use only alphanumeric, hyphens, underscores.`);

      const dirty = hasChanges(cwd);
      if (dirty.length > 0) {
        const { stdout, stderr, exitCode } = diffToHead(cwd);
        if (exitCode !== 0) return fail(`Failed to capture diff: ${stderr}`);
        savePatch(name, stdout, cwd);
        appendHistory({ action: "tag_state", name, dirtyFiles: dirty }, cwd);
        return ok({ tag: name, dirtyFiles: dirty.length });
      }

      savePatch(name, "", cwd);
      appendHistory({ action: "tag_state", name, from: "HEAD (clean)" }, cwd);
      return ok({ tag: name, from: "HEAD (clean working tree)" });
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
    "Revert the working tree to the native (golden) baseline. Uses stored patch file — survives stash operations.",
    {},
    async () => {
      const cwd = getCwd();
      if (!isGitRepo(cwd)) return fail("Not a git repository.");

      const patch = readPatch("native", cwd);
      if (patch === null) return fail("No native baseline set. Use save_native first.");

      const dirty = hasChanges(cwd);
      if (dirty.length > 0) {
        const { exitCode, stderr } = stashPush("auto-save-before-native-revert", cwd);
        if (exitCode !== 0) return fail(`Failed to auto-save current changes before reverting: ${stderr}`);
      }

      const { exitCode: cleanExit, stderr: cleanErr } = checkoutClean(cwd);
      if (cleanExit !== 0 && cleanErr) return fail(`Failed to clean working tree: ${cleanErr}`);

      if (patch.trim()) {
        const { exitCode, stderr } = applyPatch(".statekeeper/native.patch", false, cwd);
        if (exitCode !== 0) return fail(`Failed to apply native state: ${stderr}`);
      }

      appendHistory({ action: "revert_native" }, cwd);
      return ok({ revertedToNative: true });
    }
  );
}

function registerRevertTag(server) {
  server.tool(
    "revert_tag",
    "Revert the working tree to a named tag checkpoint. Uses stored patch file.",
    { name: z.string().describe("Name of the tag to revert to.") },
    async ({ name }) => {
      const cwd = getCwd();
      if (!isGitRepo(cwd)) return fail("Not a git repository.");

      const patch = readPatch(name, cwd);
      if (patch === null) return fail(`No tag named "${name}". Use tag_state first.`);

      const dirty = hasChanges(cwd);
      if (dirty.length > 0) {
        const { exitCode, stderr } = stashPush(`auto-save-before-tag-revert:${name}`, cwd);
        if (exitCode !== 0) return fail(`Failed to auto-save current changes: ${stderr}`);
      }

      const { exitCode: cleanExit, stderr: cleanErr } = checkoutClean(cwd);
      if (cleanExit !== 0 && cleanErr) return fail(`Failed to clean working tree: ${cleanErr}`);

      if (patch.trim()) {
        const patchPath = join(cwd, '.statekeeper', `${name}.patch`);
        const { exitCode, stderr } = applyPatch(patchPath, false, cwd);
        if (exitCode !== 0) return fail(`Failed to apply tag state: ${stderr}`);
      }

      appendHistory({ action: "revert_tag", name }, cwd);
      return ok({ revertedToTag: name });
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
      const counter = readCounter(cwd);
      const nativeExists = hasPatch("native", cwd);

      return ok({
        native: nativeExists ? { fromPatch: true } : null,
        tags: [],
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
      const native = hasPatch("native", cwd);
      const counter = readCounter(cwd);

      return ok({
        dirtyFiles: dirty,
        dirtyCount: dirty.length,
        isDirty: dirty.length > 0,
        savedSteps: stashes.length,
        currentIndex: counter.currentIndex,
        nativeSet: native,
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
        if (ref === "native") return "native-patch";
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

        if (fromRef === "native-patch" || toRef === "native-patch") {
          const patch = readPatch("native", cwd);
          if (patch === null) throw new Error("Native not set. Use save_native first.");
          if (fromRef === "native-patch") {
            return ok({ from: "native", to: "HEAD", diff: patch || "(no differences — clean HEAD)" });
          }
          const { stdout } = diffRefs(fromRef, "HEAD", cwd);
          return ok({ from, to: "native", diff: stdout || "(no differences)" });
        }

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

      const { exitCode, stderr } = stashClear(cwd);
      if (exitCode !== 0) return fail(`Failed to clear stashes: ${stderr}`);

      writeCounter(0, cwd);

      const nativeExists = hasPatch("native", cwd);
      if (!keepNative && nativeExists) {
        deletePatch("native", cwd);
      }

      appendHistory({ action: "reset_states", keepNative }, cwd);

      return ok({ cleared: true, nativePreserved: keepNative && nativeExists });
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
        const patch = readPatch("native", cwd);
        if (patch === null) return fail("Native not set.");
        diff = patch;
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
