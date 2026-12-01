import assert from "node:assert/strict";

export async function browserSession(url) {
  const response = await fetch(url);
  assert.equal(response.status, 200);
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  assert.match(cookie, /^gwork_demo=[0-9a-f-]+$/u);
  assert.match(await response.text(), /GWork/u);
  return cookie;
}

export async function* stream(response) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^text\/event-stream/u);
  let pending = "";
  for await (const text of response.body.pipeThrough(new TextDecoderStream())) {
    pending += text;
    let separator = pending.indexOf("\n\n");
    while (separator >= 0) {
      const [id, data] = pending.slice(0, separator).split("\n");
      pending = pending.slice(separator + 2);
      const event = JSON.parse(data.slice("data: ".length));
      assert.equal(id, `id: ${event.seq}`);
      yield event;
      separator = pending.indexOf("\n\n");
    }
  }
  assert.equal(pending, "");
}
