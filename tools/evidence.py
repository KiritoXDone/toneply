#!/usr/bin/env python3
"""从明确指定的本机基准轮次生成可独立复算的 ZIP。"""

import argparse
import csv
import hashlib
import io
import json
import os
import re
import stat
import sys
import tempfile
import zipfile
from pathlib import Path

import report
from summarize import COLUMNS, require, require_current_scenario

FILES = ("environment.txt", "build.sha256", "assets.sha256", "events.json", "processes.csv")
RECOMPUTE = "python3 -B tools/report.py --root ./results ./results/*"
TAG = re.compile(r"([a-z-]+)-(flac|m4a|mp3)-[0-9]{8}T[0-9]{6}-[1-9][0-9]{0,9}")

# run-bench.sh records a hardware model, never a machine name or serial number.
ENVIRONMENT = re.compile(
    r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\n"
    r"ProductName:[ \t]+macOS\nProductVersion:[ \t]+\d+(?:\.\d+){1,2}\n"
    r"(?:ProductVersionExtra:[ \t]+\([a-z]\)\n)?BuildVersion:[ \t]+\d{2}[A-Z]\d{1,5}[a-z]?\n"
    r"hw.model: (?:Mac(?:Book(?:Air|Pro)?|mini|Pro|Studio)?|iMac(?:Pro)?|VirtualMac)\d{1,2},\d{1,2}\n"
    r"hw.logicalcpu: \d+\nhw.memsize: \d+\n"
    r"machdep.cpu.brand_string: (?:Apple [AM]\d{1,2}(?: Pro| Max| Ultra)?|"
    r"Intel\(R\) (?:Core\(TM\)|Xeon\(R\)) [iWE0-9-]+[A-Z]{0,2} CPU @ \d\.\d{2}GHz)\n"
    r"format=[a-z0-9]+ scenario=[a-z-]+ seconds=\d+ warmup=\d+ samples=\d+\n?", re.ASCII)

# The probes have no free text on success. Check even auxiliary/unused fields
# and nested snapshots. A new field must be reviewed before it can be shared.
KEYS = set("""
scenario viewport scale coverReady elapsed starts transitions samples longestGap discontinuities failures metrics phaseTrace fromPhase events handoffs
duration lyrics muted problem diskError controls sizes plays requested width height
ms name at phase line lifecycle visible suspended minimized windows rendered generation page charts
picks tracks frame from to gap offline translations reducedMotion failureAt calibration frames seeks monitor
hz dropped index target issued ui aligned previous word translated kind intervals volume engine intended
native playerPresent attached prime attempts opened paused released firstMs done
http stream resolutions historyWrites posMs synced cloud ranges bytes size requests
steadyRequests steadyBytes lastRequestMs lastByteMs serverCpuMs serverMaxRss
""".split())
WORDS = set("""
active inactive background main mini settings lyrics home collection chart search none idle loading
playing paused waiting ended visibility window settled released complete quit opened done auto return
""".split()) | report.WINDOWS.keys() | {""}


def check_events(pairs):
    obj = {}
    for key, value in pairs:
        require(key in KEYS and key not in obj, "事件记录含未知字段或重复键")
        if key in ("failures", "failureAt", "problem", "diskError"):
            require(not value, "事件记录含故障诊断")
        if key == "name":
            require(value != "failed", "事件记录含失败标记")
        for item in value if isinstance(value, list) else [value]:
            require(not isinstance(item, list), "事件数组格式异常")
            if isinstance(item, str):
                require(item in WORDS or re.fullmatch(r"(?:open|close|switch|show|interval)-[0-9]{1,3}", item),
                        "事件记录含测试词表以外的文本")
        obj[key] = value
    return obj


def screen(name, data):
    text = data.decode("utf8")
    if name == "environment.txt":
        require(ENVIRONMENT.fullmatch(text), "环境记录含未知字段或机器信息格式不受支持")
    elif name == "events.json":
        events = json.loads(text, object_pairs_hook=check_events)
        require(isinstance(events, dict), "事件记录格式异常")
    elif name == "processes.csv":
        # Also screen optional columns, including unused multiprocess energy cells.
        reader = csv.DictReader(io.StringIO(text), strict=True)
        require(set(reader.fieldnames or ()) <= set(COLUMNS) | {"energy_nj"}, "含非采样进程列")
        require(all(None not in row and re.fullmatch("[0-9]+", row.get("energy_nj", "0") or "")
                    for row in reader), "采样行含额外或异常字段")
    # report.identity checks both SHA files against exact asset/build names.


def snapshot(directory, root, staging):
    require(directory.absolute().parent == root and not directory.is_symlink() and directory.is_dir(),
            "只接受本机 results 的直接子目录")
    require_current_scenario(directory.name)
    tag = TAG.fullmatch(directory.name)
    require(tag and tag[1] in report.WINDOWS, "轮次名称与基准协议不符")
    copy = staging / directory.name
    copy.mkdir()
    for name in FILES:
        path = report.evidence(directory, name)
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
            meta = os.fstat(stream.fileno())
            require(stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1, "证据必须是无链接的普通文件")
            data = stream.read()
        screen(name, data)
        (copy / name).write_bytes(data)
    return copy


def package(directories, output, root=report.RESULTS):
    root = root.absolute()
    require(root.resolve(strict=True) == root, "基准根目录不能经过链接")
    require(output.suffix == ".zip" and not output.is_symlink() and not output.exists(), "需要全新的 .zip 文件")
    parent = output.parent.absolute()
    require(parent.resolve(strict=True) == parent and parent != root and root not in parent.parents,
            "输出目录不能经过链接或位于原始记录内")
    # Verify exactly the bytes to be published, even if the producer is still
    # writing. Use a private sibling directory to publish atomically without
    # replacing an archive that appeared during validation.
    with tempfile.TemporaryDirectory(dir=parent) as temp:
        staging = Path(temp)
        rounds = [snapshot(d, root, staging) for d in sorted(directories)]
        checked = report.collect(rounds, staging)
        require(rounds and not checked["invalid"], "含无效或重复轮次，请用 tools/report.py 检查原始数据")
        manifest = {"version": 1, "recompute": RECOMPUTE, "groups": [], "files": {}}
        for group in checked["groups"]:
            entries = {k: group[k] for k in ("scenario", "format", "build_sha256", "assets_sha256")}
            entries["trials"] = [row["trial"] for row in group["trials"]]
            require(all(name.startswith(f"{group['scenario']}-{group['format']}-") for name in entries["trials"]),
                    "轮次名称与环境记录不一致")
            manifest["groups"].append(entries)
        archive = staging / "evidence.zip"
        with zipfile.ZipFile(archive, "x") as z:
            for trial in rounds:
                for filename in FILES:
                    name = f"results/{trial.name}/{filename}"
                    data = (trial / filename).read_bytes()
                    manifest["files"][name] = hashlib.sha256(data).hexdigest()
                    z.writestr(zipfile.ZipInfo(name), data, compress_type=zipfile.ZIP_DEFLATED)
            z.writestr(zipfile.ZipInfo("MANIFEST.json"), json.dumps(manifest, indent=2, sort_keys=True) + "\n")
        os.link(archive, output)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, epilog="性能未达标的有效轮次会原样保留。")
    parser.add_argument("-o", "--output", type=Path, required=True, help="新的 ZIP 文件，不能位于原始记录内")
    parser.add_argument("directories", nargs="+", type=Path, help=".nsh/bench/results 下本次选定的轮次")
    args = parser.parse_args(argv)
    try:
        package(args.directories, args.output)
    except (ValueError, OSError, csv.Error, RuntimeError) as error:
        # Never print raw OS paths, JSON values or contents supplied by a caller.
        reason = str(error) if type(error) is ValueError else "文件不可用或记录格式异常"
        print("未生成证据包，" + reason, file=sys.stderr)
        return 1
    print(f"已打包 {len(args.directories)} 轮。解压后可运行 {RECOMPUTE}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
