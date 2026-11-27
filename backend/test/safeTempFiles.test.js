const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {
  cleanupExpiredWorkspaces,
  cleanupWorkspace,
  createTempFilePath,
  createWorkspace,
  getOrphanedWorkspaceSize,
  getWorkspaceSize,
} = require("../src/utils/safeTempFiles");

async function createTestRoot(t) {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "downly-safe-temp-test-"));
  t.after(() => fs.rm(tempRoot, { recursive: true, force: true }));
  return tempRoot;
}

test("creates random workspace files and refuses client-shaped paths", async (t) => {
  const tempRoot = await createTestRoot(t);
  const jobId = crypto.randomBytes(32).toString("hex");
  const workspace = await createWorkspace(jobId, { tempRoot });
  try {
    const filePath = createTempFilePath(workspace, ".source");
    assert.equal(path.dirname(filePath), workspace.directory);
    assert.match(path.basename(filePath), /^[a-f0-9]{32}\.source$/);
    await assert.rejects(
      createWorkspace("..\\outside", { tempRoot }),
      /Invalid internal job identifier/
    );
    await assert.rejects(
      cleanupWorkspace({ id: jobId, directory: path.join(os.tmpdir(), "outside") }),
      /unexpected temporary directory/
    );
  } finally {
    await cleanupWorkspace(workspace);
  }
});

test("skips a child file that disappears and accounts for remaining files", async (t) => {
  const tempRoot = await createTestRoot(t);
  const workspace = await createWorkspace(crypto.randomBytes(32).toString("hex"), { tempRoot });
  const vanishedPath = path.join(workspace.directory, "vanished.mp4");
  const remainingPath = path.join(workspace.directory, "remaining.mp4");
  const originalReaddir = fs.readdir.bind(fs);
  let removed = false;
  await fs.writeFile(vanishedPath, Buffer.alloc(13));
  await fs.writeFile(remainingPath, Buffer.alloc(29));
  t.mock.method(fs, "readdir", async (target, ...args) => {
    const entries = await originalReaddir(target, ...args);
    if (path.resolve(target) === path.resolve(workspace.directory) && !removed) {
      await fs.unlink(vanishedPath);
      removed = true;
    }
    return entries;
  });

  try {
    assert.equal(await getWorkspaceSize(workspace), 29);
    assert.equal(removed, true);
  } finally {
    await cleanupWorkspace(workspace);
  }
});

test("skips a child directory that disappears before recursive lstat", async (t) => {
  const tempRoot = await createTestRoot(t);
  const workspace = await createWorkspace(crypto.randomBytes(32).toString("hex"), { tempRoot });
  const vanishedDirectory = path.join(workspace.directory, "vanished");
  const remainingPath = path.join(workspace.directory, "remaining.mp4");
  const originalReaddir = fs.readdir.bind(fs);
  let removed = false;
  await fs.mkdir(vanishedDirectory);
  await fs.writeFile(path.join(vanishedDirectory, "nested.mp4"), Buffer.alloc(17));
  await fs.writeFile(remainingPath, Buffer.alloc(31));
  t.mock.method(fs, "readdir", async (target, ...args) => {
    const entries = await originalReaddir(target, ...args);
    if (path.resolve(target) === path.resolve(workspace.directory) && !removed) {
      await fs.rm(vanishedDirectory, { recursive: true });
      removed = true;
    }
    return entries;
  });

  try {
    assert.equal(await getWorkspaceSize(workspace), 31);
    assert.equal(removed, true);
  } finally {
    await cleanupWorkspace(workspace);
  }
});

test("fails if the workspace root disappears during size calculation", async (t) => {
  const tempRoot = await createTestRoot(t);
  const workspace = await createWorkspace(crypto.randomBytes(32).toString("hex"), { tempRoot });
  const originalReaddir = fs.readdir.bind(fs);
  let removed = false;
  t.mock.method(fs, "readdir", async (target, ...args) => {
    const entries = await originalReaddir(target, ...args);
    if (path.resolve(target) === path.resolve(workspace.directory) && !removed) {
      await fs.rm(workspace.directory, { recursive: true });
      removed = true;
    }
    return entries;
  });

  try {
    await assert.rejects(getWorkspaceSize(workspace), { code: "ENOENT" });
    assert.equal(removed, true);
  } finally {
    await cleanupWorkspace(workspace);
  }
});

test("propagates EACCES and other unexpected child lstat errors", async (t) => {
  const tempRoot = await createTestRoot(t);
  const originalLstat = fs.lstat.bind(fs);
  let childPath;
  let errorCode;
  t.mock.method(fs, "lstat", async (target, ...args) => {
    if (target === childPath) {
      const error = new Error("simulated filesystem failure");
      error.code = errorCode;
      throw error;
    }
    return originalLstat(target, ...args);
  });

  for (const code of ["EACCES", "EIO"]) {
    const workspace = await createWorkspace(crypto.randomBytes(32).toString("hex"), { tempRoot });
    childPath = path.join(workspace.directory, "file.mp4");
    errorCode = code;
    await fs.writeFile(childPath, "mock-media");
    try {
      await assert.rejects(
        getWorkspaceSize(workspace),
        (error) => error.code === code
      );
    } finally {
      await cleanupWorkspace(workspace);
    }
  }
});

test("removes expired workspaces and preserves active workspaces", async (t) => {
  const tempRoot = await createTestRoot(t);
  const expiredId = crypto.randomBytes(32).toString("hex");
  const activeId = crypto.randomBytes(32).toString("hex");
  const expired = await createWorkspace(expiredId, { tempRoot });
  const active = await createWorkspace(activeId, { tempRoot });
  const oldTime = new Date(Date.now() - 2 * 60 * 60 * 1000);
  await fs.utimes(expired.directory, oldTime, oldTime);
  await fs.utimes(active.directory, oldTime, oldTime);

  try {
    await cleanupExpiredWorkspaces(new Set([activeId]), Date.now() - 60 * 60 * 1000, {
      tempRoot,
    });
    await assert.rejects(fs.stat(expired.directory), { code: "ENOENT" });
    assert((await fs.stat(active.directory)).isDirectory());
  } finally {
    await cleanupWorkspace(active);
  }
});

test("retries root initialization after a failed mkdir", async (t) => {
  const modulePath = require.resolve("../src/utils/safeTempFiles");
  const originalCachedModule = require.cache[modulePath];
  const originalMkdir = fs.mkdir;
  const rootDirectory = await createTestRoot(t);
  let workspace;
  let rootInitializationAttempts = 0;

  delete require.cache[modulePath];
  const isolatedSafeTempFiles = require("../src/utils/safeTempFiles");

  t.after(() => {
    delete require.cache[modulePath];
    require.cache[modulePath] = originalCachedModule;
  });

  t.mock.method(fs, "mkdir", async (target, options) => {
    if (path.resolve(target) === path.resolve(rootDirectory)) {
      rootInitializationAttempts += 1;
      if (rootInitializationAttempts === 1) {
        throw new Error("simulated root initialization failure");
      }
    }
    return originalMkdir(target, options);
  });

  const jobId = crypto.randomBytes(32).toString("hex");

  await assert.rejects(
    isolatedSafeTempFiles.createWorkspace(jobId, { tempRoot: rootDirectory }),
    /simulated root initialization failure/
  );

  workspace = await isolatedSafeTempFiles.createWorkspace(jobId, { tempRoot: rootDirectory });

  try {
    assert.equal(rootInitializationAttempts, 2);
    assert.equal(path.dirname(workspace.directory), rootDirectory);
  } finally {
    await isolatedSafeTempFiles.cleanupWorkspace(workspace);
  }
});

test("isolates workspaces inside an injected tempRoot and rejects invalid tempRoot paths", async (t) => {
  const customRoot = await fs.mkdtemp(path.join(os.tmpdir(), "downly-custom-root-"));
  t.after(() => fs.rm(customRoot, { recursive: true, force: true }));

  await assert.rejects(
    createWorkspace(crypto.randomBytes(32).toString("hex"), { tempRoot: "relative-root" }),
    /unexpected temporary directory/
  );

  const activeId = crypto.randomBytes(32).toString("hex");
  const orphanId = crypto.randomBytes(32).toString("hex");
  const activeWorkspace = await createWorkspace(activeId, { tempRoot: customRoot });
  const orphanWorkspace = await createWorkspace(orphanId, { tempRoot: customRoot });
  await fs.writeFile(path.join(orphanWorkspace.directory, "orphan.mp3"), Buffer.alloc(123));

  assert.equal(path.dirname(activeWorkspace.directory), path.resolve(customRoot));
  assert.equal(
    await getOrphanedWorkspaceSize(new Set([activeId]), { tempRoot: customRoot }),
    123
  );

  const oldTime = new Date(Date.now() - 2 * 60 * 60 * 1000);
  await fs.utimes(orphanWorkspace.directory, oldTime, oldTime);
  await cleanupExpiredWorkspaces(new Set([activeId]), Date.now() - 60 * 60 * 1000, {
    tempRoot: customRoot,
  });
  await assert.rejects(fs.stat(orphanWorkspace.directory), { code: "ENOENT" });
  assert((await fs.stat(activeWorkspace.directory)).isDirectory());
});
