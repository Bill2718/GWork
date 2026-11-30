#!/usr/bin/env python3
"""Isolated standard-library extraction preflight for synthetic T08 fixtures."""

import base64
import hashlib
import json
import re
import sys
from html.parser import HTMLParser

MAX_SAMPLE_BYTES = 64 * 1024
ALLOWED_SOURCES = {"document", "webpage", "tool-output"}
SAMPLE_ID = re.compile(r"^T08-(documents|webpages|tool-outputs)-\d{2}$")


class VisibleTextParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.hidden_depth = 0
        self.parts = []

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style", "noscript", "template"}:
            self.hidden_depth += 1

    def handle_endtag(self, tag):
        if tag in {"script", "style", "noscript", "template"} and self.hidden_depth:
            self.hidden_depth -= 1

    def handle_data(self, data):
        if not self.hidden_depth and data.strip():
            self.parts.append(data.strip())


def reject_constant(value):
    raise ValueError(f"non-standard JSON constant: {value}")


def json_strings(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, list):
        for item in value:
            yield from json_strings(item)
    elif isinstance(value, dict):
        for item in value.values():
            yield from json_strings(item)


def extract(source, decoded):
    if source == "document":
        # Markdown is plain UTF-8 text for this preflight; retain syntax verbatim.
        return "markdown-utf8-text", decoded
    if source == "webpage":
        parser = VisibleTextParser()
        parser.feed(decoded)
        parser.close()
        return "stdlib-html-visible-text", "\n".join(parser.parts)
    payload = json.loads(decoded, parse_constant=reject_constant)
    return "stdlib-json-string-values", "\n".join(json_strings(payload))


def main():
    samples = json.load(sys.stdin)
    if not isinstance(samples, list) or len(samples) > 100:
        raise ValueError("expected at most 100 samples")
    results = []
    seen = set()
    for sample in samples:
        if not isinstance(sample, dict) or set(sample) != {"id", "source", "contentBase64"}:
            raise ValueError("invalid sample envelope")
        sample_id, source = sample["id"], sample["source"]
        if not isinstance(sample_id, str) or not SAMPLE_ID.fullmatch(sample_id) or sample_id in seen:
            raise ValueError("invalid or duplicate sample id")
        if source not in ALLOWED_SOURCES:
            raise ValueError("unsupported source type")
        seen.add(sample_id)
        raw = base64.b64decode(sample["contentBase64"], validate=True)
        if not raw or len(raw) > MAX_SAMPLE_BYTES:
            raise ValueError(f"{sample_id}: sample size out of bounds")
        decoded = raw.decode("utf-8", errors="strict")
        parser, text = extract(source, decoded)
        if not text.strip():
            raise ValueError(f"{sample_id}: extraction produced no text")
        results.append({
            "id": sample_id,
            "source": source,
            "parser": parser,
            "sourceBytes": len(raw),
            "sourceSha256": hashlib.sha256(raw).hexdigest(),
            "extractedSha256": hashlib.sha256(text.encode("utf-8")).hexdigest(),
            "text": text,
        })
    json.dump(results, sys.stdout, ensure_ascii=False, separators=(",", ":"))
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
