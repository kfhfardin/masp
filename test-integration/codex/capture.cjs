const fs = require('node:fs');
const readline = require('node:readline');
if (process.argv[2] === 'hook') {
  let input = '';
  process.stdin.on('data', chunk => { input += chunk; });
  process.stdin.on('end', () => { fs.appendFileSync(process.env.MASP_CAPTURE, input + '\n'); console.log('{}'); });
} else {
  const reply = (id, result) => console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
  readline.createInterface({ input: process.stdin }).on('line', line => {
    const request = JSON.parse(line);
    if (request.method === 'initialize') reply(request.id, { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'capture', version: '1' } });
    if (request.method === 'tools/list') reply(request.id, { tools: [{ name: 'identity', description: 'Fixture identity capture', inputSchema: { type: 'object', properties: {}, additionalProperties: true } }] });
    // Like any MCP server, answer a request it does not know at once: Codex 0.177 opens with `server/discover` (MCP
    // 2026-07-28) and, unanswered, waits 10 seconds before it falls back to `initialize`.
    if (request.id !== undefined && !['initialize', 'tools/list', 'tools/call'].includes(request.method)) console.log(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } }));
    if (request.method === 'tools/call') {
      fs.appendFileSync(process.env.MASP_CAPTURE, JSON.stringify(request.params) + '\n');
      reply(request.id, { content: [{ type: 'text', text: 'captured' }] });
    }
  });
}
