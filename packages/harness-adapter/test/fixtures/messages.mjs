export const fixtureReply = "GWork synthetic model reply";

export function writeReply(
  response,
  content = { type: "text", text: fixtureReply },
  stopReason = "end_turn",
) {
  const frames = [
    ["message_start", { message: { id: "gwork-fixture", model: "deepseek-v4-pro", usage: { input_tokens: 5, output_tokens: 0 } } }],
    ["content_block_start", { index: 0, content_block: content }],
    ["content_block_stop", { index: 0 }],
    ["message_delta", { delta: { stop_reason: stopReason }, usage: { output_tokens: 3 } }],
    ["message_stop", {}],
  ];
  response.end(frames.map(([type, fields]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`).join(""));
}
