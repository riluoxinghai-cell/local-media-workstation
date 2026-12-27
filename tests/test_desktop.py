import base64
from pathlib import Path
from tempfile import TemporaryDirectory
import time
import unittest
from threading import Event, Thread
from unittest.mock import patch

from backend.desktop import Desktop
from backend import media
from backend.queue import digest
from test_backend import synth


class DesktopTests(unittest.TestCase):
    def setUp(self):
        tmp = self.enterContext(TemporaryDirectory())
        self.src, self.out = Path(tmp)/"投递", Path(tmp)/"输出"
        self.src.mkdir()
        self.cfg = dict(input_root=str(self.src), output_root=str(self.out),
                        profile_id="basic", profile_version="1")
        self.opened = []
        self.app = self.new()

    def new(self):
        app = Desktop(lambda field: self.cfg[field], self.opened.append, delay=0.04, interval=0.03)
        self.addCleanup(app.toggleWatcher, False, None)
        return app

    def start(self):
        self.assertIn("config", self.app.updateConfig(self.cfg))
        self.assertTrue(self.app.toggleWatcher(True, self.cfg)["running"])

    def jobs(self, count, terminal=True):
        end = time.monotonic()+15
        while time.monotonic()<end:
            snap = self.app.getSnapshot()
            jobs = snap["jobs"]
            if len(jobs)==count and (not terminal or all(j["status"] not in
                    ("waiting_for_copy","queued","running") for j in jobs)):
                return {j["input_ref"]:j for j in jobs}
            time.sleep(.05)
        self.fail(str(snap))

    def test_start_stop_restart(self):
        self.assertEqual(self.app.getSnapshot()["jobs"], [])
        self.assertFalse(self.out.exists())
        self.assertEqual(self.app.chooseDirectory("input_root")["path"], str(self.src))
        self.assertIn("error", self.app.updateConfig({**self.cfg,"output_root":str(self.src/"sub")}))
        self.start()
        self.assertEqual(self.new().updateConfig(self.cfg)["error"]["error_code"], "worker_busy")
        self.assertIn("error", self.app.updateConfig(self.cfg))
        synth(self.src)
        first = self.jobs(4)
        self.assertEqual(first["photo_ok.png"]["status"], "completed")
        self.assertFalse(self.app.toggleWatcher(False,None)["running"])
        self.app = self.new()
        self.start()
        self.assertEqual(first,self.jobs(4))

    def test_preview_review(self):
        synth(self.src)
        self.start()
        jobs = self.jobs(4)
        for name, kind, mime in [("clip_short.mp4","video_preview","video/mp4"),
                                 ("photo_ok.png","image_preview","image/jpeg")]:
            job = jobs[name]
            query = dict(job_id=job["job_id"],kind=kind)
            item = next(a for a in job["artifacts"] if a["type"]==kind)
            data = self.app.getPreview(query)
            self.assertEqual(data["mime"],mime)
            self.assertEqual(base64.b64decode(data["base64"]), (self.out/item["path"]).read_bytes())
            self.assertTrue(self.app.openOutput(query)["opened"])
            self.assertTrue(self.app.openSource(dict(query,kind="source"))["opened"])
            self.assertIn("error",self.app.getPreview(dict(query,path="other")))
        self.assertEqual(len(self.opened),4)
        review = jobs["photo_blur.png"]["job_id"]
        result = self.app.resolveReview(review,"needs_retake")
        self.assertEqual(result["status"],"completed")
        self.assertEqual(self.app.resolveReview(review,"needs_retake"),result)
        self.assertIn("error",self.app.resolveReview(review,"keep"))
        self.app.toggleWatcher(False,None)
        self.app = self.new()
        self.start()
        restored = self.jobs(4)["photo_blur.png"]
        self.assertEqual(restored["review_resolution"],"needs_retake")
        self.assertEqual(len(restored["history"]),1)

    def test_single_retry(self):
        synth(self.src)
        original = digest(self.src/"photo_ok.png")
        with patch("backend.media.photo",side_effect=OSError("temporary")):
            self.start()
            jobs = self.jobs(4)
        target = jobs["photo_ok.png"]["job_id"]
        self.assertEqual(self.app.retryJob(target)["status"],"waiting_for_copy")
        self.assertIn("error", self.app.retryJob(target))
        after = self.jobs(4)
        self.assertEqual(after["photo_ok.png"]["status"],"completed")
        self.assertEqual(after["photo_blur.png"],jobs["photo_blur.png"])
        self.assertEqual(original,digest(self.src/"photo_ok.png"))
        self.app.toggleWatcher(False,None)
        (self.src/"broken.mp4").write_bytes(b"changed")
        self.assertEqual(self.app.retryJob(jobs["broken.mp4"]["job_id"])["error"]["error_code"],
                         "source_changed")

    def test_stop_finishes_only_the_current_file(self):
        synth(self.src)
        self.cfg["profile_id"] = "photo"
        # Both synthesized files are already closed. Make both eligible on the
        # same scan so this test isolates stop/drain rather than copy timing.
        self.app._delay = 0
        entered, finish = Event(), Event()
        convert = media.photo

        def blocked(*args):
            entered.set()
            finish.wait(8)
            return convert(*args)

        with patch("backend.media.photo", side_effect=blocked):
            self.start()
            self.assertTrue(entered.wait(5))
            stop = Thread(target=self.app.toggleWatcher, args=(False, None))
            stop.start()
            try:
                self.assertTrue(self.app._stop.wait(3))
                self.assertEqual(self.app.getSnapshot()["watcher"]["state"], "stopping")
            finally:
                finish.set()
                stop.join(5)
        snap = self.app.getSnapshot()
        self.assertEqual(snap["watcher"]["state"], "stopped")
        self.assertEqual([j["status"] for j in snap["jobs"]], ["needs_review","queued"])
        self.start()
        self.assertEqual(self.jobs(2)["photo_ok.png"]["status"], "completed")
