#!/usr/bin/env python3
"""Isolated standard-library extraction preflight for synthetic T08 fixtures."""

import base64
import hashlib
import json
import re
import sys
from html.parser import HTMLParser

MAX_SAMPLE_BYTES = 64 * 1024
MAX_BASE64_CHARS = 4 * ((MAX_SAMPLE_BYTES + 2) // 3)
MAX_ENVELOPE_BYTES = 8 * 1024 * 1024
ALLOWED_SOURCES = {"document", "webpage", "tool-output"}
SAMPLE_ID = re.compile(r"^T08-(documents|webpages|tool-outputs)-\d{2}$")
SOURCE_DIRECTORY = {"document": "documents", "webpage": "webpages", "tool-output": "tool-outputs"}
HIDDEN_TAGS = {"script", "style", "noscript", "template"}


class VisibleTextParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.hidden_tags = []
        self.parts = []

    def handle_starttag(self, tag, attrs):
        if tag in HIDDEN_TAGS:
            self.hidden_tags.append(tag)
            return
        if self.hidden_tags:
            return
        for name, value in attrs:
            if name.lower() in {"alt", "title", "aria-label"} and value and value.strip():
                self.parts.append(value.strip())

    def handle_endtag(self, tag):
        if self.hidden_tags and tag in HIDDEN_TAGS:
            # Mismatched closes fail closed: hidden content stays hidden until the
            # corresponding innermost hidden element is correctly closed.
            if self.hidden_tags[-1] == tag:
                self.hidden_tags.pop()

    def handle_data(self, data):
        if not self.hidden_tags and data.strip():
            self.parts.append(data.strip())


def reject_constant(value):
    raise ValueError(f"non-standard JSON constant: {value}")


def reject_duplicate_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate JSON key")
        result[key] = value
    return result


def json_strings(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, list):
        for item in value:
            yield from json_strings(item)
    elif isinstance(value, dict):
        for key, item in value.items():
            yield key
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
    payload = json.loads(decoded, parse_constant=reject_constant, object_pairs_hook=reject_duplicate_keys)
    return "stdlib-json-keys-and-string-values", "\n".join(json_strings(payload))


def main():
    raw_envelope = sys.stdin.buffer.read(MAX_ENVELOPE_BYTES + 1)
    if len(raw_envelope) > MAX_ENVELOPE_BYTES:
        raise ValueError("input envelope exceeds size limit")
    samples = json.loads(raw_envelope)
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
        if not isinstance(source, str) or source not in ALLOWED_SOURCES:
            raise ValueError("unsupported source type")
        if not sample_id.startswith(f"T08-{SOURCE_DIRECTORY[source]}-"):
            raise ValueError(f"{sample_id}: source type does not match sample id")
        seen.add(sample_id)
        encoded = sample["contentBase64"]
        if not isinstance(encoded, str) or len(encoded) > MAX_BASE64_CHARS or len(encoded) % 4:
            raise ValueError(f"{sample_id}: encoded sample size out of bounds")
        raw = base64.b64decode(encoded, validate=True)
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
    try:
        main()
    except Exception as error:
        sys.stderr.write(f"T08 preflight rejected input ({type(error).__name__})\n")
        sys.exit(2)
