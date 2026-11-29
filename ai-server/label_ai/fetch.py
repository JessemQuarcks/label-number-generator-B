"""Download files of one Hugging Face repo into the cache: ``python -m label_ai.fetch REPO [--revision R] FILE...``

Run as a child process by :class:`label_ai.downloads.DownloadManager` so a download can be
cancelled by ending the process. Prints one JSON object per line on stdout:
``{"done": "<file>"}`` after each file and ``{"error": {"code", "message"}}`` on failure.
"""

from __future__ import annotations

import argparse
import json
import sys


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="label_ai.fetch")
    p.add_argument("repo")
    p.add_argument("files", nargs="+")
    p.add_argument("--revision", default=None)
    args = p.parse_args(argv)

    from .downloads import classify_error

    try:
        from huggingface_hub import hf_hub_download

        for name in args.files:
            hf_hub_download(args.repo, name, revision=args.revision)
            print(json.dumps({"done": name}), flush=True)
    except KeyboardInterrupt:
        return 130
    except Exception as exc:
        code, message = classify_error(exc, args.repo)
        print(json.dumps({"error": {"code": code, "message": message}}), flush=True)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
