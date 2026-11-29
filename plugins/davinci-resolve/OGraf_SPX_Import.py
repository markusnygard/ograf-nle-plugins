# SPDX-FileCopyrightText: 2026 Yle
# SPDX-License-Identifier: Apache-2.0
"""
OGraf SPX Import for DaVinci Resolve Studio 21.

Workspace > Scripts > OGraf_SPX_Import: pick an SPX Pack (.spxpack). Each graphic of its rundowns
becomes a native Resolve title with the rundown's texts (editable in the Inspector), on a timeline
of its own in the open project: "OGraf SPX - <project> <rundown>". Nothing is rendered.

The titles belong to that project only: Effects > Titles stays clean. Resolve lists every title
in its templates folder in every project, so the renderer writes them there only for a moment;
once they are on the timeline, their files move to a folder Resolve doesn't list
("OGraf SPX Titles/<Resolve project>/<timeline>") and the clips point there. If that fails, the
titles stay in Effects > Titles > "OGraf SPX - ...", as in earlier versions.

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

# Length of each title, in seconds: it can be trimmed shorter on the timeline, not made longer.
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


class Client(object):
    """The OGraf renderer's localhost service (docs/design.md, section 4.4)."""

    def __init__(self, folder=None, opener=None):
        self.folder = folder or config_dir()
        self.base = None
        self.token = None
        self._open = opener or urllib.request.urlopen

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
        # A killed renderer leaves its service.json behind: only trust the token of the process that answers.
        if health.get("pid") and info.get("pid") and health["pid"] != info["pid"]:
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
            if e.code == 404 and path.endswith("/resolve-titles"):
                msg = "This OGraf renderer is too old for Resolve titles; install the latest version."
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


# ---------------------------------------------------------------- the titles in the project

def titles_store(platform=sys.platform, environ=os.environ, home=os.path.expanduser("~")):
    """Where the project titles' files live: next to Resolve's Fusion folder, not inside its
    Templates folder (Resolve lists everything there under Effects > Titles in every project)."""
    if platform == "win32":
        return os.path.join(environ.get("APPDATA") or os.path.join(home, "AppData", "Roaming"), "Blackmagic Design", "DaVinci Resolve", "Support", "OGraf SPX Titles")
    if platform == "darwin":
        return os.path.join(home, "Library", "Application Support", "Blackmagic Design", "DaVinci Resolve", "OGraf SPX Titles")
    return os.path.join(home, ".local", "share", "DaVinciResolve", "OGraf SPX Titles")


def safe_name(s, max_len=80):
    """A file or folder name (and a valid timeline name): same rules as the renderer's safeName."""
    out = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', " ", str(s or ""))
    out = re.sub(r"\s+", " ", out).strip()[:max_len]
    out = re.sub(r"[. ]+$", "", out)
    return out or "untitled"


TITLE_EXT = ".ograf.json"


class PlaceError(Exception):
    pass


def timeline_names(project):
    return set(project.GetTimelineByIndex(i).GetName() for i in range(1, int(project.GetTimelineCount() or 0) + 1))


def free_name(base, taken):
    """base, "base 2", "base 3"... the first one taken() says no to."""
    name, n = base, 2
    while taken(name):
        name, n = "%s %d" % (base, n), n + 1
    return name


def place_in_project(project, out, size_from=None, store=None):
    """
    Put a rundown's titles (the renderer's resolve-titles answer: a category folder in Resolve's
    titles) on a new timeline of the project, in rundown order, and move their files out of the
    Effects library into the store. Returns (timeline name, folder). On failure everything is
    undone (the titles stay in the Effects library) and PlaceError is raised.
    """
    src = out.get("dir")
    files = [t["file"] for t in out.get("titles") or []]
    if not src or not files:
        raise PlaceError("No titles to place.")
    folder_of_project = os.path.join(store or titles_store(), safe_name(project.GetName()))
    names = timeline_names(project)
    name = free_name(safe_name(out.get("category") or "OGraf SPX"), lambda n: n in names or os.path.exists(os.path.join(folder_of_project, n)))
    dest = os.path.join(folder_of_project, name)

    pool = project.GetMediaPool()
    prev = project.GetCurrentTimeline()
    tl = pool.CreateEmptyTimeline(name)
    if not tl:
        raise PlaceError('Could not create the timeline "%s".' % name)
    moved = False
    try:
        if size_from:  # same size and rate as the timeline the import was started from
            tl.SetSetting("useCustomSettings", "1")
            for key in ("timelineResolutionWidth", "timelineResolutionHeight", "timelineFrameRate"):
                value = size_from.GetSetting(key)
                if value not in (None, ""):
                    tl.SetSetting(key, str(value))
        project.SetCurrentTimeline(tl)
        # Each title goes in at the playhead and pushes what's there to the right: last one first.
        start = tl.GetStartTimecode()
        items = {}
        for f in reversed(files):
            tl.SetCurrentTimecode(start)
            item = tl.InsertFusionTitleIntoTimeline(f)
            if not item:
                raise PlaceError('Resolve did not find the title "%s" (a Resolve restart may help; then import again).' % f)
            item.SetName(f[: -len(TITLE_EXT)] if f.endswith(TITLE_EXT) else f)
            items[f] = item
        os.makedirs(folder_of_project, exist_ok=True)
        shutil.move(src, dest)
        moved = True
        for f, item in items.items():
            tool = item.GetFusionCompByIndex(1).FindToolByID("OGrafLoader") if item.GetFusionCompCount() else None
            if not tool:
                raise PlaceError('The title "%s" is not an OGraf title in Resolve.' % f)
            tool.SetInput("TemplatePath", os.path.join(dest, f))
        return name, dest
    except Exception:
        if moved:
            shutil.move(dest, src)
        if prev:
            project.SetCurrentTimeline(prev)
            prev = None
        pool.DeleteTimelines([tl])
        raise
    finally:
        if prev:
            project.SetCurrentTimeline(prev)


# ---------------------------------------------------------------- the import

def timeline_size(project):
    """(width, height, source) of the current timeline, else of the project."""
    tl = project.GetCurrentTimeline()
    src = tl if tl else project
    return int(src.GetSetting("timelineResolutionWidth")), int(src.GetSetting("timelineResolutionHeight")), ('timeline "%s"' % tl.GetName() if tl else "project settings")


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


def run(resolve, client=None, log=print, pack_file=None, store=None):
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

    report = []
    if not fmt:
        report.append("OGraf graphics are made for 1920x1080, 3840x2160, 1080x1920 and 1080x1080; this timeline is %dx%d, so the graphics' sizes aren't checked." % (width, height))
    total_ok, total_skipped = 0, 0
    in_library = False
    size_from = project.GetCurrentTimeline()
    for summary in res.get("rundowns") or []:
        rd = client.api("GET", "/api/rundowns/%s" % summary["id"], query={"jobs": summary.get("jobsRef")})
        rundown = rd["rundown"]
        items = [i for i in rundown["items"] if not i.get("removed")]
        out = client.api("POST", "/api/rundowns/%s/resolve-titles" % rundown["id"], {"format": fmt, "seconds": TITLE_SECONDS}, query={"jobs": rd["jobsRef"]})
        titles, skipped = out.get("titles") or [], out.get("skipped") or []
        total_ok += len(titles)
        total_skipped += len(skipped)
        log('Rundown "%s": %d titles.' % (rundown["title"], len(titles)))

        report.append("")
        report.append("%s: %d of %d graphics imported." % (rundown["title"], len(titles), len(items)))
        if titles:
            try:
                timeline, _ = place_in_project(project, out, size_from=size_from, store=store)
                report.append('  Timeline "%s" in this project (Media Pool)' % timeline)
            except Exception as e:
                in_library = True
                report.append('  Effects > Titles > "%s" (could not put them on a timeline: %s)' % (out["category"], e))
        index = dict((i["itemId"], i.get("index", 0)) for i in items)
        lines = [(index.get(t["itemId"], 0), "  OK            %s%s" % (t["name"], "  (%s)" % " ".join(t["notes"]) if t.get("notes") else "")) for t in titles]
        lines += [(index.get(s["itemId"], 0), "  NOT IMPORTED  %02d %s: %s" % (index.get(s["itemId"], 0) + 1, s.get("name") or "?", s["why"])) for s in skipped]
        report.extend(text for _, text in sorted(lines, key=lambda x: x[0]))

    report.insert(
        0,
        "OGraf SPX import for a %s timeline: %d imported, %d not imported.\n"
        "Each rundown is a timeline of this project: copy its titles to your edit. Titles are %d s long; trim them on the timeline."
        % (describe_size(width, height), total_ok, total_skipped, TITLE_SECONDS)
        + ("\nTitles left in Effects > Titles may need a Resolve restart to show up." if in_library else ""),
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
    show_report(text)


if __name__ == "__main__":
    main()
