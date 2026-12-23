# SPDX-FileCopyrightText: 2026 Yle
# SPDX-License-Identifier: Apache-2.0
"""
OGraf SPX Import for DaVinci Resolve Studio 21.

Workspace > Scripts > OGraf_SPX_Import: pick an SPX Pack (.spxpack). Each graphic of its rundowns
becomes a native Resolve title with the rundown's texts, in a new Media Pool bin named after the
rundown: drag it to the timeline and edit it in the Inspector. Nothing is rendered.

Graphics that can't be imported are listed with the reason: realtime-only templates (made for
live playout; Resolve plays only graphics that support non-realtime rendering), graphics not made
for the timeline's size (e.g. a landscape graphic on a vertical timeline), and items without a
graphic.

Needs the OGraf renderer (it reads the pack and writes the titles); the script starts it when it
isn't running. No other Python packages: Resolve's own Python is enough.
"""

import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

# Length of each title when it's put on the timeline, in seconds.
TITLE_SECONDS = 20


def renderer_app(platform=sys.platform, environ=os.environ, which=shutil.which, exists=os.path.exists):
    """Where the renderer installers put the app: Windows .exe, macOS .app bundle, Linux .deb."""
    if platform == "win32":
        return os.path.join(environ.get("ProgramFiles", r"C:\Program Files"), "OGraf NLE", "Renderer", "OGrafRenderer.exe")
    if platform == "darwin":
        return "/Applications/OGraf Renderer.app"
    installed = "/opt/OGraf Renderer/ograf-renderer"
    return installed if exists(installed) else (which("ograf-renderer") or installed)


def renderer_command(app, platform=sys.platform):
    """How to start the app: a macOS .app bundle is opened with `open`, the others run directly."""
    return ["open", app] if platform == "darwin" else [app]


RENDERER_APP = renderer_app()


# ---------------------------------------------------------------- the timeline's shape

def format_for_size(width, height):
    """The OGraf format with the timeline's size (frame rate doesn't matter for titles), or None."""
    if (width, height) == (1920, 1080):
        return "1080p25"
    if (width, height) == (3840, 2160):
        return "2160p25"
    if (width, height) == (1080, 1920):
        return "1080x1920p25"
    if (width, height) == (1080, 1080):
        return "1080x1080p25"
    return None


def describe_size(width, height):
    shape = "vertical" if height > width else "square" if height == width else "landscape"
    return "%dx%d (%s)" % (width, height, shape)


# ---------------------------------------------------------------- renderer service client

class ServiceError(Exception):
    pass


def config_dir():
    if sys.platform == "win32":
        return os.path.join(os.environ.get("APPDATA") or os.path.join(os.path.expanduser("~"), "AppData", "Roaming"), "ograf-nle")
    if sys.platform == "darwin":
        return os.path.join(os.path.expanduser("~"), "Library", "Application Support", "ograf-nle")
    return os.path.join(os.path.expanduser("~"), ".config", "ograf-nle")


def process_running(pid):
    """Is a process with this pid running, as this user? (Windows: running at all.)"""
    try:
        pid = int(pid)
    except (TypeError, ValueError):
        return False
    if pid <= 0:
        return False
    if sys.platform == "win32":
        import ctypes

        k = ctypes.windll.kernel32
        k.OpenProcess.restype = ctypes.c_void_p
        k.OpenProcess.argtypes = [ctypes.c_ulong, ctypes.c_int, ctypes.c_ulong]
        k.GetExitCodeProcess.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_ulong)]
        k.CloseHandle.argtypes = [ctypes.c_void_p]
        h = k.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not h:
            return False
        try:
            code = ctypes.c_ulong()
            return bool(k.GetExitCodeProcess(h, ctypes.byref(code))) and code.value == 259  # STILL_ACTIVE
        finally:
            k.CloseHandle(h)
    try:
        os.kill(pid, 0)
    except OSError:  # gone, or another user's process (PermissionError): not our renderer
        return False
    return True


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect is an error: the token header must never go anywhere but the renderer."""

    def redirect_request(self, *args, **kwargs):
        return None


def default_opener():
    # No proxy either: the renderer is on 127.0.0.1.
    return urllib.request.build_opener(_NoRedirect, urllib.request.ProxyHandler({})).open


class Client(object):
    """The OGraf renderer's localhost service (docs/design.md, section 4.4)."""

    def __init__(self, folder=None, opener=None, running=process_running):
        self.folder = folder or config_dir()
        self.base = None
        self.token = None
        self._open = opener or default_opener()
        self._running = running

    def _info(self):
        path = os.path.join(self.folder, "service.json")
        try:
            with open(path, encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            return None

    def connect(self):
        info = self._info()
        if not info:
            raise ServiceError("The OGraf renderer is not running.")
        url = "http://127.0.0.1:%d" % int(info.get("port") or 47800)
        try:
            with self._open(url + "/api/health", timeout=3) as res:
                health = json.loads(res.read().decode("utf-8"))
        except Exception as e:
            raise ServiceError("The OGraf renderer did not answer (%s)." % e)
        # A killed renderer leaves its service.json behind, and another program may then answer on its
        # port: trust it only when it names the pid in service.json and that process runs (the
        # Media Composer effect's rule, security-test.md V12 and R7).
        pid = info.get("pid")
        if not (isinstance(health, dict) and pid and health.get("pid") == pid and self._running(pid)):
            raise ServiceError("The OGraf renderer is still starting.")
        self.base, self.token = url, info.get("token")

    def api(self, method, path, body=None, query=None, timeout=60):
        if not self.base:
            self.connect()
        qs = urllib.parse.urlencode({k: v for k, v in (query or {}).items() if v not in (None, "")})
        req = urllib.request.Request(self.base + path + ("?" + qs if qs else ""), method=method)
        req.add_header("X-Ograf-Token", self.token or "")
        data = None
        if body is not None and method != "GET":
            data = json.dumps(body).encode("utf-8")
            req.add_header("Content-Type", "application/json")
        try:
            with self._open(req, data, timeout=timeout) as res:
                return json.loads(res.read().decode("utf-8") or "null")
        except urllib.error.HTTPError as e:
            try:
                msg = json.loads(e.read().decode("utf-8")).get("error")
            except Exception:
                msg = None
            if e.code == 401:
                self.base = None  # restarted with a new token
            if e.code == 404 and path.endswith("/resolve-bin"):
                msg = "This OGraf renderer is too old for this script; install the one from the same release."
            raise ServiceError(msg or "HTTP %d for %s %s" % (e.code, method, path))
        except urllib.error.URLError as e:
            self.base = None
            raise ServiceError("The OGraf renderer did not answer: %s" % e.reason)


def ensure_renderer(client, log, wait_seconds=40):
    """Connect, starting the installed renderer app if it isn't running."""
    try:
        client.connect()
        return
    except ServiceError:
        pass
    if not os.path.exists(RENDERER_APP):
        raise ServiceError("The OGraf renderer is not running, and it isn't installed at %s." % RENDERER_APP)
    log("Starting the OGraf renderer...")
    subprocess.Popen(renderer_command(RENDERER_APP), close_fds=True)
    deadline = time.time() + wait_seconds
    while time.time() < deadline:
        time.sleep(1)
        try:
            client.connect()
            return
        except ServiceError:
            pass
    raise ServiceError("The OGraf renderer did not start within %d seconds." % wait_seconds)


# ---------------------------------------------------------------- the import

def timeline_size(project):
    """(width, height, source) of the current timeline, else of the project."""
    tl = project.GetCurrentTimeline()
    src = tl if tl else project
    return int(src.GetSetting("timelineResolutionWidth")), int(src.GetSetting("timelineResolutionHeight")), ('timeline "%s"' % tl.GetName() if tl else "project settings")


def new_bin(media_pool, name):
    """A new bin at the top of the Media Pool, made the current one: "name", or "name (2)" and so on
    when it's taken. Bins from earlier imports are left as they are."""
    root = media_pool.GetRootFolder()
    taken = set(f.GetName() for f in root.GetSubFolderList() or [])
    unique, n = name, 2
    while unique in taken:
        unique, n = "%s (%d)" % (name, n), n + 1
    folder = media_pool.AddSubFolder(root, unique)
    if not folder or not media_pool.SetCurrentFolder(folder):
        raise RuntimeError('Resolve could not create the bin "%s" in the Media Pool.' % unique)
    return folder


def import_titles(media_pool, folder, titles):
    """Import the titles' manifests into the current bin, named as in the rundown. Returns the itemIds
    of those Resolve took."""
    # Plain paths: the {"FilePath": ...} form imports nothing for .ograf.json (Resolve 21.2).
    clips = media_pool.ImportMedia([os.path.join(folder, t["file"]) for t in titles]) or []
    by_file = dict((t["file"], t) for t in titles)
    done = set()
    for clip in clips:
        t = by_file.get(clip.GetName())  # the file name, until it's renamed
        if t:
            clip.SetName(t["name"])
            done.add(t["itemId"])
    return done


def allow_foreground():
    """Windows: let the renderer's file dialog come in front of Resolve (focus-stealing prevention
    otherwise keeps a background app's windows behind the one the user is working in)."""
    if sys.platform != "win32":
        return
    try:
        import ctypes

        ctypes.windll.user32.AllowSetForegroundWindow(-1)  # ASFW_ANY
    except Exception:
        pass


def run(resolve, client=None, log=print, pack_file=None):
    """Returns the report text."""
    client = client or Client()
    project = resolve.GetProjectManager().GetCurrentProject()
    if not project:
        raise RuntimeError("Open a project first.")
    width, height, source = timeline_size(project)
    fmt = format_for_size(width, height)
    log("Size: %s, from the %s." % (describe_size(width, height), source))

    ensure_renderer(client, log)
    log("Pick the SPX Pack in the OGraf renderer's file dialog...")
    if not pack_file:
        allow_foreground()
    res = client.api("POST", "/api/rundowns/import", {"file": pack_file} if pack_file else {}, timeout=600)
    if res.get("cancelled"):
        return "Cancelled: no SPX Pack picked."

    media_pool = project.GetMediaPool()
    report = []
    if not fmt:
        report.append("OGraf graphics are made for 1920x1080, 3840x2160, 1080x1920 and 1080x1080; this timeline is %dx%d, so the graphics' sizes aren't checked." % (width, height))
    total_ok, total_skipped = 0, 0
    for summary in res.get("rundowns") or []:
        rd = client.api("GET", "/api/rundowns/%s" % summary["id"], query={"jobs": summary.get("jobsRef")})
        rundown = rd["rundown"]
        items = [i for i in rundown["items"] if not i.get("removed")]
        out = client.api("POST", "/api/rundowns/%s/resolve-bin" % rundown["id"], {"format": fmt, "seconds": TITLE_SECONDS}, query={"jobs": rd["jobsRef"]})
        titles, skipped = out.get("titles") or [], out.get("skipped") or []
        bin_name = None
        if titles:
            folder = new_bin(media_pool, out["bin"])
            bin_name = folder.GetName()
            done = import_titles(media_pool, out["dir"], titles)
            names = dict((i["itemId"], i.get("name")) for i in items)
            skipped = skipped + [{"itemId": t["itemId"], "name": names.get(t["itemId"]), "why": "Resolve did not import %s." % os.path.join(out["dir"], t["file"])} for t in titles if t["itemId"] not in done]
            titles = [t for t in titles if t["itemId"] in done]
        total_ok += len(titles)
        total_skipped += len(skipped)
        log('Rundown "%s": %d titles.' % (rundown["title"], len(titles)))

        report.append("")
        report.append("%s: %d of %d graphics imported." % (rundown["title"], len(titles), len(items)))
        if bin_name:
            report.append('  Media Pool > bin "%s"' % bin_name)
        index = dict((i["itemId"], i.get("index", 0)) for i in items)
        lines = [(index.get(t["itemId"], 0), "  OK            %s%s" % (t["name"], "  (%s)" % " ".join(t["notes"]) if t.get("notes") else "")) for t in titles]
        lines += [(index.get(s["itemId"], 0), "  NOT IMPORTED  %02d %s: %s" % (index.get(s["itemId"], 0) + 1, s.get("name") or "?", s["why"])) for s in skipped]
        report.extend(text for _, text in sorted(lines, key=lambda x: x[0]))

    report.insert(
        0,
        "OGraf SPX import for a %s timeline: %d imported, %d not imported.\n"
        "Drag the titles from the bin to the timeline (%d s each) and edit the texts in the Inspector."
        % (describe_size(width, height), total_ok, total_skipped, TITLE_SECONDS),
    )
    return "\n".join(report)


# ---------------------------------------------------------------- entry point

def show_report(text):
    """A window with the report when run from Resolve's Scripts menu; the Console otherwise."""
    print(text)
    g = globals()
    fu, bmd = g.get("fusion") or g.get("fu"), g.get("bmd")
    if not (fu and bmd):
        return
    try:
        ui = fu.UIManager
        disp = bmd.UIDispatcher(ui)
        win = disp.AddWindow(
            {"ID": "OGrafImport", "WindowTitle": "OGraf SPX Import", "Geometry": [200, 200, 760, 420], "WindowFlags": {"Window": True, "WindowStaysOnTopHint": True}},
            ui.VGroup([ui.TextEdit({"ID": "Report", "ReadOnly": True, "PlainText": text}), ui.HGroup({"Weight": 0}, [ui.HGap(0, 1), ui.Button({"ID": "OK", "Text": "OK"})])]),
        )

        def close(ev):
            disp.ExitLoop()

        win.On.OGrafImport.Close = close
        win.On.OK.Clicked = close
        win.Show()
        try:
            win.Raise()
            win.ActivateWindow()
        except Exception:
            pass
        disp.RunLoop()
        win.Hide()
    except Exception as e:
        print("(Could not show the report window: %s)" % e)


def main():
    g = globals()
    res = g.get("resolve")
    if res is None:
        import DaVinciResolveScript as dvr  # noqa: E402 (outside Resolve: Resolve's Python or the env vars)

        res = dvr.scriptapp("Resolve")
    if res is None:
        print("DaVinci Resolve is not running (or external scripting is off in Preferences > System > General).")
        return
    try:
        text = run(res, pack_file=sys.argv[1] if len(sys.argv) > 1 and sys.argv[1].endswith(".spxpack") else None)
    except (ServiceError, RuntimeError, ValueError) as e:
        text = "OGraf SPX import stopped: %s" % e
    except (KeyError, TypeError, AttributeError) as e:  # e.g. a reply that isn't what the renderer sends
        text = "OGraf SPX import stopped: unexpected error (%s: %s)." % (type(e).__name__, e)
    show_report(text)


if __name__ == "__main__":
    main()
