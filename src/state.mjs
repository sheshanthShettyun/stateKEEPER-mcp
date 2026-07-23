import { mkdirSync, readFileSync, writeFileSync, appendFileSync, existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";

const STATEKEEPER_DIR = ".statekeeper";
const COUNTER_FILE = "counter.json";
const HISTORY_FILE = "history.jsonl";

function stateDir(cwd) {
  const dir = join(cwd, STATEKEEPER_DIR);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

export function initStateDir(cwd) {
  return stateDir(cwd);
}

export function readCounter(cwd) {
  const dir = stateDir(cwd);
  const file = join(dir, COUNTER_FILE);
  if (!existsSync(file)) return { currentIndex: 0 };
  return JSON.parse(readFileSync(file, "utf-8"));
}

export function writeCounter(index, cwd) {
  const dir = stateDir(cwd);
  const file = join(dir, COUNTER_FILE);
  writeFileSync(file, JSON.stringify({ currentIndex: index }, null, 2), "utf-8");
}

export function appendHistory(entry, cwd) {
  const dir = stateDir(cwd);
  const file = join(dir, HISTORY_FILE);
  const line = JSON.stringify({ ...entry, timestamp: new Date().toISOString() });
  appendFileSync(file, line + "\n", "utf-8");
}

export function readHistory(cwd) {
  const dir = stateDir(cwd);
  const file = join(dir, HISTORY_FILE);
  if (!existsSync(file)) return [];
  const content = readFileSync(file, "utf-8").trim();
  if (!content) return [];
  return content.split("\n").map((line) => JSON.parse(line));
}

export function savePatch(name, content, cwd) {
  const dir = stateDir(cwd);
  const file = join(dir, `${name}.patch`);
  writeFileSync(file, content, "utf-8");
}

export function readPatch(name, cwd) {
  const dir = stateDir(cwd);
  const file = join(dir, `${name}.patch`);
  if (!existsSync(file)) return null;
  return readFileSync(file, "utf-8");
}

export function deletePatch(name, cwd) {
  const dir = stateDir(cwd);
  const file = join(dir, `${name}.patch`);
  if (existsSync(file)) unlinkSync(file);
}

export function hasPatch(name, cwd) {
  const dir = stateDir(cwd);
  const file = join(dir, `${name}.patch`);
  return existsSync(file);
}
