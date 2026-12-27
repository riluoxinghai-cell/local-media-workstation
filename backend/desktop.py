"""Windows desktop bridge. Only the public methods are exposed to the panel."""
import base64
from io import BytesIO
from PIL import Image
from concurrent.futures import Future
from functools import wraps
import json
import shutil
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
from queue import Empty, Queue
from threading import Event, RLock, Thread

from .queue import (Worker, database, digest, local, now, publish, read_guard,
                    resolve, safe, signature, snapshot, valid_set)

PROFILES = [
    dict(profile_id=k, name=name, description=desc, profile_version="1")
    for k, name, desc in (
        ("basic", "图片和视频", "图片预览与模糊提示，视频首帧与静音预览，按内容去重。"),
        ("rice_sam3", "水稻苗整株 · SAM 3", "本机显卡串行推理，适合混合背景。启动需加载模型。导出透明整株和掩膜，请复核根须和种子。"),
        ("cutout", "水稻苗整株 · 轻量 CPU", "仅图片 · 本机 CPU 批量抠图，保留可见根、茎、叶和附着种子。生成透明 PNG 和黑白掩膜，逐图复核。"),
        ("photo", "仅图片", "生成图片预览，检查清晰度，按内容去重。"),
        ("video", "仅视频", "提取首帧和元数据，生成静音预览，按内容去重。"),
    )
]
METHODS = ["chooseDirectory", "updateConfig", "toggleWatcher", "retryJob",
           "resolveReview", "getPreview", "openSource", "openOutput"]


def failure(code, message, retryable=True):
    return {"error": dict(error_code=code, message=message, retryable=retryable)}


def command(fn):
    @wraps(fn)
    def invoke(*args, **kwargs):
        try:
            return fn(*args, **kwargs)
        except BlockingIOError:
            return failure("worker_busy", "输出目录已被占用")
        except Exception:
            return failure("unavailable", "操作失败，请检查目录、任务、文件完整性与访问权限。")

    return invoke


def checked_config(raw):
    src, out = raw["input_root"], raw["output_root"]
    if not all(isinstance(p, str) and Path(p).is_absolute() for p in (src, out)):
        raise ValueError("absolute paths required")
    src, out = local(src), local(out)
    if (not src.is_dir() or src == src.parent or out == out.parent or
            src.is_relative_to(out) or out.is_relative_to(src) or
            (out.exists() and not out.is_dir())):
        raise ValueError("invalid roots")
    profile, version = raw["profile_id"], raw["profile_version"]
    if profile not in {p["profile_id"] for p in PROFILES} or not isinstance(version, str) or not version.strip():
        raise ValueError("invalid profile")
    return dict(input_root=str(src), output_root=str(out), profile_id=profile,
                profile_version=version.strip())


def change_job(worker, job_id, decision):
    row = worker.db.execute("SELECT sig,body FROM jobs WHERE id=? AND rule=?",
                            (job_id, worker.rule)).fetchone()
    if not row:
        return failure("unavailable", "请切换到任务对应的模板和版本。")
    sig, body = row
    job = json.loads(body)
    previous = job.get("review_resolution")
    if previous and decision == previous:
        return dict(job_id=job_id, status=job["status"], review_resolution=previous)
    retry = decision is None
    if retry:
        if job["status"] != "failed" or not (job["error"] or {}).get("retryable"):
            return failure("not_retryable", "任务已提交或不允许重试。", False)
    elif decision not in ("keep", "needs_retake") or job["status"] != "needs_review":
        return failure("invalid_review", "任务不在待复核列表或决定无效。", False)
    path = safe(worker.source, job["input_ref"])
    with read_guard(path):
        if signature(path) != sig or (job["sha256"] and digest(path) != job["sha256"]):
            return failure("source_changed", "原件已变化，请重新投递。", False)
        job.setdefault("history", []).append(dict(at=now(), status=job["status"],
                action="retry" if retry else decision, error=job["error"], sha256=job["sha256"]))
        if retry:
            worker.save(job, "waiting_for_copy", steps=[], error=None, sha256=None)
            worker.seen.pop(job["input_ref"], None)
        else:
            if not valid_set(worker.output, job):
                return failure("unavailable", "预览已失效，请先重建。")
            worker.save(job, "completed", review_resolution=decision)
    return dict(job_id=job_id, status=job["status"], review_resolution=decision)


class Desktop:
    def __init__(self, picker, opener, delay=3, interval=1):
        self._picker, self._opener = picker, opener
        self._delay, self._interval = delay, interval
        self._lock = RLock()
        self._config = None
        self._state = "stopped"
        self._thread = None
        self._stop = Event()
        self._wake = Event()
        self._commands = Queue()

    def _worker(self, db, cfg):
        return Worker(db, cfg["output_root"], cfg["profile_id"], cfg["profile_version"], self._delay)

    @command
    def chooseDirectory(self, field):
        if field not in ("input_root", "output_root"):
            return failure("invalid_field", "未知目录类型。", False)
        return {"path": self._picker(field)}

    @command
    def updateConfig(self, config):
        with self._lock:
            if self._thread:
                return failure("worker_busy", "请先停止监听再更改目录。")
            try:
                cfg = checked_config(config)
                with database(cfg["output_root"], cfg["input_root"]):
                    pass
            except (ValueError, TypeError, KeyError):
                return failure("invalid_roots", "请选择相互独立的本地目录和有效模板。")
            self._config = cfg
            self._state = "stopped"
            return {"config": cfg.copy()}

    @command
    def getSnapshot(self):
        with self._lock:
            cfg, state = self._config, self._state
            data = {"jobs": []}
            if cfg:
                with database(cfg["output_root"]) as db:
                    data = snapshot(db)
            return dict(**data, config=cfg.copy() if cfg else None, profiles=PROFILES,
                        capabilities=METHODS, watcher=dict(state=state, running=state in ("running","stopping")))

    @command
    def toggleWatcher(self, running, config):
        if type(running) is not bool:
            return failure("invalid_state", "无效监听请求。", False)
        with self._lock:
            if running:
                if self._thread:
                    return failure("worker_busy", "监听已启动或正在停止。")
                if not self._config or checked_config(config) != self._config:
                    return failure("unsaved_config", "请先应用目录与模板配置。")
                self._stop.clear()
                self._wake.clear()
                self._state = "unknown"
                ready = Future()
                self._thread = Thread(target=self._run, args=(self._config, ready), name="media-worker")
                self._thread.start()
            else:
                thread = self._thread
                if thread:
                    self._state = "stopping"
                    self._stop.set()
                    self._wake.set()
        if running:
            return ready.result()
        if thread:
            thread.join()
        return dict(state="stopped", running=False)

    def _run(self, cfg, ready):
        out = cfg["output_root"]
        error = None
        worker = None
        try:
            with database(out, cfg["input_root"]) as db:
                worker = self._worker(db, cfg)
                worker.scan()
                publish(out, snapshot(db))
                with self._lock:
                    if not self._stop.is_set():
                        self._state = "running"
                        ready.set_result(dict(running=True, state="running"))
                last = db.total_changes
                while not self._stop.is_set():
                    self._wake.clear()
                    while not self._stop.is_set():
                        try:
                            future, job, decision = self._commands.get_nowait()
                        except Empty:
                            break
                        try:
                            future.set_result(change_job(worker, job, decision))
                        except Exception as exc:
                            future.set_exception(exc)
                    if not self._stop.is_set():
                        worker.scan()
                        worker.drain(should_stop=self._stop.is_set)
                    if db.total_changes != last:
                        publish(out, snapshot(db))
                        last = db.total_changes
                    self._wake.wait(self._interval)
        except Exception as exc:
            error = exc
        finally:
            if worker and worker.sam:
                worker.sam.close()
            with self._lock:
                self._state = "exited" if error else "stopped"
                self._thread = None
                if not ready.done():
                    ready.set_exception(error or RuntimeError("cancelled"))
                while not self._commands.empty():
                    self._commands.get_nowait()[0].set_exception(RuntimeError("stopped"))

    def _change(self, job, decision):
        with self._lock:
            cfg = self._config
            if not cfg or self._state in ("unknown","stopping"):
                return failure("unavailable", "请先应用配置并等待监听状态稳定。")
            if not self._thread:
                with database(cfg["output_root"], cfg["input_root"]) as db:
                    result = change_job(self._worker(db, cfg), job, decision)
                    publish(cfg["output_root"], snapshot(db))
                    return result
            future = Future()
            self._commands.put((future, job, decision))
            self._wake.set()
        return future.result()

    @command
    def retryJob(self, job_id):
        return self._change(job_id, None)

    @command
    def resolveReview(self, job_id, decision):
        if decision not in ("keep", "needs_retake"):
            return failure("invalid_review", "请选择保留或需重拍。", False)
        return self._change(job_id, decision)

    def _path(self, request, allowed):
        with self._lock:
            if set(request) != {"kind","job_id"} or request["kind"] not in allowed:
                raise ValueError("unregistered")
            out = self._config["output_root"]
            with database(out) as db:
                return Path(resolve(db, out, request["job_id"], request["kind"])["path"])

    @command
    def getPreview(self, request):
        path = self._path(request, ("image_preview","frame","video_preview","cutout","mask"))
        with read_guard(path):
            if path != self._path(request, ("image_preview","frame","video_preview","cutout","mask")):
                raise ValueError("changed")
            if request["kind"] in ("cutout","mask"):
                with Image.open(path) as image, BytesIO() as buffer:
                    image.thumbnail((1600,1600), Image.Resampling.LANCZOS if request["kind"]=="cutout" else Image.Resampling.NEAREST)
                    image.save(buffer,format="PNG")
                    return dict(mime="image/png", base64=base64.b64encode(buffer.getvalue()).decode("ascii"))
            mime = "video/mp4" if request["kind"] == "video_preview" else "image/jpeg"
            return dict(mime=mime, base64=base64.b64encode(path.read_bytes()).decode("ascii"))

    @command
    def openSource(self, request):
        self._opener(self._path(request, ("source",)))
        return {"opened": True}

    @command
    def openOutput(self, request):
        self._opener(self._path(request, ("image_preview","frame","video_preview","cutout","mask")))
        return {"opened": True}



PROJECT = Path(__file__).resolve().parents[1]


def build_panel():
    folder = PROJECT/"local"/"panel"
    folder.mkdir(parents=True, exist_ok=True)
    lib = Path(sys.prefix)/"Lib/site-packages/webview/lib"
    compiler = Path(os.environ["WINDIR"])/"Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    source = PROJECT/"backend/Panel.cs"
    program = folder/("Workstation-" + digest(source)[:12] + ".exe")
    libs = [lib/("Microsoft.Web.WebView2."+name+".dll") for name in ("Core","WinForms")]
    loader = lib/"runtimes/win-x64/native/WebView2Loader.dll"
    if (not program.exists() or any(not (folder/p.name).exists() for p in [*libs,loader])
            or any(p.stat().st_mtime > program.stat().st_mtime for p in [source,*libs,loader])):
        for p in [*libs,loader]:
            shutil.copy2(p, folder/p.name)
        subprocess.run([compiler,"/nologo","/target:exe","/platform:x64","/codepage:65001",
                        "/r:System.Windows.Forms.dll","/r:System.Drawing.dll","/r:System.Web.Extensions.dll",
                        *["/r:"+p.name for p in libs],"/out:"+program.name,source],cwd=folder,check=True)
    return program


def launch(api, smoke=None):
    cmd = [build_panel(), PROJECT]
    if smoke is not None:
        cmd.append("--smoke")
    write = RLock()
    with subprocess.Popen(cmd, stdin=subprocess.PIPE,stdout=subprocess.PIPE,encoding="utf8",
                          creationflags=subprocess.CREATE_NO_WINDOW) as proc:
        def dispatch(data):
            name = data["method"]
            if name not in METHODS + ["getSnapshot"]:
                return
            response = getattr(api,name)(*data["args"])
            with write:
                if proc.poll() is None:
                    try:
                        proc.stdin.write(json.dumps(dict(id=data["id"],result=response))+"\n")
                        proc.stdin.flush()
                    except (OSError,ValueError):
                        pass

        timer = None
        if smoke is not None:
            from threading import Timer
            timer = Timer(75,proc.kill)
            timer.start()
        try:
            with ThreadPoolExecutor(max_workers=5) as pool:
                for line in proc.stdout:
                    data = json.loads(line)
                    if smoke is not None and data["method"]=="_smoke":
                        smoke.append(data["result"])
                        break
                    pool.submit(dispatch,data)
            proc.stdin.close()
            if proc.wait(timeout=10):
                raise RuntimeError("Desktop window failed")
        finally:
            if timer:
                timer.cancel()
            api.toggleWatcher(False,None)
            if proc.poll() is None:
                proc.kill()


if __name__ == "__main__":
    launch(Desktop(lambda field: None,os.startfile))

