# SPDX-FileCopyrightText: 2026 Yle
# SPDX-License-Identifier: Apache-2.0
"""
Tests for "OGraf_SPX_Import.py", with a fake Resolve and a fake renderer.
  python -m unittest discover -s plugins/davinci-resolve/test
"""

import importlib.util
import os
import shutil
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("ograf_spx_import", os.path.join(HERE, "..", "OGraf_SPX_Import.py"))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class Sizes(unittest.TestCase):
    def test_format_for_size(self):
        self.assertEqual(m.format_for_size(1920, 1080), "1080p25")
        self.assertEqual(m.format_for_size(3840, 2160), "2160p25")
        self.assertEqual(m.format_for_size(1080, 1920), "1080x1920p25")
        self.assertEqual(m.format_for_size(1080, 1080), "1080x1080p25")
        self.assertIsNone(m.format_for_size(1280, 720))

    def test_describe(self):
        self.assertEqual(m.describe_size(1080, 1920), "1080x1920 (vertical)")


class RendererApp(unittest.TestCase):
    def test_windows(self):
        app = m.renderer_app("win32", {"ProgramFiles": r"C:\Program Files"})
        self.assertTrue(app.endswith(os.path.join("OGraf NLE", "Renderer", "OGrafRenderer.exe")))
        self.assertEqual(m.renderer_command(app, "win32"), [app])

    def test_mac_opens_the_bundle(self):
        app = m.renderer_app("darwin")
        self.assertEqual(app, "/Applications/OGraf Renderer.app")
        self.assertEqual(m.renderer_command(app, "darwin"), ["open", app])

    def test_linux_deb_then_path(self):
        deb = "/opt/OGraf Renderer/ograf-renderer"
        self.assertEqual(m.renderer_app("linux", exists=lambda p: p == deb, which=lambda n: None), deb)
        self.assertEqual(m.renderer_app("linux", exists=lambda p: False, which=lambda n: "/usr/local/bin/" + n), "/usr/local/bin/ograf-renderer")
        self.assertEqual(m.renderer_app("linux", exists=lambda p: False, which=lambda n: None), deb)
        self.assertEqual(m.renderer_command(deb, "linux"), [deb])


class FakeTool(object):
    def __init__(self, path):
        self.inputs = {"TemplatePath": path}

    def SetInput(self, k, v):
        self.inputs[k] = v
        return True


class FakeComp(object):
    def __init__(self, tool):
        self.tool = tool

    def FindToolByID(self, reg_id):
        return self.tool if reg_id == "OGrafLoader" else None


class FakeItem(object):
    def __init__(self, title, start):
        self.name = title
        self.start = start
        self.tool = FakeTool("Templates:\\Edit\\Titles\\" + title)

    def SetName(self, n):
        self.name = n
        return True

    def GetFusionCompCount(self):
        return 1

    def GetFusionCompByIndex(self, i):
        return FakeComp(self.tool)


class FakeTimeline(object):
    """Like Resolve: a title goes in at the playhead, pushing later clips right; the playhead ends after it."""

    FRAMES = 500

    def __init__(self, name, w=1920, h=1080, library=None):
        self.name = name
        self.s = {"timelineResolutionWidth": str(w), "timelineResolutionHeight": str(h), "timelineFrameRate": "25"}
        self.items = []
        self.playhead = 0
        self.library = library

    def GetName(self):
        return self.name

    def GetSetting(self, k):
        return self.s[k]

    def SetSetting(self, k, v):
        self.s[k] = v
        return True

    def GetStartTimecode(self):
        return "01:00:00:00"

    def SetCurrentTimecode(self, tc):
        self.playhead = 0
        return True

    def InsertFusionTitleIntoTimeline(self, title):
        if self.library is not None and not os.path.exists(os.path.join(self.library(), title)):
            return None
        for it in self.items:
            if it.start >= self.playhead:
                it.start += self.FRAMES
        item = FakeItem(title, self.playhead)
        self.items.append(item)
        self.playhead += self.FRAMES
        return item


class FakePool(object):
    def __init__(self, project):
        self.p = project

    def CreateEmptyTimeline(self, name):
        if name in [t.name for t in self.p.timelines]:
            return None
        tl = FakeTimeline(name, library=self.p.library)
        self.p.timelines.append(tl)
        return tl

    def DeleteTimelines(self, tls):
        self.p.timelines = [t for t in self.p.timelines if t not in tls]
        return True


class FakeProject(object):
    def __init__(self, timeline, library=None):
        self.tl = timeline
        self.timelines = [timeline] if timeline else []
        self.library = library

    def GetName(self):
        return "My: project"

    def GetCurrentTimeline(self):
        return self.tl

    def SetCurrentTimeline(self, tl):
        self.tl = tl
        return True

    def GetTimelineCount(self):
        return len(self.timelines)

    def GetTimelineByIndex(self, i):
        return self.timelines[i - 1]

    def GetMediaPool(self):
        return FakePool(self)


class FakeResolve(object):
    def __init__(self, project):
        self.p = project

    def GetProjectManager(self):
        return self

    def GetCurrentProject(self):
        return self.p


class FakeClient(object):
    """One rundown: item 1 a title, 2 realtime-only, 3 no graphic. Writes the title like the renderer does."""

    def __init__(self, titles_dir):
        self.bodies = {}
        self.titles_dir = titles_dir

    def connect(self):
        pass

    def api(self, method, path, body=None, query=None, timeout=60):
        self.bodies[path] = body
        if path == "/api/rundowns/import":
            return {"rundowns": [{"id": "spx-p-r", "jobsRef": "local"}]}
        if path == "/api/rundowns/spx-p-r":
            items = [{"itemId": str(n), "index": n - 1, "name": name} for n, name in ((1, "LIVE"), (2, "Murph"), (3, "Ghost"))]
            return {"jobsRef": "local", "rundown": {"id": "spx-p-r", "title": "p / r", "items": items}}
        if path == "/api/rundowns/spx-p-r/resolve-titles":
            d = os.path.join(self.titles_dir, "OGraf SPX - p r")
            os.makedirs(os.path.join(d, "Pack"), exist_ok=True)
            for f in ("01 LIVE.ograf.json", os.path.join("Pack", "graphic.mjs")):
                with open(os.path.join(d, f), "w") as fh:
                    fh.write("{}")
            return {
                "category": "OGraf SPX - p r",
                "dir": d,
                "titles": [{"itemId": "1", "name": "01 LIVE", "file": "01 LIVE.ograf.json", "notes": []}],
                "skipped": [{"itemId": "3", "name": "Ghost", "why": "No graphic."}, {"itemId": "2", "name": "Murph", "why": "Made for live playout only."}],
            }
        raise AssertionError(path)


class TempDirs(unittest.TestCase):
    """Every folder is a temp one: never Resolve's real titles or store."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.titles = os.path.join(self.tmp, "Titles")
        self.store = os.path.join(self.tmp, "Store")
        os.makedirs(self.titles)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def library(self):
        return os.path.join(self.titles, "OGraf SPX - p r")

    def project(self, w, h):
        return FakeProject(FakeTimeline("Edit", w, h), library=self.library)

    def run_import(self, project):
        client = FakeClient(self.titles)
        text = m.run(FakeResolve(project), client, log=lambda s: None, pack_file="x.spxpack", store=self.store)
        return client, text


class Run(TempDirs):
    def test_report(self):
        client, text = self.run_import(self.project(1080, 1920))
        self.assertEqual(client.bodies["/api/rundowns/spx-p-r/resolve-titles"], {"format": "1080x1920p25", "seconds": m.TITLE_SECONDS})
        self.assertIn("1 imported, 2 not imported", text)
        self.assertIn('Timeline "OGraf SPX - p r" in this project', text)
        self.assertNotIn("Effects > Titles >", text)
        lines = [l.strip() for l in text.splitlines() if l.startswith("  ") and "Timeline" not in l]
        self.assertEqual(lines, ["OK            01 LIVE", "NOT IMPORTED  02 Murph: Made for live playout only.", "NOT IMPORTED  03 Ghost: No graphic."])

    def test_titles_leave_the_effects_library(self):
        project = self.project(1080, 1920)
        self.run_import(project)
        self.assertEqual(os.listdir(self.titles), [])
        dest = os.path.join(self.store, "My project", "OGraf SPX - p r")
        self.assertTrue(os.path.exists(os.path.join(dest, "Pack", "graphic.mjs")))
        self.assertEqual(project.GetCurrentTimeline().name, "Edit")  # the editor's timeline stays open
        tl = [t for t in project.timelines if t.name == "OGraf SPX - p r"][0]
        self.assertEqual((tl.s["timelineResolutionWidth"], tl.s["timelineResolutionHeight"], tl.s["useCustomSettings"]), ("1080", "1920", "1"))
        self.assertEqual([(i.name, i.tool.inputs["TemplatePath"]) for i in tl.items], [("01 LIVE", os.path.join(dest, "01 LIVE.ograf.json"))])

    def test_importing_again_makes_a_new_timeline(self):
        project = self.project(1920, 1080)
        self.run_import(project)
        _, text = self.run_import(project)
        self.assertIn('Timeline "OGraf SPX - p r 2"', text)
        self.assertTrue(os.path.isdir(os.path.join(self.store, "My project", "OGraf SPX - p r")))
        self.assertTrue(os.path.isdir(os.path.join(self.store, "My project", "OGraf SPX - p r 2")))

    def test_failure_leaves_titles_in_the_library(self):
        project = self.project(1920, 1080)
        project.library = lambda: os.path.join(self.tmp, "nowhere")  # Resolve doesn't find the title
        _, text = self.run_import(project)
        self.assertIn('Effects > Titles > "OGraf SPX - p r" (could not put them on a timeline: Resolve did not find', text)
        self.assertIn("may need a Resolve restart", text)
        self.assertTrue(os.path.exists(os.path.join(self.library(), "01 LIVE.ograf.json")))
        self.assertEqual([t.name for t in project.timelines], ["Edit"])
        self.assertEqual(project.GetCurrentTimeline().name, "Edit")
        self.assertFalse(os.path.exists(self.store))

    def test_unknown_size_is_not_checked(self):
        client, text = self.run_import(self.project(1280, 720))
        self.assertIsNone(client.bodies["/api/rundowns/spx-p-r/resolve-titles"]["format"])
        self.assertIn("aren't checked", text)


class Order(TempDirs):
    def test_titles_in_rundown_order(self):
        d = self.library()
        os.makedirs(d)
        files = ["01 A.ograf.json", "02 B.ograf.json", "03 C.ograf.json"]
        for f in files:
            open(os.path.join(d, f), "w").close()
        project = self.project(1920, 1080)
        name, dest = m.place_in_project(project, {"category": "OGraf SPX - p r", "dir": d, "titles": [{"file": f} for f in files]}, store=self.store)
        tl = [t for t in project.timelines if t.name == name][0]
        self.assertEqual([(i.name, i.start) for i in sorted(tl.items, key=lambda i: i.start)], [("01 A", 0), ("02 B", 500), ("03 C", 1000)])


class Names(unittest.TestCase):
    def test_safe_name(self):
        self.assertEqual(m.safe_name("a/b: c?. "), "a b c")
        self.assertEqual(m.safe_name(""), "untitled")

    def test_store_is_outside_the_templates(self):
        win = m.titles_store("win32", {"APPDATA": r"C:\U\AppData\Roaming"}, "C:\\U")
        self.assertTrue(win.endswith(os.path.join("DaVinci Resolve", "Support", "OGraf SPX Titles")))
        for p in (win, m.titles_store("darwin", {}, "/Users/u"), m.titles_store("linux", {}, "/home/u")):
            self.assertNotIn("Templates", p)


if __name__ == "__main__":
    unittest.main()
