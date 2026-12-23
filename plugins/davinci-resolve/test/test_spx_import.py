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


class FakeClip(object):
    def __init__(self, name):
        self.name = name

    def GetName(self):
        return self.name

    def SetName(self, name):
        self.name = name
        return True


class FakeFolder(object):
    def __init__(self, name):
        self.name, self.subs, self.clips = name, [], []

    def GetName(self):
        return self.name

    def GetSubFolderList(self):
        return self.subs


class FakeMediaPool(object):
    """refuse: file names ImportMedia doesn't take."""

    def __init__(self, refuse=()):
        self.root = self.current = FakeFolder("Master")
        self.refuse, self.paths = refuse, []

    def GetRootFolder(self):
        return self.root

    def AddSubFolder(self, parent, name):
        parent.subs.append(FakeFolder(name))
        return parent.subs[-1]

    def SetCurrentFolder(self, folder):
        self.current = folder
        return True

    def ImportMedia(self, paths):
        self.paths += paths
        clips = [FakeClip(os.path.basename(p)) for p in reversed(paths) if os.path.basename(p) not in self.refuse]
        self.current.clips += clips
        return clips or None


class FakeProject(object):
    def __init__(self, timeline, pool=None):
        self.tl, self.pool = timeline, pool or FakeMediaPool()

    def GetMediaPool(self):
        return self.pool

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
    """One rundown: items 1 and 4 titles, 2 realtime-only, 3 no graphic."""

    def __init__(self):
        self.bodies = {}

    def connect(self):
        pass

    def api(self, method, path, body=None, query=None, timeout=60):
        self.bodies[path] = body
        if path == "/api/rundowns/import":
            return {"rundowns": [{"id": "spx-p-r", "jobsRef": "local"}]}
        if path == "/api/rundowns/spx-p-r":
            items = [{"itemId": str(n), "index": n - 1, "name": name} for n, name in ((1, "LIVE"), (2, "Murph"), (3, "Ghost"), (4, "Q: A"))]
            return {"jobsRef": "local", "rundown": {"id": "spx-p-r", "title": "p / r", "items": items}}
        if path == "/api/rundowns/spx-p-r/resolve-bin":
            return {
                "bin": "r",
                "dir": "jobs",
                "titles": [{"itemId": "1", "name": "01 LIVE", "file": "01 LIVE.ograf.json", "notes": []}, {"itemId": "4", "name": "04 Q: A", "file": "04 Q A.ograf.json", "notes": []}],
                "skipped": [{"itemId": "3", "name": "Ghost", "why": "No graphic."}, {"itemId": "2", "name": "Murph", "why": "Made for live playout only."}],
            }
        raise AssertionError(path)


class Run(unittest.TestCase):
    def run_import(self, pool, client=None):
        return m.run(FakeResolve(FakeProject(FakeSettings(1080, 1920), pool)), client or FakeClient(), log=lambda s: None, pack_file="x.spxpack")

    def test_report_and_bin(self):
        client, pool = FakeClient(), FakeMediaPool()
        text = self.run_import(pool, client)
        self.assertEqual(client.bodies["/api/rundowns/spx-p-r/resolve-bin"], {"format": "1080x1920p25", "seconds": m.TITLE_SECONDS})
        self.assertIn("2 imported, 2 not imported", text)
        self.assertIn('Media Pool > bin "r"', text)
        lines = [l.strip() for l in text.splitlines() if l.startswith("  ") and "Media Pool" not in l]
        self.assertEqual(lines, ["OK            01 LIVE", "NOT IMPORTED  02 Murph: Made for live playout only.", "NOT IMPORTED  03 Ghost: No graphic.", "OK            04 Q: A"])
        self.assertEqual([f.name for f in pool.root.subs], ["r"])
        self.assertEqual(sorted(c.name for c in pool.root.subs[0].clips), ["01 LIVE", "04 Q: A"], "named as in the rundown, not as the files")
        self.assertEqual(pool.paths[0], os.path.join("jobs", "01 LIVE.ograf.json"))

    def test_importing_again_makes_a_new_bin(self):
        pool = FakeMediaPool()
        for _ in range(3):
            self.run_import(pool)
        self.assertEqual([f.name for f in pool.root.subs], ["r", "r (2)", "r (3)"])
        self.assertEqual([len(f.clips) for f in pool.root.subs], [2, 2, 2])

    def test_a_title_resolve_refuses_is_reported(self):
        text = self.run_import(FakeMediaPool(refuse=("04 Q A.ograf.json",)))
        self.assertIn("1 imported, 3 not imported", text)
        self.assertIn("NOT IMPORTED  04 Q: A: Resolve did not import", text)

    def test_no_bin_without_titles(self):
        class NoTitles(FakeClient):
            def api(self, method, path, body=None, query=None, timeout=60):
                out = FakeClient.api(self, method, path, body, query, timeout)
                return dict(out, titles=[], dir=None) if path.endswith("/resolve-bin") else out

        pool = FakeMediaPool()
        self.assertIn("0 imported", self.run_import(pool, NoTitles()))
        self.assertEqual(pool.root.subs, [])

    def test_unknown_size_is_not_checked(self):
        client = FakeClient()
        text = m.run(FakeResolve(FakeProject(FakeSettings(1280, 720))), client, log=lambda s: None, pack_file="x.spxpack")
        self.assertIsNone(client.bodies["/api/rundowns/spx-p-r/resolve-bin"]["format"])
        self.assertIn("aren't checked", text)


class Trust(unittest.TestCase):
    """security-test.md R7: only the renderer that wrote service.json gets the token."""

    def setUp(self):
        import tempfile

        self.tmp = tempfile.TemporaryDirectory()
        with open(os.path.join(self.tmp.name, "service.json"), "w", encoding="utf-8") as f:
            f.write('{"port": 47999, "pid": 4242, "token": "t"}')

    def tearDown(self):
        self.tmp.cleanup()

    def client(self, health, running=lambda pid: pid == 4242):
        import io
        import json

        def opener(req, data=None, timeout=None):
            return io.BytesIO(json.dumps(health).encode("utf-8"))

        return m.Client(folder=self.tmp.name, opener=opener, running=running)

    def test_the_renderer_itself(self):
        c = self.client({"ok": True, "pid": 4242})
        c.connect()
        self.assertEqual((c.base, c.token), ("http://127.0.0.1:47999", "t"))

    def test_others_on_the_port_are_refused(self):
        for health, running in (
            ({"ok": True}, lambda pid: True),  # no pid in the reply
            ({"ok": True, "pid": 1}, lambda pid: True),  # another pid
            ({"ok": True, "pid": 4242}, lambda pid: False),  # the pid of a renderer that is gone
            (["not", "a", "dict"], lambda pid: True),
        ):
            c = self.client(health, running)
            with self.assertRaises(m.ServiceError, msg=repr(health)):
                c.connect()
            self.assertIsNone(c.token)

    def test_process_running(self):
        self.assertTrue(m.process_running(os.getpid()))
        self.assertFalse(m.process_running(None))
        self.assertFalse(m.process_running("x"))
        self.assertFalse(m.process_running(0))

    def test_no_redirects(self):
        import http.server
        import threading

        seen = []

        class H(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                seen.append((self.path, self.headers.get("X-Ograf-Token")))
                if self.path.startswith("/api/x"):
                    self.send_response(302)
                    self.send_header("Location", "/elsewhere")
                    self.end_headers()
                else:
                    self.send_response(200)
                    self.end_headers()
                    self.wfile.write(b"{}")

            def log_message(self, *a):
                pass

        srv = http.server.HTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            c = m.Client(folder=self.tmp.name)
            c.base, c.token = "http://127.0.0.1:%d" % srv.server_port, "secret"
            with self.assertRaises(m.ServiceError):
                c.api("GET", "/api/x")
            self.assertEqual([p for p, _ in seen], ["/api/x"], "the redirect is not followed")
        finally:
            srv.shutdown()
            srv.server_close()


if __name__ == "__main__":
    unittest.main()
