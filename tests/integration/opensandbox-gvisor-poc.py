#!/usr/bin/env python3
"""Limited, secret-free Linux POC for the pinned OpenSandbox + gVisor stack."""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import time
from datetime import timedelta

from opensandbox import Sandbox
from opensandbox.config import ConnectionConfig
from opensandbox.exceptions import SandboxApiException
from opensandbox.models import NetworkPolicy


IMAGE = os.environ["GWORK_OPENSANDBOX_SMOKE_IMAGE"]
API_KEY = os.environ["OPEN_SANDBOX_API_KEY"]
METADATA = {"gwork.poc": "opensandbox-gvisor"}


def docker_inspect(sandbox_id: str) -> dict[str, object]:
    output = subprocess.check_output(
        ["docker", "inspect", f"sandbox-{sandbox_id}"], text=True
    )
    return json.loads(output)[0]


async def command(sandbox: Sandbox, text: str) -> str:
    execution = await sandbox.commands.run(text)
    if execution.error is not None or execution.exit_code not in (None, 0):
        raise RuntimeError(f"Sandbox command failed: {execution.error!r}")
    return execution.text.strip()


async def main() -> None:
    config = ConnectionConfig(
        domain="127.0.0.1:8080",
        api_key=API_KEY,
        use_server_proxy=True,
        disable_metrics=True,
    )
    sandboxes: list[Sandbox] = []
    sandbox_a: Sandbox | None = None
    sandbox_b: Sandbox | None = None
    try:
        common = {
            "image": IMAGE,
            "timeout": timedelta(minutes=5),
            "ready_timeout": timedelta(seconds=90),
            "resource": {"cpu": "1", "memory": "256Mi"},
            "entrypoint": ["sh", "-c", "while :; do sleep 1; done"],
            "connection_config": config,
        }
        sandbox_a = await Sandbox.create(
            **common, metadata={**METADATA, "gwork.run": "A"}
        )
        sandboxes.append(sandbox_a)
        sandbox_b = await Sandbox.create(
            **common, metadata={**METADATA, "gwork.run": "B"}
        )
        sandboxes.append(sandbox_b)
        assert sandbox_a.id != sandbox_b.id, "OpenSandbox reused a sandbox ID"

        for sandbox in (sandbox_a, sandbox_b):
            inspected = docker_inspect(sandbox.id)
            runtime = inspected["HostConfig"]["Runtime"]  # type: ignore[index]
            assert runtime == "runsc", f"Expected runsc runtime, got {runtime!r}"
            host_config = inspected["HostConfig"]  # type: ignore[assignment]
            assert host_config["Memory"] == 268435456, "256Mi memory limit not applied"
            assert host_config["NanoCpus"] == 1_000_000_000, "1 CPU limit not applied"
        print("PASS: both OpenSandbox API sandboxes use runsc with CPU/memory limits")

        assert await command(sandbox_a, "printf A > /tmp/gwork-scope") == ""
        assert await command(sandbox_b, "test ! -e /tmp/gwork-scope && printf isolated") == "isolated"
        assert await command(sandbox_a, "test \"$(cat /tmp/gwork-scope)\" = A && printf private") == "private"
        print("PASS: A/B workspaces are separate at the same absolute path")

        a_id = sandbox_a.id
        await sandbox_a.destroy()
        sandboxes.remove(sandbox_a)
        sandbox_a = None
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            result = subprocess.run(
                ["docker", "inspect", f"sandbox-{a_id}"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
            )
            if result.returncode != 0:
                break
            await asyncio.sleep(0.25)
        else:
            raise AssertionError("A sandbox container remained after API destroy")

        b_state = docker_inspect(sandbox_b.id)["State"]  # type: ignore[index]
        assert b_state["Running"] is True, "B stopped when A was destroyed"
        assert await command(sandbox_b, "printf run-b-survived") == "run-b-survived"
        print("PASS: destroying A removes its container while B remains running")

        unexpected_policy_sandbox: Sandbox | None = None
        try:
            unexpected_policy_sandbox = await Sandbox.create(
                **common,
                metadata={**METADATA, "gwork.run": "egress-policy-rejection"},
                network_policy=NetworkPolicy(default_action="deny", egress=[]),
            )
        except SandboxApiException as error:
            assert error.status_code == 400, (
                f"Expected gVisor network policy to fail closed with HTTP 400, "
                f"got {error.status_code}"
            )
            print("PASS: OpenSandbox rejects egress policy with gVisor (HTTP 400)")
        else:
            assert unexpected_policy_sandbox is not None
            sandboxes.append(unexpected_policy_sandbox)
            raise AssertionError("OpenSandbox unexpectedly accepted network policy with gVisor")
    finally:
        for sandbox in reversed(sandboxes):
            try:
                await sandbox.destroy()
            except Exception as error:  # cleanup errors must fail the POC
                raise RuntimeError("OpenSandbox API cleanup failed") from error


if __name__ == "__main__":
    asyncio.run(main())
