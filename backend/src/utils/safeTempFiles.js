const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const DEFAULT_TEMP_ROOT = path.join(os.tmpdir(), "downly-media-jobs");
const rootPromises = new Map();
const TEMP_EXTENSIONS = new Set([
  ".source",
  ".mp3",
  ".m4a",
  ".mkv",
  ".mp4",
  ".webm",
  ".opus",
  ".part",
]);

function resolveTempRoot(tempRoot) {
  if (tempRoot === undefined || tempRoot === null) {
    return path.resolve(DEFAULT_TEMP_ROOT);
  }
  if (
    typeof tempRoot !== "string" ||
    tempRoot.length === 0 ||
    tempRoot.includes("\0") ||
    !path.isAbsolute(tempRoot)
  ) {
    throw new Error("Refusing to access an unexpected temporary directory.");
  }
  return path.resolve(tempRoot);
}

async function ensureTempRoot(tempRoot) {
  const root = resolveTempRoot(tempRoot);
  if (!rootPromises.has(root)) {
    const initialization = (async () => {
      await fs.mkdir(root, { recursive: true, mode: 0o700 });
      const rootStats = await fs.lstat(root);
      const permissions = rootStats.mode & 0o777;
      if (
        !rootStats.isDirectory() ||
        rootStats.isSymbolicLink() ||
        (process.platform !== "win32" && (permissions & 0o077) !== 0) ||
        (typeof process.getuid === "function" && rootStats.uid !== process.getuid())
      ) {
        throw new Error("Media temporary directory is not a safe directory.");
      }
    })();
    rootPromises.set(root, initialization);
    void initialization.catch(() => {
      if (rootPromises.get(root) === initialization) {
        rootPromises.delete(root);
      }
    });
  }
  return rootPromises.get(root);
}

function validateJobId(jobId) {
  if (!/^[a-f0-9]{64}$/.test(jobId)) {
    throw new Error("Invalid internal job identifier.");
  }
}

async function createWorkspace(jobId, options = {}) {
  validateJobId(jobId);
  const tempRoot = resolveTempRoot(options.tempRoot);
  await ensureTempRoot(tempRoot);
  const directory = path.join(tempRoot, jobId);
  await fs.mkdir(directory, { mode: 0o700 });
  return { id: jobId, directory, tempRoot };
}

function createTempFilePath(workspace, extension) {
  if (!workspace || !TEMP_EXTENSIONS.has(extension)) {
    throw new Error("Invalid internal temporary-file extension.");
  }
  return path.join(
    workspace.directory,
    `${crypto.randomBytes(16).toString("hex")}${extension}`
  );
}

function workspacePath(workspace) {
  validateJobId(workspace && workspace.id);
  const tempRoot = resolveTempRoot(workspace && workspace.tempRoot);
  const directory = path.resolve(workspace.directory);
  if (
    path.dirname(directory) !== tempRoot ||
    path.basename(directory) !== workspace.id
  ) {
    throw new Error("Refusing to access an unexpected temporary directory.");
  }
  return directory;
}

function isWithinDirectory(directory, candidate) {
  const relative = path.relative(directory, candidate);
  return relative !== "" && !relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative);
}

async function getWorkspaceSize(workspace) {
  const directory = workspacePath(workspace);
  let total = 0;
  const validateRoot = async () => {
    const stats = await fs.lstat(directory);
    if (stats.isSymbolicLink()) {
      throw new Error("Symbolic links are not allowed in media workspaces.");
    }
    if (!stats.isDirectory()) {
      throw new Error("Unexpected file type in media workspace.");
    }
  };
  const visit = async (target) => {
    let stats;
    try {
      stats = await fs.lstat(target);
    } catch (error) {
      if (!error || error.code !== "ENOENT" || target === directory) {
        throw error;
      }
      await validateRoot();
      return;
    }
    if (stats.isSymbolicLink()) {
      throw new Error("Symbolic links are not allowed in media workspaces.");
    }
    if (stats.isFile()) {
      total += stats.size;
      return;
    }
    if (!stats.isDirectory()) {
      throw new Error("Unexpected file type in media workspace.");
    }
    const entries = await fs.readdir(target);
    await Promise.all(entries.map((entry) => visit(path.join(target, entry))));
  };
  await visit(directory);
  await validateRoot();
  return total;
}

async function getOrphanedWorkspaceSize(activeJobIds = new Set(), options = {}) {
  const tempRoot = resolveTempRoot(options.tempRoot);
  await ensureTempRoot(tempRoot);
  const entries = await fs.readdir(tempRoot, { withFileTypes: true });
  let total = 0;
  for (const entry of entries) {
    if (!/^[a-f0-9]{64}$/.test(entry.name) || activeJobIds.has(entry.name)) {
      continue;
    }
    const directory = path.join(tempRoot, entry.name);
    const stats = await fs.lstat(directory);
    if (stats.isSymbolicLink()) {
      throw new Error("Symbolic links are not allowed in media workspaces.");
    }
    if (stats.isDirectory()) {
      total += await getWorkspaceSize({ id: entry.name, directory, tempRoot });
    }
  }
  return total;
}

async function cleanupWorkspaceExcept(workspace, keepPath) {
  const directory = workspacePath(workspace);
  const keep = path.resolve(keepPath);
  if (!isWithinDirectory(directory, keep)) {
    throw new Error("Refusing to preserve a file outside the temporary workspace.");
  }
  const keepStats = await fs.lstat(keep);
  if (!keepStats.isFile() || keepStats.isSymbolicLink()) {
    throw new Error("The media output is not a regular file.");
  }
  const entries = await fs.readdir(directory);
  await Promise.all(
    entries.map(async (entry) => {
      const target = path.join(directory, entry);
      if (path.resolve(target) !== keep) {
        await fs.rm(target, { recursive: true, force: true });
      }
    })
  );
}

async function cleanupWorkspace(workspace) {
  if (!workspace) {
    return;
  }

  const directory = workspacePath(workspace);
  await fs.rm(directory, { recursive: true, force: true });
}

async function cleanupExpiredWorkspaces(activeWorkspaceIds, cutoffTime, options = {}) {
  const tempRoot = resolveTempRoot(options.tempRoot);
  await ensureTempRoot(tempRoot);
  const entries = await fs.readdir(tempRoot, { withFileTypes: true });

  await Promise.all(
    entries.map(async (entry) => {
      if (
        !entry.isDirectory() ||
        !/^[a-f0-9]{64}$/.test(entry.name) ||
        activeWorkspaceIds.has(entry.name)
      ) {
        return;
      }

      const directory = path.join(tempRoot, entry.name);
      const stats = await fs.lstat(directory);
      if (stats.isDirectory() && !stats.isSymbolicLink() && stats.mtimeMs <= cutoffTime) {
        await fs.rm(directory, { recursive: true, force: true });
      }
    })
  );
}

module.exports = {
  cleanupExpiredWorkspaces,
  cleanupWorkspace,
  cleanupWorkspaceExcept,
  createTempFilePath,
  createWorkspace,
  getOrphanedWorkspaceSize,
  getWorkspaceSize,
};
