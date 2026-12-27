import json
import os
from pathlib import Path

import tempfile
import unittest
from unittest.mock import patch

import av
from PIL import Image, ImageDraw
from backend.queue import Worker, database, snapshot, resolve, digest


def synth(root):
    image = Image.new("RGB", (640, 480), "white")
    ImageDraw.Draw(image).rectangle((100, 100, 400, 300), fill="black")
    image.save(root/"photo_ok.png")
    Image.new("RGB", (100, 100), "gray").save(root/"photo_blur.png")
    (root/"broken.mp4").write_bytes(b"broken")
    (root/"sample.txt").write_text("ignored")
    with av.open(str(root/"clip_short.mp4"), "w") as container:
        stream = container.add_stream("libx264", rate=6)
        stream.cctx.width, stream.cctx.height = image.size
        for i in range(12):
            ImageDraw.Draw(image).rectangle((20*i, 5, 20*i+16, 25), fill="red")
            container.mux(stream.encode(av.VideoFrame.from_image(image)))
        container.mux(stream.encode())


def cycle(worker):
    worker.scan()
    worker.scan()
    worker.drain()


class Tests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)/"合成 输入"
        self.root.mkdir()
        self.out = self.root.parent/"输出"
        synth(self.root)

    @patch("socket.socket.connect", side_effect=AssertionError("network"))
    def test_batch(self, connect):
        before = {p: digest(p) for p in self.root.iterdir()}
        with database(self.out, self.root) as db:
            w = Worker(db, self.out, delay=0)
            cycle(w)
            for name, dup in [("photo_ok.png","photo_dup.png"), ("clip_short.mp4","clip_dup.mp4")]:
                (self.root/dup).write_bytes((self.root/name).read_bytes())
                before[self.root/dup] = before[self.root/name]
            cycle(w)
            (self.root/"copy_in_progress.png").write_bytes(b"partial")
            w.scan()
            with database(self.out) as reader:
                data = snapshot(reader)
            jobs = {j["input_ref"]: j for j in data["jobs"]}
            self.assertEqual(len(jobs), 7)
            self.assertEqual(jobs["broken.mp4"]["status"], "failed")
            self.assertEqual(jobs["photo_blur.png"]["review_reasons"], ["possible_blur"])
            for name, dup in [("photo_ok.png","photo_dup.png"), ("clip_short.mp4","clip_dup.mp4")]:
                a, b = jobs[name], jobs[dup]
                self.assertEqual(a["status"], "completed", a)
                self.assertEqual(b["duplicate_of"], a["job_id"])
                for key in ("artifacts", "metadata", "review_reasons"):
                    self.assertEqual(a[key], b[key])
                for job in (a,b):
                    for kind in ["source"] + [x["type"] for x in job["artifacts"]]:
                        path = Path(resolve(db, self.out, job["job_id"], kind)["path"])
                        self.assertTrue(path.is_absolute() and path.is_file())
                        if kind == "video_preview":
                            with av.open(str(path)) as video:
                                self.assertGreater(len(list(video.decode(video=0))), 18)
                        elif kind != "source":
                            with Image.open(path) as im:
                                im.verify()
                        else:
                            self.assertEqual(path, self.root/job["input_ref"])
            self.assertEqual(before, {p:digest(p) for p in before})
            if os.getenv("WRITE_SYNTHETIC_FIXTURE") == "1":
                Path("tests/fixtures/jobs.json").write_text(json.dumps(data, indent=2), encoding="utf8")
            (self.root/"photo_ok.png").write_bytes(b"changed")
            with self.assertRaises(ValueError):
                resolve(db, self.out, jobs["photo_ok.png"]["job_id"], "source")
            with self.assertRaises(StopIteration):
                resolve(db, self.out, jobs["photo_ok.png"]["job_id"], "../secret")
            connect.assert_not_called()

    def test_restart(self):
        with database(self.out, self.root) as db:
            w = Worker(db, self.out, "photo", delay=0)
            w.scan()
            w.scan()
            w.save(snapshot(db)["jobs"][0], "running")
        with database(self.out, self.root) as db:
            w = Worker(db, self.out, "photo", delay=0)
            cycle(w)
            first = snapshot(db)
            self.assertEqual(len(first["jobs"]), 2)
            self.assertEqual({j["status"] for j in first["jobs"]}, {"completed","needs_review"})
            cycle(w)
            self.assertEqual(snapshot(db), first)
            cycle(Worker(db, self.out, "photo", "2", delay=0))
            self.assertEqual(len(snapshot(db)["jobs"]), 4)

    @unittest.skipUnless(os.name == "nt", "Windows file sharing")
    def test_copy(self):
        with database(self.out, self.root) as db:
            w = Worker(db, self.out, delay=0)
            content = (self.root/"photo_ok.png").read_bytes()
            with (self.root/"copy.png").open("wb") as f:
                f.write(content[:100])
                f.flush()
                cycle(w)
                job = next(j for j in snapshot(db)["jobs"] if j["input_ref"]=="copy.png")
                self.assertEqual(job["status"], "waiting_for_copy")
                self.assertIsNone(job["sha256"])
                f.write(content[100:])
            cycle(w)
            self.assertEqual(next(j for j in snapshot(db)["jobs"] if j["job_id"]==job["job_id"])["status"], "duplicate")

    def test_guards(self):
        for output in (self.root, self.root/"nested", self.root.parent):
            with self.assertRaises(ValueError), database(output, self.root):
                pass
        with database(self.out, self.root):
            with self.assertRaises(BlockingIOError), database(self.out, self.root):
                pass


