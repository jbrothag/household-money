/* Household Money — "bring your own AI" connector for the stand-alone app.
   Calls the provider you choose directly from this phone with your own API key.
   The key is kept on this device (localStorage) and is never included in backups. */
(function (root) {
  'use strict';
  const PROVIDERS = {
    openai: { label: 'ChatGPT (OpenAI)', short: 'ChatGPT', model: 'gpt-6.2-sol', keyHint: 'sk-...', keyUrl: 'https://platform.openai.com/api-keys' },
    anthropic: { label: 'Claude (Anthropic)', short: 'Claude', model: 'claude-sonnet-5-5', keyHint: 'sk-ant-...', keyUrl: 'https://console.anthropic.com/settings/keys' },
    gemini: { label: 'Gemini (Google)', short: 'Gemini', model: 'gemini-flash-latest', keyHint: 'AIza...', keyUrl: 'https://aistudio.google.com/apikey' },
  };
  const LS = 'hm.ai';
  function load() { try { const c = JSON.parse(localStorage.getItem(LS) || '{}'); c.keys = c.keys || {}; c.models = c.models || {}; return c; } catch (e) { return { keys: {}, models: {} }; } }
  function save(c) { try { localStorage.setItem(LS, JSON.stringify(c)); return true; } catch (e) { return false; } }
  function active() { const c = load(); const p = c.provider; if (!p || !PROVIDERS[p] || !c.keys[p]) return null; return { provider: p, key: c.keys[p], model: c.models[p] || PROVIDERS[p].model, label: PROVIDERS[p].short }; }
  const MAX_ROUNDS = 6;
  const err = (code, message, text) => { const e = { code, message }; if (text) e.text = text; return e; };
  async function call(url, headers, body, signal, who) {
    let r;
    try { r = await fetch(url, { method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, headers), body: JSON.stringify(body), signal }); }
    catch (e) { if (signal && signal.aborted) throw err('cancelled', 'stopped'); throw err('network', 'Could not reach ' + who + '. Check your connection.'); }
    let j = null; try { j = await r.json(); } catch (e) {}
    if (!r.ok) {
      const msg = String((j && (j.error && (j.error.message || j.error.status) || j.message)) || r.statusText || 'error').slice(0, 300);
      if (r.status === 401 || r.status === 403 || /api key|apikey|x-api-key|invalid.*key|permission/i.test(msg)) throw err('bad_key', msg);
      if (r.status === 429) throw err('rate_limited', msg);
      throw err('provider_error', msg, null, r.status);
    }
    return j;
  }
  async function runTool(tools, name, args, signal) {
    const t = tools.find(x => x.name === name);
    if (!t) return { error: 'Unknown tool ' + name };
    try { const out = await t.execute(args || {}, { signal }); const s = typeof out === 'string' ? out : JSON.stringify(out); return s.length > 32000 ? s.slice(0, 32000) + '…(cut)' : s; }
    catch (e) { return 'Error: ' + ((e && e.message) || String(e)); }
  }
  function split(input) {
    const turns = Array.isArray(input) ? input.slice() : [{ role: 'user', content: String(input) }];
    const system = turns.length > 1 ? turns.shift().content : '';
    const msgs = [];
    for (const t of turns) { const last = msgs[msgs.length - 1]; if (last && last.role === t.role) last.content += '\n\n' + t.content; else msgs.push({ role: t.role, content: t.content }); }
    while (msgs.length && msgs[0].role !== 'user') msgs.shift();
    return { system, msgs };
  }
  // ---- Anthropic Messages API
  async function anthropic(cfg, input, opts) {
    const { system, msgs } = split(input); const tools = opts.tools || []; const texts = [];
    const messages = msgs.map(m => ({ role: m.role, content: m.content }));
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const body = { model: cfg.model, max_tokens: 2000, system, messages };
      if (tools.length && round < MAX_ROUNDS - 1) body.tools = tools.map(t => ({ name: t.name, description: t.description, input_schema: t.inputSchema || { type: 'object', properties: {} } }));
      const j = await call('https://api.anthropic.com/v1/messages', { 'x-api-key': cfg.key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' }, body, opts.signal, 'Claude');
      const blocks = j.content || [];
      const t = blocks.filter(b => b.type === 'text').map(b => b.text).join('\n').trim(); if (t) { texts.push(t); opts.onText && opts.onText({ text: texts.join('\n\n'), delta: t }); }
      const uses = blocks.filter(b => b.type === 'tool_use');
      if (!uses.length || j.stop_reason !== 'tool_use') return { text: texts.join('\n\n'), truncated: j.stop_reason === 'max_tokens' };
      messages.push({ role: 'assistant', content: blocks });
      const results = [];
      for (const u of uses) results.push({ type: 'tool_result', tool_use_id: u.id, content: await runTool(tools, u.name, u.input, opts.signal) });
      messages.push({ role: 'user', content: results });
    }
    return { text: texts.join('\n\n'), truncated: true };
  }
  // ---- OpenAI Responses API (store:false keeps conversations off OpenAI's servers)
  async function openai(cfg, input, opts) {
    const { system, msgs } = split(input); const tools = opts.tools || []; const texts = [];
    const items = msgs.map(m => ({ role: m.role, content: m.content }));
    let include = true;
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const body = { model: cfg.model, instructions: system, input: items, store: false };
      if (include) body.include = ['reasoning.encrypted_content'];
      if (tools.length && round < MAX_ROUNDS - 1) body.tools = tools.map(t => ({ type: 'function', name: t.name, description: t.description, parameters: t.inputSchema || { type: 'object', properties: {} } }));
      let j;
      try { j = await call('https://api.openai.com/v1/responses', { authorization: 'Bearer ' + cfg.key }, body, opts.signal, 'ChatGPT'); }
      catch (e) { if (include && e.code === 'provider_error' && /include|reasoning/i.test(e.message)) { include = false; round--; continue; } throw e; }
      const out = j.output || [];
      const t = out.filter(o => o.type === 'message').flatMap(o => (o.content || []).filter(c => c.type === 'output_text').map(c => c.text)).join('\n').trim();
      if (t) { texts.push(t); opts.onText && opts.onText({ text: texts.join('\n\n'), delta: t }); }
      const calls = out.filter(o => o.type === 'function_call');
      if (!calls.length) return { text: texts.join('\n\n'), truncated: j.status === 'incomplete' };
      for (const o of out) items.push(o);
      for (const c of calls) { let args = {}; try { args = JSON.parse(c.arguments || '{}'); } catch (e) {} items.push({ type: 'function_call_output', call_id: c.call_id, output: await runTool(tools, c.name, args, opts.signal) }); }
    }
    return { text: texts.join('\n\n'), truncated: true };
  }
  // ---- Gemini generateContent
  function gemSchema(s) {
    if (!s || typeof s !== 'object') return s;
    const o = {};
    if (s.type) o.type = String(s.type).toUpperCase();
    if (s.description) o.description = s.description;
    if (s.enum) o.enum = s.enum;
    if (s.items) o.items = gemSchema(s.items);
    if (s.properties) { o.properties = {}; for (const [k, v] of Object.entries(s.properties)) o.properties[k] = gemSchema(v); }
    if (s.required && s.required.length) o.required = s.required;
    return o;
  }
  async function gemini(cfg, input, opts) {
    const { system, msgs } = split(input); const tools = opts.tools || []; const texts = [];
    const contents = msgs.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
    const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(cfg.model) + ':generateContent';
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const body = { contents };
      if (system) body.systemInstruction = { parts: [{ text: system }] };
      if (tools.length && round < MAX_ROUNDS - 1) body.tools = [{ functionDeclarations: tools.map(t => ({ name: t.name, description: t.description, parameters: gemSchema(t.inputSchema || { type: 'object', properties: {} }) })) }];
      const j = await call(url, { 'x-goog-api-key': cfg.key }, body, opts.signal, 'Gemini');
      const cand = (j.candidates || [])[0];
      if (!cand || !cand.content) { if (j.promptFeedback && j.promptFeedback.blockReason) throw err('refused', 'Gemini blocked the request: ' + j.promptFeedback.blockReason); return { text: texts.join('\n\n'), truncated: false }; }
      const parts = cand.content.parts || [];
      const t = parts.filter(p => p.text && !p.thought).map(p => p.text).join('\n').trim();
      if (t) { texts.push(t); opts.onText && opts.onText({ text: texts.join('\n\n'), delta: t }); }
      const calls = parts.filter(p => p.functionCall);
      if (!calls.length) return { text: texts.join('\n\n'), truncated: cand.finishReason === 'MAX_TOKENS' };
      contents.push(cand.content);
      const resp = [];
      for (const p of calls) { const out = await runTool(tools, p.functionCall.name, p.functionCall.args, opts.signal); let val; try { val = JSON.parse(out); } catch (e) { val = out; } resp.push({ functionResponse: { name: p.functionCall.name, response: { result: val } } }); }
      contents.push({ role: 'user', parts: resp });
    }
    return { text: texts.join('\n\n'), truncated: true };
  }
  async function sample(input, opts) {
    opts = opts || {};
    const cfg = active(); if (!cfg) throw err('not_configured', 'No AI connected');
    if (opts.signal && opts.signal.aborted) throw err('cancelled', 'stopped');
    const fn = cfg.provider === 'anthropic' ? anthropic : cfg.provider === 'openai' ? openai : gemini;
    const r = await fn(cfg, input, opts);
    if (!r.text) throw err('empty_completion', 'No answer came back');
    return r;
  }
  sample.limits = async () => ({ maxPromptBytes: 262144, tools: { maxCount: 20 } });
  root.BYOK = { PROVIDERS, load, save, active, sample };
})(typeof self !== 'undefined' ? self : this);
