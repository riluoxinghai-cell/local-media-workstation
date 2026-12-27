import argparse
import json
import sys
import time

from .queue import Worker, database, snapshot, resolve, publish


def emit(data):
    print(json.dumps(data, ensure_ascii=False), flush=True)


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("status", "resolve", "watch", "once"):
        p = sub.add_parser(name)
        p.add_argument("--output", required=True)
        if name == "resolve":
            p.add_argument("--job", required=True)
            p.add_argument("--kind", required=True)
        if name in ("watch", "once"):
            p.add_argument("--input", required=True)
            p.add_argument("--profile", choices=["basic", "photo", "video", "cutout", "rice_sam3"], default="basic")
            p.add_argument("--version", default="1")
    args = parser.parse_args()
    worker = None
    try:
        with database(args.output, getattr(args, "input", None)) as db:
            if args.command == "resolve":
                emit(resolve(db, args.output, args.job, args.kind))
            elif args.command == "status":
                emit(snapshot(db))
            else:
                worker = Worker(db, args.output, args.profile, args.version)
                worker.scan()
                if args.command == "once":
                    time.sleep(worker.delay)
                    worker.scan()
                    worker.drain()
                    data = snapshot(db)
                    publish(args.output, data)
                    emit(data)
                else:
                    last_change = -1
                    def report():

                        previous = snapshot(db)
                        publish(args.output, previous)
                        emit(previous)

                    while True:
                        if db.total_changes != last_change:
                            report()
                        last_change = db.total_changes
                        worker.drain(report)
                        if db.total_changes != last_change:
                            report()
                            last_change = db.total_changes
                        time.sleep(1)
                        worker.scan()
    except KeyboardInterrupt:
        return 0
    except Exception as exc:
        code, message = "unavailable", "任务或文件不可用，请检查路径、哈希和访问权限"
        if isinstance(exc, BlockingIOError):
            code, message = "worker_busy", "该输出目录已有处理进程"
        elif isinstance(exc, ValueError) and args.command in ("once", "watch"):
            code, message = "invalid_roots", "请选择独立的本地目录，输出目录不可绑定其他来源"
        emit({"error": {"error_code": code, "retryable": True, "message": message}})
        return 1
    finally:
        if worker and worker.sam:
            worker.sam.close()


if __name__ == "__main__":
    sys.exit(main())

