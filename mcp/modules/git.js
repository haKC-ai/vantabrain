/**
 * Git helpers — safe command execution via execFileSync (no shell interpolation).
 */
import { execFileSync } from "node:child_process";

let VAULT;

export function initGit(vaultPath) {
  VAULT = vaultPath;
}

/**
 * Execute a git command safely using execFileSync with argument arrays.
 * Never passes strings through a shell — immune to command injection.
 */
export function gitExec(args, opts = {}) {
  if (!Array.isArray(args)) {
    throw new Error("gitExec requires an array of arguments, not a string");
  }
  try {
    return execFileSync("git", args, {
      cwd: VAULT,
      stdio: ["pipe", "pipe", "pipe"],
      encoding: "utf8",
      timeout: 30000,
      ...opts,
    }).trim();
  } catch (err) {
    const msg = err.stderr?.trim() || err.message;
    process.stderr.write(`[git] error: ${msg}\n`);
    return `git error: ${msg}`;
  }
}

export function gitSync(message) {
  const status = gitExec(["status", "--porcelain"]);
  if (!status || status.startsWith("git error")) return "nothing to commit";
  gitExec(["add", "-A"]);
  const commit = gitExec(["commit", "-m", message]);
  if (commit.startsWith("git error")) return commit;
  const push = gitExec(["push"]);
  const short = commit.split("\n")[0];
  if (push.startsWith("git error")) return `${short}\n[!] push failed: ${push}`;
  return `${short}\n↑ pushed to remote`;
}

export function gitPull() {
  const result = gitExec(["pull", "--rebase", "--autostash"]);
  return result === "Already up to date." ? "already up to date" : result;
}
