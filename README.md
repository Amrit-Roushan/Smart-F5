# Smart F5 for VS Code

**Smart F5** provides a zero-configuration, instant build and run workflow for **15 languages**: **C, C++, Java, Python, JavaScript, TypeScript, Go, Rust, C#, PHP, Kotlin, Swift, Ruby, R, and Dart**.

Simply open any supported source file and press `F5` (or `Ctrl+F5`), click the editor title **▶ Run** button, or click **▶ Smart F5** in the status bar.

---

## Supported Languages & Prerequisites

| Language | Extensions | Toolchain / Runtime | Execution Model |
| --- | --- | --- | --- |
| **C** | `.c` | `gcc` / `clang` | Single-file compile & run |
| **C++** | `.cpp`, `.cc`, `.cxx` | `g++` / `clang++` | Single-file compile & run |
| **Java** | `.java` | JDK (`javac` & `java`) | Single-file compile & run (supports packages) |
| **Python** | `.py` | `python` / `python3` | Direct execution (`-u`) |
| **JavaScript** | `.js`, `.mjs`, `.cjs` | Node.js (`node`) | Direct execution |
| **TypeScript** | `.ts`, `.mts`, `.cts` | Installed `tsx` or `ts-node` | Direct execution (never invokes `npx` or auto-downloads) |
| **Go** | `.go` | Go toolchain (`go`) | Single-file `go run <file.go>` |
| **Rust** | `.rs` | Rust compiler (`rustc`) | Single-file `rustc` compile & run |
| **C#** | `.cs` | .NET 10+ SDK (`dotnet`) | Single-file `dotnet run <file.cs>` (.NET 10+ file-based apps) |
| **PHP** | `.php` | PHP CLI (`php`) | Direct execution |
| **Kotlin** | `.kt`, `.kts` | `kotlinc` + Java (`java`) | `.kt`: `kotlinc -include-runtime -d <jar>` + `java -jar`; `.kts`: `kotlinc -script` |
| **Swift** | `.swift` | Swift toolchain (`swift`) | Direct execution (built-in on macOS; requires Swift install on Windows/Linux) |
| **Ruby** | `.rb` | Ruby interpreter (`ruby`) | Direct execution |
| **R** | `.r`, `.R` | R runtime (`Rscript`) | Direct execution |
| **Dart** | `.dart` | Dart SDK (`dart`) | Single-file `dart run <file.dart>` |

> **Single-File Scope & Limitations:** Smart F5 executes the currently active single file. Multi-file project workflows are **not** implemented yet — including CMake/Make C/C++ builds, Maven/Gradle Java or Kotlin projects, `go.mod` Go modules, `Cargo.toml` Rust crates, `.csproj`/`.sln` C# projects (and .NET 9 or earlier SDKs), `Package.swift` Swift packages, and `pubspec.yaml` / Flutter Dart projects. TypeScript requires an explicitly installed `tsx` or `ts-node` runner and never runs `npx` or downloads packages automatically.

---

## Features

- ⚡ **Zero Setup**: No `.vscode/launch.json` or `tasks.json` required.
- 🔍 **Auto-Toolchain Detection**: Automatically discovers installed compilers and runtimes, or lets you override any path in settings.
- 🖥️ **Output Channel & Interactive Terminal Modes**: Streams output to the `Smart F5` Output Channel by default, or set `"smartF5.runInTerminal": true` to run in VS Code's Integrated Terminal for interactive `stdin`.
- 📁 **Custom Build Output Directory**: Set `"smartF5.buildOutputDir"` (supports `${workspaceFolder}`, `${fileDirname}`, `${fileBasenameNoExtension}`) to keep compiled C, C++, Java, Rust, and Kotlin `.jar` artifacts out of your source folder.
- 🛑 **Reliable Stop**: Press `Shift+F5` (when not debugging) to cancel pending detection, builds, or running process trees.

---

## Keybindings & Commands

| Key | Command | Action |
| --- | --- | --- |
| `F5` / `Ctrl+F5` | `smart-f5.run` | Build & Run the active supported file |
| `Shift+F5` | `smart-f5.stop` | Stop active Smart F5 build/run (does not override debugger `Shift+F5`) |
| *Command Palette* | `smart-f5.detectTools` | Inspect all detected compilers and runtimes |

---

## Configuration

- `smartF5.saveBeforeRun` (`boolean`, default `true`)
- `smartF5.runInTerminal` (`boolean`, default `false`)
- `smartF5.buildOutputDir` (`string`, default `""`)
- `smartF5.env` (`object`, default `{}`)
- Optional tool paths (`""` = auto-detect): `cCompilerPath`, `cppCompilerPath`, `javaCompilerPath`, `javaRuntimePath`, `pythonPath`, `nodePath`, `typescriptRunnerPath`, `goPath`, `rustCompilerPath`, `dotnetPath`, `phpPath`, `kotlinCompilerPath`, `swiftPath`, `rubyPath`, `rscriptPath`, `dartPath`
- Additive argument arrays (`[]`): `cCppCompilerArgs`, `javaCompilerArgs`, `pythonArgs`, `nodeArgs`, `typescriptArgs`, `goArgs`, `rustCompilerArgs`, `csharpArgs`, `phpArgs`, `kotlinCompilerArgs`, `swiftArgs`, `rubyArgs`, `rArgs`, `dartArgs`

---

## Packaging & Testing

```powershell
npm test
npm run test:integration
npm run package
```
