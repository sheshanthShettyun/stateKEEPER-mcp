import { execFileSync } from "node:child_process";

export function execGit(args, cwd) {
  try {
    const stdout = execFileSync("git", args, {
      cwd,
      encoding: "utf-8",
      maxBuffer: 50 * 1024 * 1024,
    });
    return { stdout: stdout, stderr: "", exitCode: 0 };
  } catch (err) {
    return {
      stdout: err.stdout?.trimEnd() || "",
      stderr: err.stderr?.trimEnd() || err.message,
      exitCode: err.status ?? 1,
    };
  }
}

export function stashPush(message, cwd) {
  return execGit(["stash", "push", "-u", "-m", message], cwd);
}

export function stashPop(index, cwd) {
  return execGit(["stash", "pop", `stash@{${index}}`], cwd);
}

export function stashList(cwd) {
  const { stdout, exitCode } = execGit(
    ["stash", "list", "--format=%gd|%H|%s"],
    cwd
  );
  if (exitCode !== 0 || !stdout) return [];
  return stdout.split("\n").map((line) => {
    const [ref, hash, ...msgParts] = line.split("|");
    const index = parseInt(ref.match(/\{(\d+)\}/)?.[1]) ?? 0;
    return { index, hash, message: msgParts.join("|") };
  });
}

export function stashClear(cwd) {
  return execGit(["stash", "clear"], cwd);
}

export function storeRef(name, ref, cwd) {
  return execGit(["update-ref", `refs/statekeeper/${name}`, ref], cwd);
}

export function getRef(name, cwd) {
  const { stdout, exitCode } = execGit(
    ["show-ref", "--hash", `refs/statekeeper/${name}`],
    cwd
  );
  if (exitCode !== 0 || !stdout) return null;
  return stdout.trim();
}

export function deleteRef(name, cwd) {
  return execGit(["update-ref", "-d", `refs/statekeeper/${name}`], cwd);
}

export function listRefs(cwd) {
  const { stdout, exitCode } = execGit(
    ["for-each-ref", "--format=%(refname:short)|%(objectname)", "refs/statekeeper/"],
    cwd
  );
  if (exitCode !== 0 || !stdout) return [];
  return stdout.split("\n").map((line) => {
    const [fullName, hash] = line.split("|");
    const name = fullName.replace("refs/statekeeper/", "");
    return { name, hash };
  });
}

export function diffStash(index, cwd) {
  return execGit(["stash", "show", "-p", `stash@{${index}}`], cwd);
}

export function diffRefs(from, to, cwd) {
  return execGit(["diff", from, to], cwd);
}

export function applyPatch(patchPath, reverse = false, cwd) {
  const args = ["apply"];
  if (reverse) args.push("-R");
  args.push(patchPath);
  return execGit(args, cwd);
}

export function isGitRepo(cwd) {
  const { exitCode } = execGit(["rev-parse", "--git-dir"], cwd);
  return exitCode === 0;
}

export function hasChanges(cwd) {
  const { stdout, exitCode } = execGit(["status", "--porcelain"], cwd);
  if (exitCode !== 0) return [];
  if (!stdout) return [];
  return stdout.split("\n").filter(Boolean);
}

export function getHead(cwd) {
  const { stdout, exitCode } = execGit(["rev-parse", "HEAD"], cwd);
  if (exitCode !== 0) return null;
  return stdout.trim();
}

export function gitRoot(cwd) {
  const { stdout, exitCode } = execGit(["rev-parse", "--show-toplevel"], cwd);
  if (exitCode !== 0) return null;
  return stdout.trim();
}
export function diffToHead(cwd) {
  return execGit(["diff", "HEAD"], cwd);
}

export function checkoutClean(cwd) {
  return execGit(["checkout", "."], cwd);
}
