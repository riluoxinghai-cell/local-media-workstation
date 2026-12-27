import hashlib
import json
import os
import sqlite3
import tempfile
import time
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from . import media, cutout


def now():
    return datetime.now(timezone.utc).isoformat()


@contextmanager
def read_guard(path):
    """On Windows exclude writers and renames while hashing and decoding."""
    if os.name != "nt":
        yield
        return
    import ctypes
    from ctypes import wintypes
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    create = kernel.CreateFileW
    create.restype = wintypes.HANDLE
    create.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD,
                       wintypes.LPVOID, wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    handle = create(str(path), 0x80000000, 1, None, 3, 0, None)
    if handle == wintypes.HANDLE(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        yield
    finally:
        kernel.CloseHandle(wintypes.HANDLE(handle))


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def signature(path):
    stat = path.stat()
    return f"{stat.st_ino}-{stat.st_size}-{stat.st_mtime_ns}"


def local(path):
    if not str(path).strip():
        raise ValueError("empty path")
    path = Path(path)
    if not path.drive and os.name == "nt":
        path = Path.cwd() / path
    if str(path).startswith(("//", chr(92)*2)):
        raise ValueError("network path")
    if os.name == "nt":
        import ctypes
        if ctypes.windll.kernel32.GetDriveTypeW(str(path.absolute().anchor)) not in (2, 3):
            raise ValueError("local disk required")
    resolved = path.resolve()
    if str(resolved).startswith(("//", chr(92)*2)):
        raise ValueError("network path")
    return resolved


def safe(root, ref):
    path = root / ref
    if not path.is_relative_to(root) or path.resolve() != path or ".." in path.parts:
        raise ValueError("unsafe path")
    return path


@contextmanager
def database(output, source=None):
    root = local(output)
    private = safe(root, ".workstation")
    dbfile = safe(private, "workstation.sqlite3")
    if source is None:
        db = sqlite3.connect(dbfile.as_uri() + "?mode=ro", uri=True)
        try:
            yield db
        finally:
            db.close()
        return
    source = local(source)
    if (not source.is_dir() or source == source.parent or
            source.is_relative_to(root) or root.is_relative_to(source)):
        raise ValueError("目录必须独立")
    private.mkdir(parents=True, exist_ok=True)
    if not dbfile.exists() and (private/"jobs.json").exists():
        raise ValueError("reserved path occupied")
    lock = sqlite3.connect(safe(private, ".worker.sqlite3"), timeout=0)
    try:
        try:
            lock.execute("BEGIN EXCLUSIVE")
        except sqlite3.OperationalError as exc:
            if exc.sqlite_errorcode == sqlite3.SQLITE_BUSY:
                raise BlockingIOError("worker_busy") from exc
            raise
        db = sqlite3.connect(dbfile)
        try:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS config(root TEXT);
                CREATE TABLE IF NOT EXISTS jobs(
                  id TEXT PRIMARY KEY, ref TEXT, rule TEXT, sig TEXT,
                  state TEXT, hash TEXT, body TEXT);
                CREATE INDEX IF NOT EXISTS by_ref ON jobs(rule,ref);
                CREATE INDEX IF NOT EXISTS by_hash ON jobs(rule,hash);
            """)
            row = db.execute("SELECT root FROM config").fetchone()
            if row is None:
                db.execute("INSERT INTO config VALUES(?)", (str(source),))
                db.commit()
            elif Path(row[0]) != source:
                raise ValueError("output already bound")
            yield db
        finally:
            db.close()
    finally:
        lock.close()


def snapshot(db):
    return {"jobs": [json.loads(r[0]) for r in db.execute("SELECT body FROM jobs ORDER BY rowid")]}


def publish(output, data):
    private = safe(local(output), ".workstation")
    target = safe(private, "jobs.json")
    with tempfile.TemporaryDirectory(dir=private) as tmp:
        path = Path(tmp)/"snapshot"
        path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf8")
        path.replace(target)


def verify_artifact(root, item):
    path = safe(root, item["path"])
    size = item.get("size_bytes")
    if type(size) is not int or size <= 0 or not path.is_file():
        raise ValueError("unverified artifact")
    with read_guard(path):
        if path.stat().st_size != size or digest(path) != item.get("sha256"):
            raise ValueError("artifact changed")
    return path


def valid_set(root, job):
    if job.get("artifact_state") == "unavailable":
        return False
    required = {"image_preview"} if job["media_type"] == "image" else {"frame", "video_preview"}
    if job["profile_id"] in ("cutout","rice_sam3"):
        required.update(("cutout", "mask"))
    try:
        items = job["artifacts"]
        if len(items) != len(required) or {a["type"] for a in items} != required:
            return False
        for item in items:
            verify_artifact(root, item)
    except (FileNotFoundError, ValueError, KeyError, TypeError):
        return False
    return True


def resolve(db, output, job_id, kind):
    job = json.loads(db.execute("SELECT body FROM jobs WHERE id=?", (job_id,)).fetchone()[0])
    if kind == "source":
        root = local(db.execute("SELECT root FROM config").fetchone()[0])
        path = safe(root, job["input_ref"])
        if not job["sha256"] or digest(path) != job["sha256"]:
            raise ValueError("source changed")
    else:
        artifact = next(a for a in job["artifacts"] if a["type"] == kind)
        if job.get("artifact_state") == "unavailable":
            raise ValueError("invalidated artifact")
        path = verify_artifact(local(output), artifact)
    if not path.is_file():
        raise ValueError("missing")
    return {"path": str(path)}


class Worker:
    def __init__(self, db, output, profile="basic", version="1", delay=3):
        self.db = db
        self.source = local(db.execute("SELECT root FROM config").fetchone()[0])
        self.output = local(output)
        self.profile, self.version, self.delay = profile, version, delay
        self.rule = profile + ":" + version
        self.sam = cutout.SamSession() if profile == "rice_sam3" else None
        self.seen = {}
        self.check_existing = True

    def save(self, job, state, **values):
        job.update(status=state, updated_at=now(), **values)
        with self.db:
            self.db.execute("""UPDATE jobs SET state=?, hash=?, body=? WHERE id=?""",
                            (state, job["sha256"], json.dumps(job), job["job_id"]))

    def observe(self, ref, kind, sig):
        job = dict(job_id=uuid.uuid4().hex, input_ref=ref, source_ref=ref, media_type=kind,
                   profile_id=self.profile, profile_version=self.version, rule_version=self.rule,
                   sha256=None, created_at=now(), steps=[], review_reasons=[], metadata={},
                   artifacts=[], duplicate_of=None, error=None)
        self.db.execute("INSERT INTO jobs(id,ref,rule,sig) VALUES(?,?,?,?)",
                        (job["job_id"], ref, self.rule, sig))
        self.save(job, "waiting_for_copy")
        self.seen[ref] = time.monotonic()

    def fail(self, job, code, message):
        self.save(job, "failed", error=dict(error_code=code, message=message, retryable=True))

    def replaced_retry(self, job, sig, current_hash=None):
        """A pending retry belongs to its original delivery, even after restart."""
        history = job.get("history")
        if not history or history[-1].get("action") != "retry":
            return False
        expected = history[-1].get("sha256")
        if current_hash is not None and (not expected or expected == current_hash):
            return False
        self.save(job, "failed", sha256=expected, steps=["hash"] if expected else [],
                  error=dict(error_code="source_changed", message="重试前原件已变化，新文件独立入队。",
                             retryable=False))
        self.observe(job["input_ref"], job["media_type"], sig)
        return True

    def invalidate(self, prior):
        # A duplicate shares its canonical job's output directory.
        owner = prior["duplicate_of"] or prior["job_id"]
        rows = self.db.execute("SELECT body FROM jobs WHERE rule=? AND hash=?",
                               (self.rule, prior["sha256"])).fetchall()
        with self.db:
            for body, in rows:
                job = json.loads(body)
                if owner in (job["job_id"], job["duplicate_of"]) and not job.get("artifact_state"):
                    job.update(artifact_state="unavailable", updated_at=now())
                    self.db.execute("UPDATE jobs SET body=? WHERE id=?",
                                    (json.dumps(job), job["job_id"]))

    def audit_existing(self):
        # Validate each canonical set once on startup, never on every poll.
        rows = self.db.execute("""SELECT body FROM jobs WHERE rule=?
                                  AND state IN ('completed','needs_review')""",
                               (self.rule,)).fetchall()
        for body, in rows:
            job = json.loads(body)
            if job.get("artifact_state") == "unavailable":
                continue
            try:
                valid = valid_set(self.output, job)
            except OSError:
                # A sharing violation does not establish that stored bytes changed.
                continue
            if not valid:
                self.invalidate(job)

    def scan(self):
        if local(self.source) != self.source or not self.source.is_dir():
            raise ValueError("source unavailable")
        if local(self.output) != self.output:
            raise ValueError("output changed")
        if self.check_existing:
            self.audit_existing()
            self.check_existing = False
        pending = {}
        for ref, sig, body, state in self.db.execute(
                """SELECT ref,sig,body,state FROM jobs WHERE rule=? AND rowid IN
                   (SELECT max(rowid) FROM jobs WHERE rule=? GROUP BY ref)""", (self.rule, self.rule)):
            pending[ref] = (sig, body, state)
        for folder, dirs, files in os.walk(self.source):
            base = Path(folder)
            dirs[:] = [d for d in dirs if not (base/d).is_symlink() and not (base/d).is_junction()]
            for name in sorted(files):
                path = base/name
                ext = path.suffix.lower()
                kind = "image" if ext in media.IMAGES else "video" if ext in media.FORMATS else None
                if not kind or self.profile not in (("basic", "photo", "cutout", "rice_sam3") if kind == "image" else ("basic", "video")):
                    continue
                ref = path.relative_to(self.source).as_posix()
                try:
                    if path.is_symlink() or not path.is_file():
                        continue
                    sig = signature(safe(self.source, ref))
                except (OSError, ValueError):
                    continue
                old, body, state = pending.pop(ref, (None, None, None))
                job = json.loads(body) if body else {}
                if state in ("waiting_for_copy", "queued", "running"):
                    if old != sig:
                        if self.replaced_retry(job, sig):
                            continue
                        self.db.execute("UPDATE jobs SET sig=? WHERE id=?",
                                        (sig, job["job_id"]))
                        self.save(job, "waiting_for_copy", sha256=None, steps=[])
                        self.seen[ref] = time.monotonic()
                        continue
                    since = self.seen.setdefault(ref, time.monotonic())
                    ready = time.monotonic() - since >= self.delay
                    if ready:
                        try:
                            with read_guard(path):
                                ready = signature(path) == sig
                        except OSError as exc:
                            if getattr(exc, "winerror", None) not in (32, 33):
                                self.fail(job, "unreadable", "无法读取原件")
                                continue
                            ready = False
                    if ready:
                        self.save(job, "queued")
                    elif state != "waiting_for_copy":
                        self.save(job, "waiting_for_copy", steps=[], sha256=None)
                elif (old != sig or job.get("artifact_state") == "unavailable"
                      or (job.get("error") or {}).get("error_code") == "source_changed"):
                    self.observe(ref, kind, sig)
        for ref, (_, body, state) in pending.items():
            if state in ("waiting_for_copy", "queued", "running"):
                self.fail(json.loads(body), "missing_source", "原件已移走或无法读取")
                self.seen.pop(ref, None)

    def process(self, job, path, sig):
        sha = digest(path)
        if signature(path) != sig:
            raise ValueError("changed")
        if self.replaced_retry(job, sig, sha):
            return
        self.save(job, "running", sha256=sha, steps=["hash"])
        for body, in self.db.execute("""SELECT body FROM jobs WHERE rule=? AND hash=?
                                       AND state IN ('completed','needs_review')""", (self.rule, sha)).fetchall():
            prior = json.loads(body)
            if prior.get("artifact_state") == "unavailable":
                continue
            if valid_set(self.output, prior):
                self.save(job, "duplicate", duplicate_of=prior["job_id"],
                          **{k: prior[k] for k in ("artifacts", "metadata", "review_reasons")})
                return
            self.invalidate(prior)
        convert = media.photo if job["media_type"] == "image" else media.video
        if self.profile in ("cutout","rice_sam3"):
            from functools import partial
            convert = partial(cutout.process, sam=self.sam)
        with tempfile.TemporaryDirectory(dir=self.output) as tmp:
            meta, reasons, files = convert(path, Path(tmp))
            if signature(path) != sig or digest(path) != sha:
                raise ValueError("changed")
            folder = ("水稻苗-" if self.profile in ("cutout","rice_sam3") else "") + uuid.uuid4().hex
            artifacts = []
            for kind, name in files.items():
                produced = safe(Path(tmp), name)
                size = produced.stat().st_size
                if not size:
                    raise ValueError("empty output")
                artifacts.append(dict(type=kind, path=folder + "/" + name,
                                      size_bytes=size, sha256=digest(produced)))
            Path(tmp).rename(self.output/folder)
            self.save(job, "needs_review" if reasons else "completed", metadata=meta,
                      review_reasons=reasons, artifacts=artifacts, steps=["hash", "cutout", "preview"] if self.profile in ("cutout","rice_sam3") else ["hash", "preview"])

    def drain(self, progress=None, should_stop=None):
        rows = self.db.execute("SELECT sig,body FROM jobs WHERE state='queued' AND rule=? ORDER BY rowid",
                               (self.rule,)).fetchall()
        for sig, body in rows:
            if should_stop and should_stop():
                break
            job = json.loads(body)
            ref = job["input_ref"]
            if ref not in self.seen:
                continue
            self.seen.pop(ref)
            try:
                path = safe(self.source, ref)
                if signature(path) != sig:
                    self.save(job, "waiting_for_copy")
                    continue
                self.save(job, "running")
                if progress:
                    progress()
                with read_guard(path):
                    self.process(job, path, sig)
            except cutout.SamUnavailable:
                self.fail(job, "sam3_unavailable", "本机 SAM 3 启动或推理失败，请检查模型与显存。可切换轻量抠图模板。")
            except cutout.MissingWeights:
                self.fail(job, "model_unavailable", "本地模型缺失或校验失败，请检查 models/u2netp.onnx。")
            except cutout.NoForeground:
                self.fail(job, "no_foreground", "未分出可用前景，请检查光照和背景。未导出空白图。")
            except sqlite3.Error:
                raise
            except Exception as exc:
                if getattr(exc, "winerror", None) in (32, 33):
                    self.save(job, "waiting_for_copy", steps=[], sha256=None)
                    continue
                try:
                    if signature(safe(self.source, ref)) != sig:
                        self.save(job, "waiting_for_copy", steps=[], sha256=None)
                        continue
                except (ValueError, OSError):
                    self.fail(job, "missing_source", "原件已移走或无法读取")
                    continue
                self.fail(job, "processing_failed", "处理失败，请检查格式、文件完整性和输出权限")

