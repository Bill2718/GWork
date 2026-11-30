"""Generate and open a synthetic O01 artifact corpus with LibreOffice.

This checks format readability in a local synthetic environment. It does not
measure Microsoft Office compatibility or production acceptance thresholds.
"""

import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

from pypdf import PdfReader

from report import ARTIFACTS, generate


def sha256(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def libreoffice_version(executable):
    result = subprocess.run(
        [executable, "--version"], check=True, capture_output=True, text=True,
    )
    return (result.stdout or result.stderr).strip()


def open_with_libreoffice(executable, source, output_dir, profile_dir, env):
    output_dir.mkdir(parents=True, exist_ok=True)
    profile_dir.mkdir(parents=True, exist_ok=True)
    command = [
        executable,
        f"-env:UserInstallation={profile_dir.as_uri()}",
        "--headless", "--norestore", "--nodefault", "--convert-to", "pdf",
        "--outdir", str(output_dir), str(source),
    ]
    result = subprocess.run(command, capture_output=True, text=True, env=env)
    converted = output_dir / f"{source.stem}.pdf"
    if result.returncode != 0 or not converted.is_file() or converted.stat().st_size == 0:
        detail = (result.stdout + "\n" + result.stderr).strip()
        raise RuntimeError(f"LibreOffice failed for {source.name}: {detail}")
    # Reopen LibreOffice's output too, so a zero exit code alone is not enough.
    pages = len(PdfReader(converted).pages)
    if pages < 1:
        raise RuntimeError(f"LibreOffice produced a PDF with no pages: {source.name}")
    return {"openedPdfPages": pages}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, type=Path, help="New output directory")
    parser.add_argument("--bundles", type=int, default=25,
                        help="Number of four-file bundles (default: 25 = 100 artifacts)")
    parser.add_argument("--soffice", default=shutil.which("soffice"),
                        help="LibreOffice executable (default: PATH lookup)")
    args = parser.parse_args()
    if args.bundles < 1:
        parser.error("--bundles must be at least 1")
    if not args.soffice:
        parser.error("LibreOffice soffice is not on PATH; pass --soffice")
    if args.out.exists():
        parser.error(f"output directory already exists: {args.out}")

    repository = Path(__file__).resolve().parents[2]
    fixtures = repository / "tests" / "fixtures" / "procurement"
    sample = json.loads((fixtures / "expected.json").read_text(encoding="utf-8"))
    source_csv = fixtures / "orders.csv"
    import csv
    with source_csv.open(encoding="utf-8", newline="") as stream:
        rows = list(csv.DictReader(stream))
    grants = [
        {"id": row["order_id"], "promisedDate": row["promised_date"],
         "openQuantity": int(row["open_quantity"])}
        for row in rows if row["owner_scope"] == "A"
    ]

    args.out.parent.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix=".gwork-t09-", dir=args.out.parent))
    working = staging / ".acceptance"
    working.mkdir()
    authorized = working / "authorized.json"
    authorized.write_text(json.dumps(grants), encoding="utf-8")
    env = os.environ.copy()
    # This macOS fontconfig path lets bundled LibreOffice see system CJK fonts.
    fontconfig = Path("/opt/homebrew/etc/fonts/fonts.conf")
    if "FONTCONFIG_FILE" not in env and fontconfig.is_file():
        env["FONTCONFIG_FILE"] = str(fontconfig)

    base = {
        "schemaVersion": 1,
        "createdAt": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
        "synthetic": True,
        "bundles": args.bundles,
        "expectedOverdueOrdersActorA": len(sample["actorA"]["overdue"]),
        "libreOffice": libreoffice_version(args.soffice),
        "sourceXlsxSha256": sha256(fixtures / "orders-input.xlsx"),
        "items": [],
    }
    try:
        for bundle_number in range(1, args.bundles + 1):
            # Distinct artifactVersion values make each generated set independently traceable.
            bundle = staging / f"bundle-{bundle_number:03d}"
            generate(
                fixtures / "orders-input.xlsx", authorized, fixtures / "policy.json",
                bundle, version=bundle_number,
            )
            validation_dir = working / f"bundle-{bundle_number:03d}"
            for name, media_type in ARTIFACTS:
                source = bundle / name
                converted = open_with_libreoffice(
                    args.soffice, source, validation_dir / "opened", validation_dir / "profile", env,
                )
                base["items"].append({
                    "bundle": bundle_number,
                    "path": str(source.relative_to(staging)),
                    "mediaType": media_type,
                    "sizeBytes": source.stat().st_size,
                    "sha256": sha256(source),
                    "openedByLibreOffice": True,
                    **converted,
                })
        base["artifactCount"] = len(base["items"])
        base["openedCount"] = sum(item["openedByLibreOffice"] for item in base["items"])
        if base["artifactCount"] != args.bundles * len(ARTIFACTS):
            raise RuntimeError("artifact count did not match requested bundle count")
        report_path = staging / "acceptance.json"
        report_path.write_text(json.dumps(base, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    except BaseException:
        # All generated files are confined to this script-owned staging directory.
        shutil.rmtree(staging)
        raise

    # Retain generated source artifacts and report; discard conversion/profile QA data.
    shutil.rmtree(working)
    staging.rename(args.out)
    print(json.dumps({
        "artifactCount": base["artifactCount"],
        "openedCount": base["openedCount"],
        "libreOffice": base["libreOffice"],
        "report": str((args.out / "acceptance.json").resolve()),
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
