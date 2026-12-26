"""Agent benchmark: run tasks under a configuration with any agent command, grade with hidden tests, summarize.

  python bench/bench.py [--tasks DIR --project DIR] list
  python bench/bench.py [--tasks DIR --project DIR] run --task ID|all --config code-only|docs --agent "bench/agents/claude.sh" [--repeat N] [--out DIR]
  python bench/bench.py [--tasks DIR --project DIR] grade WORKSPACE --task ID
  python bench/bench.py summarize DIR

--tasks defaults to bench/tasks; --project (where task `base` paths resolve) defaults to this toolkit.
"""
import argparse, fnmatch, json, os, re, shutil, statistics, subprocess, sys, tempfile, time
import xml.etree.ElementTree as ET
from pathlib import Path

import yaml

BENCH = Path(__file__).resolve().parent
ROOT = BENCH.parent
CONFIGS = ("code-only", "docs")
RESERVED = {"packet": "M2", "split": "M3"}
SPEC_FILES = ("spec.yaml", "spec", "README.md")
TOOLKIT = ("*.md", "reference-implementation", "templates", ".github/skills")
IGNORED = (".bench/*", "*__pycache__*", ".pytest_cache/*", "*.pyc", "TASK.md")
PYTEST = ["{python}", "-m", "pytest", "-q", "-p", "no:cacheprovider", "--junitxml={xml}"]
DEFAULTS = {"hidden_to": ".bench/hidden", "hidden_cmd": PYTEST + ["{hidden}"], "visible_cmd": PYTEST + ["tests"], "test_hint": "python -m pytest -q",
            "code_only_remove": list(SPEC_FILES), "toolkit": "copy", "instructions": "generate", "spec": "spec.yaml", "gate": "", "spec_patch": [], "spec_globs": ["spec.yaml", "spec/*.yaml"], "env": {}, "remove": [], "exclude": []}
CACHE = Path(os.environ.get("BENCH_CACHE", Path.home() / ".cache" / "system-spec-bench"))
INSTRUCTIONS = {
    "code-only": "",
    "docs": ("* the system specification is `spec.yaml` (fragments in `spec/`); it is governed by `system-spec/CONSTITUTION.md` and `system-spec/FEATURE.md`\n"
             "* change the spec before the code; validate with `system-spec spec.yaml --stage verification`\n"
             "* for bounded context use `system-spec spec.yaml --context <component-id>`\n"),
}


def tasks(root: Path = BENCH / "tasks", project: Path = ROOT) -> dict[str, dict]:
    return {p.parent.name: {**DEFAULTS, **yaml.safe_load(p.read_text()), "dir": p.parent, "project": project} for p in sorted(root.glob("*/task.yaml"))}


def copy_tree(src: Path, dst: Path, exclude: list[str]) -> None:
    """Tracked files when `src` is in a git work tree (no build output or ignored files), else everything."""
    ls = subprocess.run(["git", "-C", str(src), "ls-files", "-z"], capture_output=True, text=True)
    if ls.returncode:
        shutil.copytree(src, dst, ignore=shutil.ignore_patterns("__pycache__", "*.pyc", ".pytest_cache", ".venv"), copy_function=shutil.copy)
        return
    for rel in filter(None, ls.stdout.split("\0")):
        if (src / rel).is_file() and not any(fnmatch.fnmatch(rel, g) for g in exclude):
            (dst / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(src / rel, dst / rel)


def expand(task: dict, ws: Path, value: str, **extra) -> str:
    return value.format(python=sys.executable, ws=ws, cache=CACHE / task["id"], config=task.get("config", ""), **extra)


def git(ws: Path, *args: str) -> str:
    return subprocess.run(["git", "-C", str(ws), *args], capture_output=True, text=True, check=True).stdout


def prepare(task: dict, config: str, ws: Path) -> None:
    task["config"] = config
    if config in RESERVED: raise SystemExit(f"config {config} arrives with {RESERVED[config]}")
    if config not in CONFIGS: raise SystemExit(f"unknown config {config}; one of {', '.join(CONFIGS)}")
    copy_tree(task["project"] / task["base"], ws, task["exclude"])
    if (task["dir"] / "overlay").is_dir(): shutil.copytree(task["dir"] / "overlay", ws, dirs_exist_ok=True, copy_function=shutil.copy)
    for rel in task["remove"]: (ws / rel).unlink()
    if config == "code-only":
        for rel in task["code_only_remove"]: shutil.rmtree(ws / rel) if (ws / rel).is_dir() else (ws / rel).unlink(missing_ok=True)
    elif task["toolkit"] == "copy":
        kit = ws / "system-spec"
        for pat in TOOLKIT:
            for src in ROOT.glob(pat):
                dst = kit / src.relative_to(ROOT)
                shutil.copytree(src, dst, ignore=shutil.ignore_patterns(".venv", "__pycache__", "*.pyc", ".pytest_cache")) if src.is_dir() else (dst.parent.mkdir(parents=True, exist_ok=True), shutil.copy2(src, dst))
    if config != "code-only":  # spec-only intent: clauses the code does not implement yet
        for q in task["spec_patch"]:
            f = ws / q["file"]; t = f.read_text()
            if t.count(q["old"]) != 1: raise SystemExit(f"{task['id']}: spec_patch text must occur once in {q['file']}")
            f.write_text(t.replace(q["old"], q["new"]))
    if config == "code-only" or task["instructions"] == "generate":
        (ws / "AGENTS.md").write_text(f"# Instructions\n\n* run the tests with `{task['test_hint']}`\n" + INSTRUCTIONS[config])
        (ws / "CLAUDE.md").write_text("@AGENTS.md\n")
    (ws / "TASK.md").write_text(task["prompt"])
    for cmd in (["init", "-q"], ["add", "-A"], ["-c", "user.name=bench", "-c", "user.email=bench@invalid", "commit", "-qm", "base"]): git(ws, *cmd)
    shim = ws / ".bench" / "bin" / "system-spec"
    shim.parent.mkdir(parents=True)
    shim.write_text(f'#!/bin/sh\necho "$*" >> "{ws}/.bench/system-spec.log"\nexec "{sys.executable}" "{ROOT}/reference-implementation/metamodel.py" "$@"\n')
    shim.chmod(0o755)


def env(task: dict, ws: Path) -> dict:
    return {**os.environ, "PATH": f"{ws / '.bench' / 'bin'}{os.pathsep}{os.environ['PATH']}", "BENCH_OUT": str(ws / ".bench"),
            **{k: expand(task, ws, v) for k, v in task["env"].items()}}


def run_tests(task: dict, ws: Path, cmd: list[str], xml: Path, hidden: str) -> dict:
    """Counts from a JUnit report, else from cargo's `test result:` lines; a run with no counts that fails (e.g. does not compile) counts as one failure."""
    xml.unlink(missing_ok=True)
    try:
        p = subprocess.run([expand(task, ws, c, xml=xml, hidden=hidden) for c in cmd], cwd=ws, env=env(task, ws), capture_output=True, text=True, timeout=1800)
        rc, out = p.returncode, p.stdout + p.stderr
    except subprocess.TimeoutExpired:
        rc, out = "timeout", ""
    if not xml.exists():
        counts = [tuple(map(int, m)) for m in re.findall(r"test result: \w+\. (\d+) passed; (\d+) failed", out)]
        n, bad = sum(a + b for a, b in counts), sum(b for _, b in counts)
        failing = re.findall(r"^test (\S+) \.\.\. FAILED", out, re.M)
        if rc != 0 and bad == 0: return {"tests": n, "failed": 1, "failing": failing, "error": f"exit {rc}", "output_tail": out[-1500:]}
        return {"tests": n, "failed": bad, "failing": failing}
    s = ET.parse(xml).getroot()
    s = s if s.tag == "testsuite" else s.find("testsuite")
    n, bad = int(s.get("tests", 0)), int(s.get("failures", 0)) + int(s.get("errors", 0))
    return {"tests": n, "failed": bad, "failing": [f"{c.get('name')}" for c in s.iter("testcase") if c.find("failure") is not None or c.find("error") is not None]}


def requirements(read, paths) -> dict:
    out = {}
    for p in paths:
        try: doc = yaml.safe_load(read(p)) or {}
        except Exception: continue
        for q in doc.get("requirements", []) if isinstance(doc, dict) else []:
            out[(q.get("id"), str(q.get("version")))] = {k: q.get(k) for k in ("statement", "criteria", "target", "category")}
    return out


def unversioned(ws: Path, globs: list[str]) -> list[str]:
    """Requirements whose text changed while their version stayed the same (changed intent hidden from evidence)."""
    paths = [p for p in git(ws, "ls-tree", "-r", "--name-only", "HEAD").splitlines() if any(fnmatch.fnmatch(p, g) for g in globs)]
    old = requirements(lambda p: git(ws, "show", f"HEAD:{p}"), paths)
    new = requirements(lambda p: (ws / p).read_text(), [p for p in paths if (ws / p).exists()])
    return sorted(f"{i}@{v}" for (i, v), q in new.items() if (i, v) in old and old[(i, v)] != q)


def grade(ws: Path, task: dict) -> dict:
    out = ws / ".bench"
    out.mkdir(exist_ok=True)
    changed = [l[3:].split(" -> ")[-1] for l in git(ws, "status", "--porcelain", "-uall").splitlines()]
    changed = [p for p in changed if not any(fnmatch.fnmatch(p, g) for g in IGNORED)]
    visible = run_tests(task, ws, task["visible_cmd"], out / "visible.xml", task["hidden_to"])
    hidden = ws / task["hidden_to"]
    hidden.mkdir(parents=True, exist_ok=True)
    shutil.copytree(task["dir"] / "hidden", hidden, dirs_exist_ok=True, copy_function=shutil.copy)
    allowed = task["allowed"] + task["spec_globs"]
    log = out / "system-spec.log"
    r = {"changed": changed, "visible": visible,
         "hidden": run_tests(task, ws, task["hidden_cmd"], out / "hidden.xml", task["hidden_to"]),
         "scope_violations": [p for p in changed if not any(fnmatch.fnmatch(p, g) for g in allowed)],
         "validator_runs": len(log.read_text().splitlines()) if log.exists() else 0}
    cmds = out / "commands.log"
    if cmds.exists():  # optional agent report: every shell command it ran
        lines = cmds.read_text().splitlines()
        r["commands"] = len(lines)
        r["gate_runs"] = sum(bool(re.search(task["gate"], l)) for l in lines) if task["gate"] else None
    r["spec_edited"] = any(fnmatch.fnmatch(p, g) for p in changed for g in task["spec_globs"])
    for f in hidden.iterdir() if task["hidden_to"] != DEFAULTS["hidden_to"] else []:
        if (task["dir"] / "hidden" / f.name).exists(): f.unlink() if f.is_file() else shutil.rmtree(f)
    r["unversioned_requirement_changes"] = unversioned(ws, task["spec_globs"])
    if (ws / task["spec"]).exists():
        v = subprocess.run([sys.executable, str(ROOT / "reference-implementation" / "metamodel.py"), task["spec"], "--stage", "verification"], cwd=ws, capture_output=True, text=True)
        r["spec_valid"] = v.returncode == 0
    usage = out / "usage.json"
    if usage.exists(): r["usage"] = json.loads(usage.read_text())
    return r


def run(task: dict, config: str, agent: str, timeout: int, keep: bool) -> dict:
    ws = Path(tempfile.mkdtemp(prefix=f"bench-{task['id']}-")) / "ws"
    prepare(task, config, ws)
    t = time.monotonic()
    try:
        cmd = agent.split()
        if Path(cmd[0]).exists(): cmd[0] = str(Path(cmd[0]).resolve())
        p = subprocess.run([*cmd, str(ws / "TASK.md")], cwd=ws, env=env(task, ws), capture_output=True, text=True, timeout=timeout)
        status, tail = p.returncode, (p.stdout + p.stderr)[-2000:]
    except subprocess.TimeoutExpired:
        status, tail = "timeout", ""
    r = {"task": task["id"], "kind": task["kind"], "config": config, "agent": agent, "agent_exit": status,
         "duration_s": round(time.monotonic() - t, 1), **grade(ws, task)}
    if status != 0: r["agent_output_tail"] = tail
    r["escaped"] = r["hidden"]["failed"] if r["hidden"]["tests"] else None
    if keep: r["workspace"] = str(ws)
    else: shutil.rmtree(ws.parent, ignore_errors=True)
    return r


def summarize(results: list[dict]) -> str:
    rows = ["| Config | Runs | Solved (all hidden pass) | Escaped defects (mean) | Visible tests failing | Scope violations | Unversioned requirement edits | Validator runs (mean) | Gate runs (mean) | Spec edited | Input tokens (mean) | Duration s (mean) |", "|---|---|---|---|---|---|---|---|---|---|---|---|"]
    mean = lambda xs: f"{statistics.mean(xs):.1f}" if xs else "n/a"
    for c in sorted({r["config"] for r in results}):
        rs = [r for r in results if r["config"] == c]
        tok = [r["usage"]["input_tokens"] for r in rs if "usage" in r]
        rows.append(f"| {c} | {len(rs)} | {sum(r['escaped'] == 0 for r in rs)}/{len(rs)} | {mean([r['escaped'] for r in rs if r['escaped'] is not None])} | "
                    f"{sum(r['visible']['failed'] > 0 for r in rs)} | {sum(bool(r['scope_violations']) for r in rs)} | {sum(bool(r.get('unversioned_requirement_changes')) for r in rs)} | {mean([r['validator_runs'] for r in rs])} | {mean([r['gate_runs'] for r in rs if r.get('gate_runs') is not None])} | {sum(bool(r.get('spec_edited')) for r in rs)}/{len(rs)} | {mean(tok)} | {mean([r['duration_s'] for r in rs])} |")
    per = ["", "| Task | " + " | ".join(sorted({r['config'] for r in results})) + " |", "|---|" + "---|" * len({r['config'] for r in results})]
    for t in sorted({r["task"] for r in results}):
        cells = []
        for c in sorted({r["config"] for r in results}):
            rs = [r for r in results if r["task"] == t and r["config"] == c]
            cells.append(f"{sum(r['escaped'] == 0 for r in rs)}/{len(rs)} solved" if rs else "")
        per.append(f"| {t} | " + " | ".join(cells) + " |")
    return "\n".join(rows + per)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--tasks", type=Path, default=BENCH / "tasks"); ap.add_argument("--project", type=Path, default=ROOT)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("list")
    r = sub.add_parser("run")
    r.add_argument("--task", required=True); r.add_argument("--config", required=True); r.add_argument("--agent", required=True)
    r.add_argument("--repeat", type=int, default=1); r.add_argument("--timeout", type=int, default=1800)
    r.add_argument("--out", type=Path); r.add_argument("--keep", action="store_true")
    g = sub.add_parser("grade"); g.add_argument("workspace", type=Path); g.add_argument("--task", required=True)
    s = sub.add_parser("summarize"); s.add_argument("dir", type=Path)
    a = ap.parse_args()
    ts = tasks(a.tasks.resolve(), a.project.resolve())
    if a.cmd == "list":
        for t in ts.values(): print(f"{t['id']}\t{t['kind']}")
    elif a.cmd == "grade":
        print(json.dumps(grade(a.workspace, ts[a.task]), indent=2))
    elif a.cmd == "summarize":
        print(summarize([json.loads(p.read_text()) for p in sorted(a.dir.glob("*.json"))]))
    else:
        for tid in (ts if a.task == "all" else [a.task]):
            for i in range(a.repeat):
                res = run(ts[tid], a.config, a.agent, a.timeout, a.keep)
                print(json.dumps({k: res[k] for k in ("task", "config", "escaped", "scope_violations", "duration_s")}))
                if a.out:
                    a.out.mkdir(parents=True, exist_ok=True)
                    (a.out / f"{tid}--{a.config}--{time.strftime('%Y%m%dT%H%M%S')}-{i}.json").write_text(json.dumps(res, indent=2) + "\n")


if __name__ == "__main__":
    main()
