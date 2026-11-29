# SPDX-FileCopyrightText: 2026 Yle
# SPDX-License-Identifier: Apache-2.0
"""
Tests for "OGraf_SPX_Import.py", with a fake Resolve and a fake renderer.
  python -m unittest discover -s plugins/davinci-resolve/test
"""

import importlib.util
import os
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


class FakeSettings(object):
    def __init__(self, w, h):
        self.s = {"timelineResolutionWidth": str(w), "timelineResolutionHeight": str(h)}

    def GetSetting(self, k):
        return self.s[k]

    def GetName(self):
        return "Test"


class FakeProject(object):
    def __init__(self, timeline):
        self.tl = timeline

    def GetCurrentTimeline(self):
        return self.tl


class FakeResolve(object):
    def __init__(self, project):
        self.p = project

    def GetProjectManager(self):
        return self

    def GetCurrentProject(self):
        return self.p


class FakeClient(object):
    """One rundown: item 1 a title, 2 realtime-only, 3 no graphic."""

    def __init__(self):
        self.bodies = {}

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
            return {
                "category": "OGraf SPX - p r",
                "titles": [{"itemId": "1", "name": "01 LIVE", "notes": []}],
                "skipped": [{"itemId": "3", "name": "Ghost", "why": "No graphic."}, {"itemId": "2", "name": "Murph", "why": "Made for live playout only."}],
            }
        raise AssertionError(path)


class Run(unittest.TestCase):
    def test_report(self):
        client = FakeClient()
        text = m.run(FakeResolve(FakeProject(FakeSettings(1080, 1920))), client, log=lambda s: None, pack_file="x.spxpack")
        self.assertEqual(client.bodies["/api/rundowns/spx-p-r/resolve-titles"], {"format": "1080x1920p25", "seconds": m.TITLE_SECONDS})
        self.assertIn("1 imported, 2 not imported", text)
        self.assertIn('Effects > Titles > "OGraf SPX - p r"', text)
        lines = [l.strip() for l in text.splitlines() if l.startswith("  ") and "Effects" not in l]
        self.assertEqual(lines, ["OK            01 LIVE", "NOT IMPORTED  02 Murph: Made for live playout only.", "NOT IMPORTED  03 Ghost: No graphic."])

    def test_unknown_size_is_not_checked(self):
        client = FakeClient()
        text = m.run(FakeResolve(FakeProject(FakeSettings(1280, 720))), client, log=lambda s: None, pack_file="x.spxpack")
        self.assertIsNone(client.bodies["/api/rundowns/spx-p-r/resolve-titles"]["format"])
        self.assertIn("aren't checked", text)


if __name__ == "__main__":
    unittest.main()
