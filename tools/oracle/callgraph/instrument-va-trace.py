#!/usr/bin/env python3
"""Idempotent Pass 1 + hardened Pass 2 full-AST VA trace gate.

Delegates to the unified single-parse TypeScript Compiler API auditor
`tools/oracle/callgraph/audit-va-trace-ast.mjs`.

Usage:
  python3 tools/oracle/callgraph/instrument-va-trace.py --check [--json]
  python3 tools/oracle/callgraph/instrument-va-trace.py --apply [--json]
  python3 tools/oracle/callgraph/instrument-va-trace.py --audit-root <DIR> [--manifest <PATH>] [--json]
  python3 tools/oracle/callgraph/instrument-va-trace.py --audit-file <FILE> [--audit-file <FILE> ...] [--audit-root <DIR>] [--manifest <PATH>] [--json]
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", "..", ".."))
AUDITOR_MJS = os.path.join(SCRIPT_DIR, "audit-va-trace-ast.mjs")


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Verify or apply manifest-bound VA trace instrumentation with full-AST audit."
    )
    parser.add_argument("--check", action="store_true", help="Run Pass 1 + Pass 2 AST check on repo")
    parser.add_argument("--apply", action="store_true", help="Apply Pass 1 edits in place, then run Pass 2 AST audit")
    parser.add_argument("--audit-root", metavar="DIR", help="Run Pass 2 AST audit against a custom root directory")
    parser.add_argument(
        "--audit-file",
        action="append",
        default=[],
        metavar="FILE",
        help="Run Pass 2 AST audit against specific file(s) (repeatable)",
    )
    parser.add_argument("--manifest", metavar="PATH", help="Override manifest-113c.json path")
    parser.add_argument("--json", action="store_true", help="Emit machine-readable JSON report to stdout")
    args = parser.parse_args()

    mode_flags = int(bool(args.check)) + int(bool(args.apply)) + int(bool(args.audit_root or args.audit_file))
    if mode_flags == 0:
        parser.error("one of --check, --apply, --audit-root, or --audit-file is required")
    if (args.check and args.apply) or ((args.check or args.apply) and (args.audit_root or args.audit_file)):
        parser.error("--check, --apply, and --audit-root/--audit-file are mutually exclusive")

    cmd = ["node", AUDITOR_MJS, "--repo-root", REPO_ROOT]
    if args.check:
        cmd.extend(["--mode", "check"])
    elif args.apply:
        cmd.extend(["--mode", "apply"])
    else:
        cmd.extend(["--mode", "audit"])
        audit_root = os.path.abspath(args.audit_root) if args.audit_root else None
        if audit_root:
            cmd.extend(["--audit-root", audit_root])
        for audit_file in args.audit_file:
            # A relative --audit-file belongs to --audit-root when one is given, otherwise to the
            # caller's working directory. It is made absolute here, before the auditor runs with
            # cwd=REPO_ROOT, so it can never be shadowed by a same-named file in the repository.
            if not os.path.isabs(audit_file):
                audit_file = os.path.join(audit_root or os.getcwd(), audit_file)
            cmd.extend(["--audit-file", os.path.normpath(audit_file)])

    if args.manifest:
        cmd.extend(["--manifest", os.path.abspath(args.manifest)])
    if args.json:
        cmd.append("--json")

    proc = subprocess.run(cmd, cwd=REPO_ROOT, check=False)
    return proc.returncode


if __name__ == "__main__":
    sys.exit(main())
