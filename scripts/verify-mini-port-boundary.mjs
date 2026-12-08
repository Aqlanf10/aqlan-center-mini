#!/usr/bin/env node
/** Read-only guard for the integration with Aqlan Center. Checks committed trees;
 * never connects to PostgreSQL, rewrites files, or invokes release tools. */
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const NUMBERING = /(^|\/)(?:[^/]*numbering[^/]*|[^/]*patient-number[^/]*)(?:\/|$)/i;
const TRANSFER_AND_RESTORE = [
  /^lib\/restore\//,
  /^lib\/(?:fullBackup|patient-number-backup-sql)\./,
  /^scripts\/(?:full-restore|restore(?:-full)?|backup(?:-full)?|numbering-authority)\./,
];
const HISTORICAL_MIGRATIONS = /^migrations\/.+\.sql$/;
export const protectedBaselinePath = (path) => NUMBERING.test(path) ||
  TRANSFER_AND_RESTORE.some(pattern => pattern.test(path)) || HISTORICAL_MIGRATIONS.test(path);

export function numberingPortViolations(baseFiles, candidateFiles) {
  const violations = [];
  for (const [path, sha] of baseFiles) {
    if (protectedBaselinePath(path) && candidateFiles.get(path) !== sha) {
      violations.push(path);
    }
  }
  for (const [path] of candidateFiles) {
    if (!baseFiles.has(path) && NUMBERING.test(path)) violations.push(path);
  }
  return violations.sort();
}

const git = (...args) => execFileSync("git", args, {encoding: "utf8", maxBuffer: 24 * 1024 * 1024});
function committedTree(ref) {
  const sha = git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}").trim();
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error("Unrecognized commit.");
  const files = new Map(git("ls-tree", "-r", "-z", sha).split("\0").filter(Boolean).map(row => {
    const i = row.indexOf("\t");
    const [, , object] = row.slice(0, i).split(" ");
    return [row.slice(i + 1), object];
  }));
  return { sha, files };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [baseline, candidate = "HEAD", ...extra] = process.argv.slice(2);
  if (!baseline || extra.length) {
    console.error("Usage: node scripts/verify-mini-port-boundary.mjs <verified-staging-commit> [<candidate-commit>]");
    process.exitCode = 2;
  } else {
    try {
      const base = committedTree(baseline), proposed = committedTree(candidate);
      const violations = numberingPortViolations(base.files, proposed.files);
      console.log(JSON.stringify({
        baseline: base.sha,
        candidate: proposed.sha,
        protectedPaths: Array.from(base.files.keys()).filter(protectedBaselinePath).length,
        violations,
        scope: "Committed file boundaries only; mixed callers require separate behavior tests and review.",
      }, null, 2));
      if (violations.length) process.exitCode = 1;
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Unable to verify committed trees.");
      process.exitCode = 2;
    }
  }
}
