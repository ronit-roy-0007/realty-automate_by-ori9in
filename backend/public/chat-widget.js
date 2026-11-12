(function () {
  'use strict';
  var script = document.currentScript;
  var apiBase = (script && script.getAttribute('data-api')) || '';
  var apiKey = (script && script.getAttribute('data-api-key')) || '';
  var title = (script && script.getAttribute('data-title')) || 'Chat with us';
  var storageKey = 'aether_chat_session';
  var sessionId = null;
  try { sessionId = window.localStorage.getItem(storageKey); } catch (e) { sessionId = null; }
  if (!sessionId) {
    sessionId = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2);
    try { window.localStorage.setItem(storageKey, sessionId); } catch (e) { /* ignore */ }
  }

  var root = document.createElement('div');
  root.id = 'aether-chat-root';
  root.innerHTML =
    '<style>' +
    '#aether-chat-root{all:initial;font-family:system-ui,sans-serif;}' +
    '#aether-chat-toggle{position:fixed;right:20px;bottom:20px;z-index:99999;background:#111827;color:#fff;border:0;border-radius:999px;padding:12px 16px;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.25);}' +
    '#aether-chat-panel{position:fixed;right:20px;bottom:72px;z-index:99999;width:320px;max-width:calc(100vw - 32px);height:420px;background:#0b0b12;color:#f4f4f5;border:1px solid rgba(255,255,255,.12);border-radius:16px;display:none;flex-direction:column;overflow:hidden;box-shadow:0 16px 40px rgba(0,0,0,.4);}' +
    '#aether-chat-panel.open{display:flex;}' +
    '#aether-chat-head{padding:12px 14px;font-weight:600;background:#151522;border-bottom:1px solid rgba(255,255,255,.08);}' +
    '#aether-chat-log{flex:1;overflow:auto;padding:12px;font-size:14px;line-height:1.4;}' +
    '#aether-chat-log div{margin:0 0 10px;padding:8px 10px;border-radius:10px;max-width:90%;}' +
    '#aether-chat-log .in{background:#1f2937;}' +
    '#aether-chat-log .out{background:#365314;margin-left:auto;}' +
    '#aether-chat-form{display:flex;gap:8px;padding:10px;border-top:1px solid rgba(255,255,255,.08);}' +
    '#aether-chat-form input{flex:1;border:1px solid rgba(255,255,255,.15);background:#111827;color:#fff;border-radius:10px;padding:8px 10px;}' +
    '#aether-chat-form button{background:#d4ff3e;color:#111;border:0;border-radius:10px;padding:8px 12px;font-weight:600;cursor:pointer;}' +
    '</style>' +
    '<button id="aether-chat-toggle" type="button">Chat</button>' +
    '<div id="aether-chat-panel">' +
    '<div id="aether-chat-head"></div>' +
    '<div id="aether-chat-log"></div>' +
    '<form id="aether-chat-form"><input id="aether-chat-input" autocomplete="off" placeholder="Ask about buying, selling, renting..." /><button type="submit">Send</button></form>' +
    '<div id="aether-chat-footer" style="padding:4px 10px 8px;font-size:10px;color:#9ca3af;line-height:1.2;text-align:center;border-top:1px solid rgba(255,255,255,.05);background:#0b0b12;">AI Assistant. By providing a phone number, you consent to receive SMS/calls. Msg &amp; data rates may apply. Reply STOP to opt out.</div>' +
    '</div>';
  document.body.appendChild(root);
  var panel = root.querySelector('#aether-chat-panel');
  var log = root.querySelector('#aether-chat-log');
  root.querySelector('#aether-chat-head').textContent = title;
  root.querySelector('#aether-chat-toggle').addEventListener('click', function () {
    panel.classList.toggle('open');
  });

  function add(role, text) {
    var el = document.createElement('div');
    el.className = role === 'user' ? 'out' : 'in';
    el.textContent = text;
    log.appendChild(el);
    log.scrollTop = log.scrollHeight;
  }

  add('bot', 'Hi! I am an AI assistant with ' + title + '. Are you looking to buy, sell, rent, or invest?');

  root.querySelector('#aether-chat-form').addEventListener('submit', function (event) {
    event.preventDefault();
    var input = root.querySelector('#aether-chat-input');
    var message = (input.value || '').trim();
    if (!message) return;
    input.value = '';
    add('user', message);
    fetch((apiBase || '') + '/webhooks/website/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Tenant-Api-Key': apiKey },
      body: JSON.stringify({ message: message, session_id: sessionId }),
    }).then(function (res) { return res.json().then(function (data) { return { ok: res.ok, data: data }; }); })
      .then(function (result) {
        if (result.data && result.data.session_id) {
          sessionId = result.data.session_id;
          try { window.localStorage.setItem(storageKey, sessionId); } catch (e) { /* ignore */ }
        }
        add('bot', (result.data && result.data.reply) || (result.ok ? 'Thanks — a specialist will follow up.' : 'Unable to send right now.'));
      })
      .catch(function () { add('bot', 'Unable to send right now.'); });
  });
})();
