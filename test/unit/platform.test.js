const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const platform = require("../../src/utils/platform");

test("platform: OS detection helpers respect platform overrides", () => {
    assert.equal(platform.isWindows("win32"), true);
    assert.equal(platform.isLinux("win32"), false);
    assert.equal(platform.isMacOS("win32"), false);

    assert.equal(platform.isLinux("linux"), true);
    assert.equal(platform.isMacOS("darwin"), true);
});

test("platform: executable extensions are platform-aware", () => {
    assert.equal(platform.getExecutableExtension("win32"), ".exe");
    assert.equal(platform.getExecutableExtension("linux"), "");
    assert.equal(platform.getExecutableExtension("darwin"), "");

    assert.equal(platform.withExecutableExtension("app", "win32"), "app.exe");
    assert.equal(platform.withExecutableExtension("app.exe", "win32"), "app.exe");
    assert.equal(platform.withExecutableExtension("app", "linux"), "app");
});

test("platform: PATH delimiter and prependToPath handle Windows and POSIX", () => {
    assert.equal(platform.getPathDelimiter("win32"), ";");
    assert.equal(platform.getPathDelimiter("linux"), ":");

    const winEnv = { Path: "C:\\Windows\\System32" };
    const updatedWin = platform.prependToPath(winEnv, "C:\\msys64\\ucrt64\\bin", "win32");
    assert.equal(updatedWin.Path, "C:\\msys64\\ucrt64\\bin;C:\\Windows\\System32");
    assert.equal(winEnv.Path, "C:\\Windows\\System32");

    const posixEnv = { PATH: "/usr/bin:/bin" };
    const updatedPosix = platform.prependToPath(posixEnv, "/usr/local/bin", "linux");
    assert.equal(updatedPosix.PATH, "/usr/local/bin:/usr/bin:/bin");
});

test("platform: getPathEntries strips quotes and empty entries", () => {
    const entries = platform.getPathEntries({ PATH: '"C:\\Tool A";;C:\\Tool B;' }, "win32");
    assert.deepEqual(entries, ["C:\\Tool A", "C:\\Tool B"]);
});

test("platform: findInPath locates existing executables in PATH", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "smart-f5-path-"));
    try {
        const exeName = platform.withExecutableExtension("mytool");
        const exePath = path.join(tmpDir, exeName);
        fs.writeFileSync(exePath, "echo hi\n", { mode: 0o755 });

        const found = platform.findInPath("mytool", { PATH: `${tmpDir}${path.delimiter}${tmpDir}` });
        assert.deepEqual(found, [exePath]);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("platform: getToolchainSearchPaths isolates OS-specific directories", () => {
    const win = platform.getToolchainSearchPaths("win32");
    const lin = platform.getToolchainSearchPaths("linux");
    const mac = platform.getToolchainSearchPaths("darwin");

    assert.ok(win.cpp.some((p) => p.includes("msys64")));
    assert.ok(!lin.cpp.some((p) => p.includes("msys64")));
    assert.ok(mac.javaRoots.includes("/Library/Java/JavaVirtualMachines"));
});
