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
from openpyxl import Workbook, load_workbook
from docx import Document
from pptx import Presentation

from report import ARTIFACTS, SOURCE_COLUMNS, generate


WORKLOADS = (0, 1, 5, 20, 100)
AS_OF = "2026-11-30"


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


def make_synthetic_inputs(source_xlsx, grant_json, row_count, variant):
    """Create one distinct authorized source pair under the private staging dir."""
    from datetime import date, timedelta

    anchor = date.fromisoformat(AS_OF)
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Orders"
    sheet.append(SOURCE_COLUMNS)
    grants = []
    risk_levels = set()
    input_rows = max(row_count, 1)
    for index in range(1, input_rows + 1):
        # Workload 0 contains one authorized but not-yet-due order, hence no risks.
        overdue_days = 0 if row_count == 0 else 2 + ((index + variant) % 12)
        promised_date = anchor - timedelta(days=overdue_days)
        quantity = 1 + ((index * 17 + variant * 29 + row_count * 3) % 997)
        if row_count:
            risk_levels.add("高风险" if overdue_days >= 7 else "待跟进")
        order_id = f"GWORK-P{index:03d}"
        supplier = f"合成供应商{variant + 1:02d}-{(index * 7 + variant) % 13:02d}"
        sheet.append((order_id, supplier, "A", promised_date.isoformat(), quantity))
        grants.append({
            "id": order_id,
            "promisedDate": promised_date.isoformat(),
            "openQuantity": quantity,
        })
    workbook.save(source_xlsx)
    workbook.close()
    grant_json.write_text(json.dumps(grants, ensure_ascii=False), encoding="utf-8")
    risk_ids = [] if row_count == 0 else [item["id"] for item in grants]
    return {
        "requestedRiskRows": row_count,
        "inputRows": input_rows,
        "variant": variant + 1,
        "supplierPattern": f"合成供应商{variant + 1:02d}-NN",
        "riskLevels": sorted(risk_levels),
        "expectedRiskIds": risk_ids,
        "sourceXlsxSha256": sha256(source_xlsx),
        "authorizedGrantSha256": sha256(grant_json),
    }


def assert_artifact_content(path, kind, expected_ids):
    """Assert each native artifact contains the expected risk rows."""
    expected_ids = set(expected_ids)
    if kind == ".xlsx":
        workbook = load_workbook(path, read_only=True, data_only=True)
        try:
            actual = {row[0] for row in workbook["逾期风险"].iter_rows(
                min_row=5, values_only=True,
            ) if row[0]}
        finally:
            workbook.close()
    elif kind == ".pptx":
        presentation = Presentation(path)
        actual = {
            cell.text
            for slide in presentation.slides
            for shape in slide.shapes if shape.has_table
            for row_index, row in enumerate(shape.table.rows) if row_index > 0
            for cell in row.cells
            if cell.text.startswith("GWORK-P")
        }
    elif kind == ".docx":
        document = Document(path)
        actual = {
            row.cells[0].text
            for row in document.tables[1].rows[1:]
            if row.cells[0].text.startswith("GWORK-P")
        }
    elif kind == ".pdf":
        text = "\n".join(page.extract_text() or "" for page in PdfReader(path).pages)
        actual = {order_id for order_id in expected_ids if order_id in text}
    else:
        raise ValueError(f"Unsupported artifact extension: {kind}")
    passed = actual == expected_ids
    if not passed:
        raise AssertionError(
            f"content mismatch for {path.name}: expected {len(expected_ids)} IDs, "
            f"found {len(actual)}"
        )
    return {"passed": True, "expectedRiskRows": len(expected_ids), "matchedRiskIds": len(actual)}


def assert_rendered_content(path, expected_ids):
    """Check expected order IDs survived LibreOffice's rendered PDF output."""
    text = "\n".join(page.extract_text() or "" for page in PdfReader(path).pages)
    missing = sorted(order_id for order_id in expected_ids if order_id not in text)
    if missing:
        raise AssertionError(
            f"rendered output lost {len(missing)} expected order IDs in {path.name}"
        )
    return {"passed": True, "expectedRiskRows": len(expected_ids),
            "matchedRiskIds": len(expected_ids)}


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
    # Probe before creating the parent/staging path so a broken executable leaves
    # no filesystem residue.
    office_version = libreoffice_version(args.soffice)

    repository = Path(__file__).resolve().parents[2]
    fixtures = repository / "tests" / "fixtures" / "procurement"
    args.out.parent.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix=".gwork-t09-", dir=args.out.parent))
    working = staging / ".acceptance"
    try:
        working.mkdir()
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
            "workloadPlan": [
                {
                    "requestedRiskRows": workload,
                    "bundles": sum(
                        1 for bundle_number in range(1, args.bundles + 1)
                        if WORKLOADS[(bundle_number - 1) % len(WORKLOADS)] == workload
                    ),
                }
                for workload in WORKLOADS
            ],
            "libreOffice": office_version,
            "items": [],
        }
        for bundle_number in range(1, args.bundles + 1):
            workload_index = (bundle_number - 1) % len(WORKLOADS)
            variant = (bundle_number - 1) // len(WORKLOADS)
            workload = WORKLOADS[workload_index]
            # Distinct artifactVersion values make each generated set independently traceable.
            bundle = staging / f"bundle-{bundle_number:03d}"
            source_xlsx = working / f"source-{bundle_number:03d}.xlsx"
            authorized = working / f"authorized-{bundle_number:03d}.json"
            workload_data = make_synthetic_inputs(
                source_xlsx, authorized, workload, variant,
            )
            generate(
                source_xlsx, authorized, fixtures / "policy.json",
                bundle, version=bundle_number,
            )
            validation_dir = working / f"bundle-{bundle_number:03d}"
            for name, media_type in ARTIFACTS:
                source = bundle / name
                converted = open_with_libreoffice(
                    args.soffice, source, validation_dir / "opened", validation_dir / "profile", env,
                )
                rendered_content_assertion = assert_rendered_content(
                    validation_dir / "opened" / f"{source.stem}.pdf",
                    workload_data["expectedRiskIds"],
                )
                content_assertion = assert_artifact_content(
                    source, source.suffix.lower(), workload_data["expectedRiskIds"],
                )
                base["items"].append({
                    "bundle": bundle_number,
                    "workload": {
                        **{key: value for key, value in workload_data.items() if key != "expectedRiskIds"},
                        "contentAssertion": content_assertion,
                    },
                    "path": str(source.relative_to(staging)),
                    "mediaType": media_type,
                    "sizeBytes": source.stat().st_size,
                    "sha256": sha256(source),
                    "openedByLibreOffice": True,
                    **converted,
                    "renderedContentAssertion": rendered_content_assertion,
                })
        base["artifactCount"] = len(base["items"])
        base["openedCount"] = sum(item["openedByLibreOffice"] for item in base["items"])
        if base["artifactCount"] != args.bundles * len(ARTIFACTS):
            raise RuntimeError("artifact count did not match requested bundle count")
        report_path = staging / "acceptance.json"
        report_path.write_text(json.dumps(base, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        # Retain generated source artifacts and report; discard conversion/profile QA data.
        shutil.rmtree(working)
        staging.rename(args.out)
    except BaseException:
        # All generated files are confined to this script-owned staging directory.
        if staging.exists():
            shutil.rmtree(staging)
        raise

    print(json.dumps({
        "artifactCount": base["artifactCount"],
        "openedCount": base["openedCount"],
        "libreOffice": base["libreOffice"],
        "report": str((args.out / "acceptance.json").resolve()),
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
