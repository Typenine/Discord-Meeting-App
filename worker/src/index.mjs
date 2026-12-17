import {handleLibraryWeb} from "./meeting-library.mjs";
import { handleNativeDiscord } from "./native-discord.mjs";
export { DiscordMeetingRoom } from "./native-discord.mjs";
// Cloudflare Worker + Durable Object backend for Discord Agenda Activity
// Supports both Discord Activity mode and standalone room + hostKey mode

// ---- CORS helpers ----

// Check if origin is allowed
function isAllowedOrigin(origin) {
  if (!origin) return false;
  
  // Allow Vercel deployments (must match https://*.vercel.app pattern)
  // This regex allows any reasonable subdomain including complex preview deployment names
  // Examples: app.vercel.app, my-app-git-main-user.vercel.app, project-hash-team.vercel.app
  if (origin.match(/^https:\/\/[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?\.vercel\.app$/)) return true;
  
  // Allow localhost for development (common Vite/React/Node ports)
  const allowedLocalOrigins = [
    'http://localhost:5173',
    'http://localhost:3000',
    'http://localhost:8787',
    'http://127.0.0.1:5173',
    'http://127.0.0.1:3000',
    'http://127.0.0.1:8787'
  ];
  if (allowedLocalOrigins.includes(origin)) return true;
  
  return false;
}

// Get CORS headers for a given request
function getCorsHeaders(request) {
  const origin = request.headers.get('Origin');
  
  // If no origin header, don't set CORS headers
  if (!origin) {
    console.log('[CORS] No Origin header in request');
    return {};
  }
  
  // Check if origin is allowed
  const allowed = isAllowedOrigin(origin);
  console.log('[CORS] Origin:', origin, '| Allowed:', allowed);
  
  if (!allowed) return {};
  
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
  };
}

// Wrap a response with CORS headers
function withCors(response, request) {
  const corsHeaders = getCorsHeaders(request);
  
  // If no CORS headers needed, return response as-is
  if (Object.keys(corsHeaders).length === 0) return response;
  
  // Clone the response and add CORS headers
  const newHeaders = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders)) {
    newHeaders.set(key, value);
  }
  
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: newHeaders,
  });
}

// Generate a random room ID (6 characters, alphanumeric)
function generateRoomId() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let result = '';
  for (let i = 0; i < 6; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

// Generate a secure hostKey (16 characters, base64-like)
function generateHostKey() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let result = '';
  for (let i = 0; i < 16; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

function parseHostConfig(raw) {
  const parts = String(raw || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const allowAll = parts.includes("*");
  const ids = new Set(parts.filter((id) => id !== "*"));

  return { allowAll, ids };
}

function isAllowedHost(userId, hostConfig) {
  if (!userId) return false;
  if (!hostConfig) return false;
  if (hostConfig.allowAll) return true;
  const u = String(userId).trim();
  return hostConfig.ids.has(u);
}

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
  });
}

// ---- Meeting state helpers (ported from server/src/meeting.js) ----

function createMeetingSession({ sessionId, hostKey = null, hostKeyFallback = null }) {
  return {
    sessionId,
    hostUserId: null,
    hostLastSeenMs: null, // Track host presence for disconnect detection
    hostKey, // For standalone room mode (null for Discord Activity mode)
    hostKeyFallback, // For Discord Activity mode: optional hostKey for testing without Discord OAuth
    meetingName: '', // Meeting name configured by host
    meetingStarted: false, // Track if meeting has been officially started
    meetingTimer: {
      running: false,
      startedAtMs: null, // When meeting timer was started
    },
    agenda: [],
    activeAgendaId: null,
    timer: {
      running: false,
      endsAtMs: null, // Authoritative absolute end time (when running)
      durationSec: 0, // Duration for current agenda item
      pausedRemainingSec: null, // Remaining seconds when paused
      updatedAtMs: Date.now(), // Server timestamp of last timer state change
    },
    categoryBudgets: {}, // { [category]: seconds }
    vote: {
      open: false,
      question: "",
      options: [], // Array<{ id, label }>
      votesByClientId: {}, // { [clientId]: optionId }
      closedResults: [], // history
    },
    attendance: {}, // { [clientId]: { displayName, joinedAt, lastSeenAt } }
    templates: [], // Persistent agenda templates: { id, name, createdAt, updatedAt, items: [...] }
    log: [],
  };
}

function snapshot(session) {
  const copy = JSON.parse(JSON.stringify(session));
  // Add computed meeting elapsed time
  if (copy.meetingTimer?.running && copy.meetingTimer?.startedAtMs) {
    const elapsedMs = Date.now() - copy.meetingTimer.startedAtMs;
    copy.meetingTimer.elapsedSec = Math.floor(elapsedMs / 1000);
  } else {
    copy.meetingTimer = copy.meetingTimer || {};
    copy.meetingTimer.elapsedSec = 0;
  }
  return copy;
}

function updateMeetingSetup(session, { meetingName, agenda }) {
  if (session.meetingStarted) {
    return { error: 'meeting_started', message: 'Cannot update setup after meeting has started' };
  }
  
  if (meetingName !== undefined) {
    session.meetingName = String(meetingName);
  }
  
  if (agenda !== undefined && Array.isArray(agenda)) {
    session.agenda = agenda.map((item) => ({
      id: item.id || crypto.randomUUID(),
      title: String(item.title || ''),
      durationSec: Number(item.durationSec) || 0,
      notes: String(item.notes || ''),
      type: (item.type === 'proposal') ? 'proposal' : 'normal',
      description: String(item.description || ''),
      link: String(item.link || ''),
      category: String(item.category || ''),
      onBallot: Boolean(item.onBallot),
      imageUrl: String(item.imageUrl || ''),
      imageDataUrl: String(item.imageDataUrl || ''),
    }));
    
    if (session.agenda.length > 0 && !session.activeAgendaId) {
      session.activeAgendaId = session.agenda[0].id;
    }
  }
  
  return null; // success
}

function startMeeting(session, { startTimer = true }) {
  if (!session.meetingStarted) {
    session.meetingStarted = true;
    
    if (startTimer) {
      session.meetingTimer.running = true;
      session.meetingTimer.startedAtMs = Date.now();
    }
    
    if (session.agenda.length > 0 && !session.activeAgendaId) {
      session.activeAgendaId = session.agenda[0].id;
    }
  }
  
  return null; // success
}

function getActiveItem(session) {
  return session.agenda.find((a) => a.id === session.activeAgendaId) ?? null;
}

function setActiveItem(session, agendaId) {
  const exists = session.agenda.some((a) => a.id === agendaId);
  if (!exists) return false;
  session.activeAgendaId = agendaId;

  // ALWAYS reset timer when changing active item (per requirements)
  const item = getActiveItem(session);
  if (item) {
    session.timer.running = false;
    session.timer.endsAtMs = null;
    session.timer.pausedRemainingSec = null;
    session.timer.durationSec = item.durationSec || 0;
    session.timer.updatedAtMs = Date.now();
  }

  return true;
}

function nextAgendaItem(session) {
  if (session.agenda.length === 0) return false;
  
  const currentIndex = session.agenda.findIndex((a) => a.id === session.activeAgendaId);
  const nextIndex = (currentIndex + 1) % session.agenda.length;
  const nextItem = session.agenda[nextIndex];
  
  if (nextItem) {
    return setActiveItem(session, nextItem.id);
  }
  return false;
}

function prevAgendaItem(session) {
  if (session.agenda.length === 0) return false;
  
  const currentIndex = session.agenda.findIndex((a) => a.id === session.activeAgendaId);
  const prevIndex = currentIndex <= 0 ? session.agenda.length - 1 : currentIndex - 1;
  const prevItem = session.agenda[prevIndex];
  
  if (prevItem) {
    return setActiveItem(session, prevItem.id);
  }
  return false;
}

function reorderAgendaItems(session, orderedIds) {
  console.log('[worker] reorderAgendaItems called');
  console.log('[worker] orderedIds:', orderedIds);
  console.log('[worker] session.agenda:', session.agenda);
  
  if (!Array.isArray(orderedIds) || orderedIds.length !== session.agenda.length) {
    console.warn('[worker] Reorder failed: invalid orderedIds array');
    console.warn('[worker] orderedIds.length:', orderedIds?.length, 'vs session.agenda.length:', session.agenda.length);
    return false;
  }
  
  // Validate all IDs exist
  const currentIds = new Set(session.agenda.map((a) => a.id));
  for (const id of orderedIds) {
    if (!currentIds.has(id)) {
      console.warn('[worker] Reorder failed: unknown agenda ID', id);
      return false;
    }
  }
  
  // Create map for quick lookup
  const itemMap = new Map(session.agenda.map((item) => [item.id, item]));
  
  // Reorder agenda array
  session.agenda = orderedIds.map((id) => itemMap.get(id));
  
  console.log('[worker] Reorder successful! New order:', session.agenda.map(a => ({ id: a.id, title: a.title })));
  return true;
}

function timerStart(session) {
  if (session.timer.running) return;
  const serverNowMs = Date.now();
  
  // Start meeting elapsed timer if not already running
  if (!session.meetingTimer.running) {
    session.meetingTimer.running = true;
    session.meetingTimer.startedAtMs = serverNowMs;
    console.log('[worker] Meeting elapsed timer started:', { 
      startedAtMs: session.meetingTimer.startedAtMs
    });
  }
  
  session.timer.running = true;
  session.timer.endsAtMs = serverNowMs + session.timer.durationSec * 1000;
  session.timer.pausedRemainingSec = null;
  session.timer.updatedAtMs = serverNowMs;
}

function timerPause(session) {
  if (!session.timer.running) return;
  const serverNowMs = Date.now();
  const remainingMs = Math.max(0, session.timer.endsAtMs - serverNowMs);
  session.timer.pausedRemainingSec = Math.ceil(remainingMs / 1000);
  session.timer.running = false;
  session.timer.endsAtMs = null;
  session.timer.updatedAtMs = serverNowMs;
}

function timerResume(session) {
  if (session.timer.running) return;
  if (session.timer.pausedRemainingSec === null) return;
  const serverNowMs = Date.now();
  session.timer.running = true;
  session.timer.endsAtMs = serverNowMs + session.timer.pausedRemainingSec * 1000;
  session.timer.pausedRemainingSec = null;
  session.timer.updatedAtMs = serverNowMs;
}

function timerReset(session) {
  const serverNowMs = Date.now();
  session.timer.running = false;
  session.timer.endsAtMs = null;
  session.timer.pausedRemainingSec = null;
  // Keep durationSec as is (from active agenda item)
  session.timer.updatedAtMs = serverNowMs;
}

function timerResetToActiveItem(session) {
  const item = getActiveItem(session);
  const sec = item ? (item.durationSec || 0) : 0;
  const serverNowMs = Date.now();
  session.timer.running = false;
  session.timer.endsAtMs = null;
  session.timer.pausedRemainingSec = null;
  session.timer.durationSec = sec;
  session.timer.updatedAtMs = serverNowMs;
}

function openVote(session, { question, options }) {
  session.vote.open = true;
  session.vote.question = question;
  // Convert options to structured format: [{ id, label }]
  // If options are already objects with id, keep them; otherwise generate ids
  session.vote.options = options.map((opt, idx) => {
    if (typeof opt === 'object' && opt.id && opt.label) {
      return opt;
    }
    // Convert string to object with generated id
    const label = typeof opt === 'string' ? opt : String(opt);
    return { id: `opt${idx + 1}`, label };
  });
  session.vote.votesByClientId = {};
}

function castVote(session, { userId, optionId }) {
  if (!session.vote.open) return false;
  // Find option by id
  const optionExists = session.vote.options.some(opt => opt.id === optionId);
  if (!optionExists) return false;
  session.vote.votesByClientId[userId] = optionId;
  return true;
}

function closeVote(session) {
  if (!session.vote.open) return null;

  // Count votes by option id
  const tally = {};
  session.vote.options.forEach(opt => {
    tally[opt.id] = 0;
  });
  
  for (const optionId of Object.values(session.vote.votesByClientId)) {
    if (tally[optionId] !== undefined) {
      tally[optionId] += 1;
    }
  }

  const result = {
    ts: Date.now(),
    agendaId: session.activeAgendaId,
    question: session.vote.question,
    options: session.vote.options, // Keep structured options
    tally, // { [optionId]: count }
    totalVotes: Object.keys(session.vote.votesByClientId).length,
  };

  session.vote.closedResults.push(result);
  session.vote.open = false;
  session.vote.question = "";
  session.vote.options = [];
  session.vote.votesByClientId = {};

  session.log.push({ ts: Date.now(), type: "VOTE_CLOSED", result });
  return result;
}

async function handleToken(request, env) {
  const url = new URL(request.url);
  let status = 500;

  console.log("[/api/token] request", { path: url.pathname, search: url.search });

  let body;
  try {
    body = await request.json();
  } catch (err) {
    console.error("[/api/token] JSON parse error", String(err));
    status = 400;
    const resp = jsonResponse({ error: "invalid_json", details: "Request body must be JSON with { code }" }, status);
    console.log("[/api/token] response", { path: url.pathname, status });
    return resp;
  }

  const code = body?.code;
  if (!code) {
    status = 400;
    const resp = jsonResponse({ error: "missing_code" }, status);
    console.log("[/api/token] response", { path: url.pathname, status });
    return resp;
  }

  const clientId = env.DISCORD_CLIENT_ID;
  const clientSecret = env.DISCORD_CLIENT_SECRET;
  const redirectUri = env.DISCORD_REDIRECT_URI;

  if (!clientId || !clientSecret || !redirectUri) {
    status = 500;
    const resp = jsonResponse({ error: "server_misconfigured" }, status);
    console.log("[/api/token] response", { path: url.pathname, status });
    return resp;
  }

  const params = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: "authorization_code",
    code,
    // Must match EXACTLY what Discord uses for the OAuth redirect.
    redirect_uri: redirectUri,
  });

  try {
    const discordResp = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params,
    });

    const text = await discordResp.text();
    let data;
    try {
      data = text ? JSON.parse(text) : {};
    } catch (err) {
      console.error("[/api/token] Discord JSON parse error", String(err));
      data = { raw: text ?? null };
    }

    status = discordResp.status;

    if (discordResp.ok && data && data.access_token) {
      console.log("[/api/token] success", { status });
      const resp = jsonResponse({ access_token: data.access_token }, 200);
      console.log("[/api/token] response", { path: url.pathname, status: 200 });
      return resp;
    }

    console.warn("[/api/token] failure", { status });
    const errorStatus = discordResp.status === 400 ? 400 : 502;
    const resp = jsonResponse(
      {
        error: "token_exchange_failed",
        details: { status: discordResp.status },
      },
      errorStatus,
    );
    console.log("[/api/token] response", { path: url.pathname, status: errorStatus });
    return resp;
  } catch (err) {
    console.error("[/api/token] exception", String(err));
    status = 500;
    const resp = jsonResponse({ error: "token_exchange_exception", details: String(err) }, status);
    console.log("[/api/token] response", { path: url.pathname, status });
    return resp;
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;

    if(pathname==="/api/meeting-library")return handleLibraryWeb(request,env);
    // Handle OPTIONS preflight requests for all /api/* endpoints
    if (request.method === "OPTIONS" && pathname.startsWith("/api/")) {
      return withCors(
        new Response(null, { 
          status: 204,
          headers: {
            'Content-Length': '0',
          },
        }),
        request
      );
    }

    if (pathname === "/health" || pathname === "/api/health") {
      const hostConfig = parseHostConfig(env.HOST_USER_IDS);
      return withCors(
        jsonResponse({
          ok: true,
          clientId: env.DISCORD_CLIENT_ID || null,
          redirectUri: env.DISCORD_REDIRECT_URI || null,
          hostAllowAll: hostConfig.allowAll,
          hostIdsCount: hostConfig.ids.size,
        }),
        request
      );
    }

    if (pathname.startsWith("/api/discord-native/") || pathname.startsWith("/meeting-api/api/discord-native/")) {
      // Support the direct mapped path as well as a proxy that retains its prefix.
      const nativeUrl = new URL(request.url);
      nativeUrl.pathname = pathname.replace(/^\/meeting-api/, "");
      const nativeRequest = pathname === nativeUrl.pathname ? request : new Request(nativeUrl, request);
      return withCors(await handleNativeDiscord(nativeRequest, env), request);
    }

    if (pathname === "/api/token" && request.method === "POST") {
      const response = await handleToken(request, env);
      return withCors(response, request);
    }

    // Create new standalone room
    if (pathname === "/api/room/create" && request.method === "POST") {
      const roomId = generateRoomId();
      const hostKey = generateHostKey();
      
      return withCors(
        jsonResponse({
          roomId,
          hostKey,
          viewerUrl: `${url.origin}/?room=${roomId}`,
          hostUrl: `${url.origin}/?room=${roomId}&hostKey=${hostKey}`,
        }),
        request
      );
    }

    if (pathname === "/api/ws" && request.headers.get("Upgrade") === "websocket") {
      const room = url.searchParams.get("room") || "default";
      const id = env.MEETING_ROOM.idFromName(room);
      const stub = env.MEETING_ROOM.get(id);

      const wsRequest = new Request(request, {
        headers: new Headers([
          ...request.headers,
          ["X-Room-Id", room],
        ]),
      });

      return stub.fetch(wsRequest);
    }

    return withCors(
      jsonResponse({ error: "not_found", path: pathname }, 404),
      request
    );
  },
};

export class MeetingRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sockets = new Set();
    this.metadata = new Map(); // ws -> { sessionId, clientId, userId, hostKey, clientTimeOffset }
    this.session = null;
    this.hostConfig = parseHostConfig(env.HOST_USER_IDS);
    // Vote batching to prevent broadcast storms with 10-15 users
    this.voteBatchTimer = null;
    this.voteBatchPending = false;
  }

  // ---- Template Persistence Methods ----
  // Templates are stored per userId (clientId) using Durable Object storage
  // This ensures templates persist across deployments and new Vercel URLs
  // Max templates per user to prevent storage bloat
  static MAX_TEMPLATES_PER_USER = 50;

  async getTemplatesForUser(userId) {
    if (!userId) return [];
    const key = `templates:${userId}`;
    try {
      const stored = await this.state.storage.get(key);
      return stored || [];
    } catch (e) {
      console.error(`[getTemplatesForUser] Error loading templates for ${userId}:`, e);
      return [];
    }
  }

  async saveTemplatesForUser(userId, templates) {
    if (!userId) return false;
    const key = `templates:${userId}`;
    try {
      await this.state.storage.put(key, templates);
      return true;
    } catch (e) {
      console.error(`[saveTemplatesForUser] Error saving templates for ${userId}:`, e);
      return false;
    }
  }

  // Atomic add operation - uses storage transaction to prevent race conditions
  async addTemplateForUser(userId, template) {
    if (!userId) return { success: false, error: 'invalid_user' };
    const key = `templates:${userId}`;
    try {
      // Use storage.transaction for atomicity
      await this.state.storage.transaction(async (txn) => {
        const templates = (await txn.get(key)) || [];
        
        // Check template limit
        if (templates.length >= MeetingRoom.MAX_TEMPLATES_PER_USER) {
          throw new Error('max_templates_exceeded');
        }
        
        templates.push(template);
        await txn.put(key, templates);
      });
      return { success: true };
    } catch (e) {
      if (e.message === 'max_templates_exceeded') {
        return { success: false, error: 'max_templates_exceeded', limit: MeetingRoom.MAX_TEMPLATES_PER_USER };
      }
      console.error(`[addTemplateForUser] Error adding template for ${userId}:`, e);
      return { success: false, error: 'storage_error' };
    }
  }

  // Atomic delete operation - uses storage transaction to prevent race conditions
  async deleteTemplateForUser(userId, templateId) {
    if (!userId) return { success: false, error: 'invalid_user' };
    const key = `templates:${userId}`;
    try {
      let deleted = null;
      let templates = [];
      
      // Use storage.transaction for atomicity
      await this.state.storage.transaction(async (txn) => {
        templates = (await txn.get(key)) || [];
        const index = templates.findIndex(t => t.id === templateId);
        if (index === -1) {
          throw new Error('not_found');
        }
        deleted = templates.splice(index, 1)[0];
        await txn.put(key, templates);
      });
      
      return { success: true, deleted, templates };
    } catch (e) {
      if (e.message === 'not_found') {
        return { success: false, error: 'not_found' };
      }
      console.error(`[deleteTemplateForUser] Error deleting template for ${userId}:`, e);
      return { success: false, error: 'storage_error' };
    }
  }

  // Atomic import operation - uses storage transaction to prevent race conditions
  async importTemplatesForUser(userId, newTemplates) {
    if (!userId) return { success: false, error: 'invalid_user' };
    const key = `templates:${userId}`;
    try {
      let allTemplates = [];
      
      // Use storage.transaction for atomicity
      await this.state.storage.transaction(async (txn) => {
        const existing = (await txn.get(key)) || [];
        allTemplates = [...existing, ...newTemplates];
        
        // Check template limit
        if (allTemplates.length > MeetingRoom.MAX_TEMPLATES_PER_USER) {
          throw new Error('max_templates_exceeded');
        }
        
        await txn.put(key, allTemplates);
      });
      
      return { success: true, templates: allTemplates };
    } catch (e) {
      if (e.message === 'max_templates_exceeded') {
        return { success: false, error: 'max_templates_exceeded', limit: MeetingRoom.MAX_TEMPLATES_PER_USER };
      }
      console.error(`[importTemplatesForUser] Error importing templates for ${userId}:`, e);
      return { success: false, error: 'storage_error' };
    }
  }

  async fetch(request) {
    if (request.headers.get("Upgrade") === "websocket") {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.handleWebSocket(server, request);
      return new Response(null, { status: 101, webSocket: client });
    }

    return jsonResponse({ error: "not_found_in_durable_object" }, 404);
  }

  getOrCreateSession(sessionId, hostKey = null, hostKeyFallback = null) {
    if (!this.session) {
      const id = sessionId || "default";
      this.session = createMeetingSession({ sessionId: id, hostKey, hostKeyFallback });
    }
    return this.session;
  }

  // Validate host access: supports both standalone (hostKey) and Discord Activity mode (userId/allowlist)
  // For Discord Activity mode, also accepts hostKey as fallback (for testing without Discord OAuth)
  validateHostAccess(clientId, providedHostKey) {
    if (!this.session) return false;
    
    // Standalone room mode: check hostKey
    if (this.session.hostKey) {
      return providedHostKey === this.session.hostKey;
    }
    
    // Discord Activity mode: check userId/clientId match
    if (this.session.hostUserId === clientId) {
      return true;
    }
    
    // Discord Activity mode fallback: if hostKey was provided, check against stored hostKey
    // This allows testing Discord Activity UI without Discord OAuth by using hostKey
    if (providedHostKey && this.session.hostKeyFallback) {
      return providedHostKey === this.session.hostKeyFallback;
    }
    
    return false;
  }

  // Timer loop removed - no server-side ticking needed
  // Clients render countdown locally using endsAtMs and serverOffset

  broadcastState() {
    if (!this.session) return;
    const state = snapshot(this.session);
    // Remove hostKey from broadcast for security
    const safeState = { ...state };
    delete safeState.hostKey;
    const payload = JSON.stringify({ 
      type: "STATE", 
      state: safeState,
      serverNow: Date.now(),
    });
    for (const ws of this.sockets) {
      try {
        ws.send(payload);
      } catch (e) {
        console.warn("[WS] broadcast send failed", String(e));
      }
    }
  }

  // Batched broadcast for vote casts to prevent storms with 10-15 users
  // Aggregates multiple vote casts over 500ms window into single broadcast
  batchedBroadcastState() {
    // Clear any existing timer
    if (this.voteBatchTimer) {
      clearTimeout(this.voteBatchTimer);
    }
    
    this.voteBatchPending = true;
    
    // Batch for 500ms - aggregates multiple votes into one broadcast
    this.voteBatchTimer = setTimeout(() => {
      this.voteBatchPending = false;
      this.voteBatchTimer = null;
      this.broadcastState();
    }, 500);
  }

  handleWebSocket(ws, request) {
    const url = new URL(request.url);
    const room = url.searchParams.get("room") || request.headers.get("X-Room-Id") || "default";

    ws.accept();
    this.sockets.add(ws);

    ws.addEventListener("message", async (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch (err) {
        console.warn("[WS] invalid JSON", String(err));
        return;
      }

      // Handle TIME_PING for clock offset calibration
      // Also update presence tracking (lastSeenAt)
      if (msg && msg.type === "TIME_PING") {
        const serverNow = Date.now();
        ws.send(JSON.stringify({ 
          type: "TIME_PONG", 
          clientSentAt: msg.clientSentAt,
          serverNow,
        }));
        
        // Update presence tracking for this client
        const meta = this.metadata.get(ws);
        if (meta && this.session) {
          const session = this.session;
          if (session.attendance[meta.clientId]) {
            session.attendance[meta.clientId].lastSeenAt = serverNow;
          }
          // Update host lastSeenMs if this client is the host
          if (session.hostUserId === meta.clientId) {
            session.hostLastSeenMs = serverNow;
          }
        }
        
        return;
      }

      if (msg && msg.type === "HELLO") {
        // Never log connection payloads (may include credentials and identifiers).

        // New structure: { type:"HELLO", roomId, clientId, hostKey?, displayName }
        // Also support old structure for Discord Activity mode
        let clientId = msg.clientId;
        let hostKey = msg.hostKey || null;
        // Extract displayName - prefer explicit displayName, fall back to username
        // No default fallback - displayName is required and will be validated below
        let displayName = msg.displayName || msg.username || null;
        let roomId = msg.roomId || msg.sessionId || room;

        // Discord Activity mode: extract userId from SDK payload (for backward compatibility)
        let discordUserId = null;
        if (msg.userId != null) {
          discordUserId = msg.userId;
        } else if (msg.user && msg.user.id != null) {
          discordUserId = msg.user.id;
        } else if (msg.user && msg.user.user && msg.user.user.id != null) {
          discordUserId = msg.user.user.id;
        }

        // Determine the identifier to use (prefer clientId, fall back to discordUserId)
        const identifier = clientId || discordUserId;
        
        if (!identifier || !roomId) {
          console.warn("[WS HELLO] missing clientId/userId or roomId", { clientId, discordUserId, roomId });
          return;
        }
        
        // Validate displayName is present - reject connection if empty
        if (!displayName || !displayName.trim()) {
          console.warn("[WS HELLO] missing displayName", { clientId, roomId });
          ws.send(JSON.stringify({ 
            type: "ERROR", 
            error: "missing_display_name",
            message: "Display name is required to join the meeting"
          }));
          return;
        }
        
        // Use trimmed displayName
        displayName = displayName.trim();

        // For Discord Activity mode, check if user is allowed to be host
        const allowed = discordUserId ? isAllowedHost(discordUserId, this.hostConfig) : false;
        
        // If not standalone mode (no hostKey in URL) but hostKey provided, use it as fallback
        // This allows testing Discord Activity mode without Discord OAuth
        const hostKeyFallback = (!hostKey && msg.hostKey) ? msg.hostKey : null;
        
        const session = this.getOrCreateSession(roomId, hostKey, hostKeyFallback);

        // Set host based on mode
        if (!session.hostUserId) {
          if (session.hostKey) {
            // Standalone mode: host is whoever has the hostKey
            if (hostKey === session.hostKey) {
              session.hostUserId = identifier;
              session.hostLastSeenMs = Date.now();
              session.log.push({ ts: Date.now(), type: "HOST_SET", clientId: identifier, mode: "standalone" });
              console.log("[HOST_SET] standalone mode", { sessionId: roomId, hostUserId: session.hostUserId });
            }
          } else if (allowed && discordUserId) {
            // Discord Activity mode: host is first allowed user (via allowlist)
            session.hostUserId = discordUserId;
            session.hostLastSeenMs = Date.now();
            session.log.push({ ts: Date.now(), type: "HOST_SET", userId: discordUserId, mode: "discord_allowlist" });
            console.log("[HOST_SET] discord mode via allowlist", { sessionId: roomId, hostUserId: session.hostUserId });
          } else if (!allowed && hostKeyFallback) {
            // Discord Activity mode fallback: if allowlist doesn't match but hostKey provided, set hostKeyFallback
            // This enables testing Discord Activity UI without Discord OAuth
            if (!session.hostKeyFallback) {
              session.hostKeyFallback = hostKeyFallback;
              session.hostUserId = identifier;
              session.hostLastSeenMs = Date.now();
              session.log.push({ ts: Date.now(), type: "HOST_SET", clientId: identifier, mode: "discord_hostkey_fallback" });
              console.log("[HOST_SET] discord mode via hostKey fallback", { sessionId: roomId, hostUserId: session.hostUserId });
            }
          }
        }

        // Add to attendance using clientId with lastSeenAt tracking
        const now = Date.now();
        if (!session.attendance[identifier]) {
          session.attendance[identifier] = {
            clientId: identifier,
            userId: discordUserId, // Keep discordUserId for backward compatibility
            displayName,
            joinedAt: now,
            lastSeenAt: now,
          };
        } else {
          // Update lastSeenAt for existing attendee
          session.attendance[identifier].lastSeenAt = now;
        }
        
        // Update hostLastSeenMs if this user is the host
        if (session.hostUserId === identifier) {
          session.hostLastSeenMs = now;
        }

        // Determine isHost: check standalone hostKey, Discord Activity userId, or hostKeyFallback
        const isHost = session.hostKey 
          ? (hostKey === session.hostKey)
          : (session.hostUserId === identifier || 
             (hostKeyFallback && session.hostKeyFallback === hostKeyFallback));

        this.metadata.set(ws, { 
          sessionId: roomId, 
          clientId: identifier, 
          userId: discordUserId, 
          hostKey: hostKey || hostKeyFallback, 
          clientTimeOffset: 0 
        });

        console.log("[WS HELLO resolved]", {
          sessionId: roomId,
          clientId: identifier,
          discordUserId,
          isHost,
          mode: session.hostKey ? "standalone" : "discord",
          hostKeyFallback: !!session.hostKeyFallback,
        });

        // Load user's templates from persistent storage
        // This ensures templates are available even after deployments
        const userTemplates = await this.getTemplatesForUser(identifier);
        console.log(`[WS HELLO] Loaded ${userTemplates.length} templates for user ${identifier}`);

        ws.send(JSON.stringify({ 
          type: "HELLO_ACK", 
          isHost,
          serverNow: Date.now(),
          templates: userTemplates, // Send templates immediately on connect
        }));
        this.broadcastState();
        return;
      }

      const meta = this.metadata.get(ws);
      if (!meta) return;

      const session = this.getOrCreateSession(meta.sessionId);
      const isHost = this.validateHostAccess(meta.clientId, meta.hostKey);

      // Host handoff: CLAIM_HOST can be called by anyone with valid hostKey
      // This is special-cased before host validation since it changes who the host is
      if (msg.type === "CLAIM_HOST") {
        // Validate that claimer has hostKey
        if (!meta.hostKey) {
          ws.send(JSON.stringify({ 
            type: "ERROR", 
            error: "missing_hostkey", 
            message: "hostKey required to claim host privileges" 
          }));
          return;
        }
        
        // Check if hostKey matches session hostKey
        const hasValidHostKey = session.hostKey 
          ? (meta.hostKey === session.hostKey)
          : (meta.hostKey === session.hostKeyFallback);
        
        if (!hasValidHostKey) {
          ws.send(JSON.stringify({ 
            type: "ERROR", 
            error: "invalid_hostkey", 
            message: "Invalid hostKey" 
          }));
          return;
        }
        
        // Check if current host is present (lastSeenMs within 30 seconds)
        const now = Date.now();
        if (session.hostUserId && session.hostLastSeenMs) {
          const timeSinceHostSeen = now - session.hostLastSeenMs;
          const hostDisconnectThreshold = 30000; // 30 seconds
          
          if (timeSinceHostSeen < hostDisconnectThreshold) {
            ws.send(JSON.stringify({ 
              type: "ERROR", 
              error: "host_present", 
              message: "Current host is still connected",
              timeSinceHostSeen,
            }));
            return;
          }
          
          console.log("[CLAIM_HOST] Current host appears disconnected, allowing claim", {
            oldHostUserId: session.hostUserId,
            newHostUserId: meta.clientId,
            timeSinceHostSeen,
          });
        }
        
        // Update host
        const oldHostUserId = session.hostUserId;
        session.hostUserId = meta.clientId;
        session.hostLastSeenMs = now;
        
        // Update attendance
        if (session.attendance[meta.clientId]) {
          session.attendance[meta.clientId].lastSeenAt = now;
        }
        
        session.log.push({ 
          ts: now, 
          type: "HOST_CLAIMED", 
          oldHostUserId, 
          newHostUserId: meta.clientId 
        });
        
        console.log("[CLAIM_HOST] Success", { 
          sessionId: meta.sessionId,
          oldHostUserId, 
          newHostUserId: meta.clientId 
        });
        
        ws.send(JSON.stringify({ 
          type: "CLAIM_HOST_ACK", 
          success: true,
        }));
        
        this.broadcastState();
        return;
      }

      // Non-host actions
      if (!isHost) {
        if (msg.type === "VOTE_CAST") {
          const ok = castVote(session, { userId: meta.clientId, optionId: msg.optionId });
          // Use batched broadcast to prevent storms with 10-15 users voting simultaneously
          if (ok) this.batchedBroadcastState();
        } else {
          ws.send(
            JSON.stringify({ type: "ERROR", error: "not_host", attempted: msg.type ?? null }),
          );
        }
        return;
      }

      // Host-only actions
      switch (msg.type) {
        case "AGENDA_ADD":
          if (typeof msg.title === "string") {
            const id = `a${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
            const durationSec = Number(msg.durationSec) || 0;
            // Validate itemType: must be 'normal' or 'proposal', default to 'normal'
            const itemType = (msg.itemType === 'proposal') ? 'proposal' : 'normal';
            session.agenda.push({
              id,
              title: msg.title,
              durationSec: durationSec,
              notes: msg.notes || "",
              type: itemType, // Using 'type' for storage, 'itemType' in message to avoid shadowing
              description: msg.description || "",
              link: msg.link || "",
              category: msg.category || "",
              onBallot: false,
              imageUrl: msg.imageUrl || "",
              imageDataUrl: msg.imageDataUrl || ""
            });
            // If first item, make it active and set timer duration
            if (session.agenda.length === 1) {
              session.activeAgendaId = id;
              session.timer.durationSec = durationSec;
              session.timer.updatedAtMs = Date.now();
            }
            this.broadcastState();
          }
          break;
        case "AGENDA_UPDATE":
          {
            const item = session.agenda.find((a) => a.id === msg.agendaId);
            if (item) {
              if (msg.title !== undefined) item.title = msg.title;
              if (msg.durationSec !== undefined) item.durationSec = Number(msg.durationSec) || 0;
              if (msg.notes !== undefined) item.notes = msg.notes;
              // Validate itemType: must be 'normal' or 'proposal', ignore invalid values
              // Note: uses 'itemType' in message to avoid shadowing the message 'type' field
              if (msg.itemType !== undefined && (msg.itemType === 'normal' || msg.itemType === 'proposal')) {
                item.type = msg.itemType;
              }
              if (msg.description !== undefined) item.description = msg.description;
              if (msg.link !== undefined) item.link = msg.link;
              if (msg.category !== undefined) item.category = msg.category;
              if (msg.onBallot !== undefined) item.onBallot = msg.onBallot;
              if (msg.imageUrl !== undefined) item.imageUrl = msg.imageUrl;
              if (msg.imageDataUrl !== undefined) item.imageDataUrl = msg.imageDataUrl;
              this.broadcastState();
            }
          }
          break;
        case "AGENDA_DELETE":
          {
            const idx = session.agenda.findIndex((a) => a.id === msg.agendaId);
            if (idx >= 0) {
              session.agenda.splice(idx, 1);
              if (session.activeAgendaId === msg.agendaId) {
                session.activeAgendaId = session.agenda.length ? session.agenda[0].id : null;
                const serverNowMs = Date.now();
                session.timer.running = false;
                session.timer.endsAtMs = null;
                session.timer.pausedRemainingSec = null;
                session.timer.durationSec = 0;
                session.timer.updatedAtMs = serverNowMs;
              }
              this.broadcastState();
            }
          }
          break;
        case "AGENDA_SET_ACTIVE":
          if (setActiveItem(session, msg.agendaId)) this.broadcastState();
          break;
        case "AGENDA_REORDER":
          if (reorderAgendaItems(session, msg.orderedIds)) this.broadcastState();
          break;
        case "AGENDA_TOGGLE_BALLOT":
          {
            const item = session.agenda.find((a) => a.id === msg.agendaId);
            if (item) {
              item.onBallot = !item.onBallot;
              this.broadcastState();
            }
          }
          break;
        case "AGENDA_NEXT":
          if (nextAgendaItem(session)) this.broadcastState();
          break;
        case "AGENDA_PREV":
          if (prevAgendaItem(session)) this.broadcastState();
          break;
        case "TIMER_START":
          timerStart(session);
          this.broadcastState();
          break;
        case "TIMER_PAUSE":
          timerPause(session);
          this.broadcastState();
          break;
        case "TIMER_RESUME":
          timerResume(session);
          this.broadcastState();
          break;
        case "TIMER_RESET":
          timerResetToActiveItem(session);
          this.broadcastState();
          break;
        case "TIMER_EXTEND":
          if (typeof msg.seconds === "number") {
            const serverNowMs = Date.now();
            if (session.timer.running && session.timer.endsAtMs != null) {
              // Extend running timer
              session.timer.endsAtMs += msg.seconds * 1000;
              session.timer.updatedAtMs = serverNowMs;
            } else if (session.timer.pausedRemainingSec !== null) {
              // Extend paused timer
              session.timer.pausedRemainingSec = Math.max(0, session.timer.pausedRemainingSec + msg.seconds);
              session.timer.updatedAtMs = serverNowMs;
            } else {
              // Extend duration for stopped timer
              session.timer.durationSec = Math.max(0, session.timer.durationSec + msg.seconds);
              session.timer.updatedAtMs = serverNowMs;
            }
            this.broadcastState();
          }
          break;
        case "VOTE_OPEN":
          if (
            typeof msg.question === "string" &&
            Array.isArray(msg.options) &&
            msg.options.length >= 2
          ) {
            openVote(session, { question: msg.question, options: msg.options });
            this.broadcastState();
          }
          break;
        case "VOTE_CLOSE":
          closeVote(session);
          this.broadcastState();
          break;
        case "SETUP_UPDATE":
          {
            const result = updateMeetingSetup(session, { 
              meetingName: msg.meetingName, 
              agenda: msg.agenda 
            });
            if (result && result.error) {
              ws.send(JSON.stringify({ type: "ERROR", error: result.error, message: result.message }));
            } else {
              this.broadcastState();
            }
          }
          break;
        case "MEETING_START":
          {
            const result = startMeeting(session, { startTimer: msg.startTimer ?? true });
            if (result && result.error) {
              ws.send(JSON.stringify({ type: "ERROR", error: result.error, message: result.message }));
            } else {
              this.broadcastState();
            }
          }
          break;
        case "RELEASE_HOST":
          {
            // Host releases privileges - clears host, allows another client to claim
            console.log("[RELEASE_HOST] Host releasing privileges", { clientId: meta.clientId });
            session.hostUserId = null;
            session.hostLastSeenMs = null;
            session.log.push({ ts: Date.now(), type: "HOST_RELEASED", clientId: meta.clientId });
            this.broadcastState();
          }
          break;
        
        // Template Management - Host Only
        case "TEMPLATE_SAVE":
          if (!isHost) {
            ws.send(JSON.stringify({ type: "ERROR", error: "host_only", message: "Only host can save templates" }));
            break;
          }
          {
            const { name, items } = msg;
            if (!name || !name.trim()) {
              ws.send(JSON.stringify({ type: "ERROR", error: "invalid_name", message: "Template name is required" }));
              break;
            }
            if (!Array.isArray(items)) {
              ws.send(JSON.stringify({ type: "ERROR", error: "invalid_items", message: "Template items must be an array" }));
              break;
            }
            
            const now = Date.now();
            const template = {
              id: crypto.randomUUID(),
              name: name.trim(),
              createdAt: now,
              updatedAt: now,
              items: items.map((item) => ({
                title: String(item.title || ''),
                durationSec: Number(item.durationSec) || 0,
                notes: String(item.notes || ''),
                type: String(item.type || 'regular'),
                description: String(item.description || ''),
                link: String(item.link || ''),
                category: String(item.category || ''),
                onBallot: Boolean(item.onBallot),
                imageUrl: String(item.imageUrl || ''),
                imageDataUrl: String(item.imageDataUrl || '')
              }))
            };
            
            // Save to persistent storage using userId (clientId)
            const result = await this.addTemplateForUser(meta.clientId, template);
            
            if (!result.success) {
              const errorMsg = result.error === 'max_templates_exceeded'
                ? `Maximum template limit (${result.limit}) reached. Delete at least one to save new ones.`
                : "Failed to save template to persistent storage";
              ws.send(JSON.stringify({ 
                type: "ERROR", 
                error: result.error || "storage_failed", 
                message: errorMsg
              }));
              break;
            }
            
            // Get updated template list
            const userTemplates = await this.getTemplatesForUser(meta.clientId);
            
            session.log.push({ ts: now, type: "TEMPLATE_SAVED", templateId: template.id, name: template.name, userId: meta.clientId });
            console.log("[TEMPLATE_SAVE]", { templateId: template.id, name: template.name, userId: meta.clientId });
            
            // Send confirmation with template list
            ws.send(JSON.stringify({ 
              type: "TEMPLATE_SAVED", 
              template,
              templates: userTemplates 
            }));
            // No broadcast needed - templates are user-specific
          }
          break;
        
        case "TEMPLATE_DELETE":
          if (!isHost) {
            ws.send(JSON.stringify({ type: "ERROR", error: "host_only", message: "Only host can delete templates" }));
            break;
          }
          {
            const { templateId } = msg;
            if (!templateId) {
              ws.send(JSON.stringify({ type: "ERROR", error: "invalid_id", message: "Template ID is required" }));
              break;
            }
            
            // Delete from persistent storage
            const result = await this.deleteTemplateForUser(meta.clientId, templateId);
            
            if (!result.success) {
              ws.send(JSON.stringify({ type: "ERROR", error: "not_found", message: "Template not found" }));
              break;
            }
            
            session.log.push({ ts: Date.now(), type: "TEMPLATE_DELETED", templateId, name: result.deleted.name, userId: meta.clientId });
            console.log("[TEMPLATE_DELETE]", { templateId, name: result.deleted.name, userId: meta.clientId });
            
            ws.send(JSON.stringify({ 
              type: "TEMPLATE_DELETED", 
              templateId,
              templates: result.templates 
            }));
          }
          break;
        
        case "TEMPLATE_LIST":
          {
            // Load templates from persistent storage for this user
            const userTemplates = await this.getTemplatesForUser(meta.clientId);
            
            ws.send(JSON.stringify({ 
              type: "TEMPLATE_LIST", 
              templates: userTemplates 
            }));
          }
          break;
        
        case "TEMPLATE_IMPORT":
          if (!isHost) {
            ws.send(JSON.stringify({ type: "ERROR", error: "host_only", message: "Only host can import templates" }));
            break;
          }
          {
            const { templates } = msg;
            if (!Array.isArray(templates)) {
              ws.send(JSON.stringify({ type: "ERROR", error: "invalid_templates", message: "Templates must be an array" }));
              break;
            }
            
            const now = Date.now();
            const imported = templates.map((t) => ({
              id: crypto.randomUUID(),
              name: String(t.name || 'Imported Template'),
              createdAt: now,
              updatedAt: now,
              items: (t.items || []).map((item) => ({
                title: String(item.title || ''),
                durationSec: Number(item.durationSec) || 0,
                notes: String(item.notes || ''),
                type: String(item.type || 'regular'),
                description: String(item.description || ''),
                link: String(item.link || ''),
                category: String(item.category || ''),
                onBallot: Boolean(item.onBallot),
                imageUrl: String(item.imageUrl || ''),
                imageDataUrl: String(item.imageDataUrl || '')
              }))
            }));
            
            // Atomic import operation using transaction
            const result = await this.importTemplatesForUser(meta.clientId, imported);
            
            if (!result.success) {
              const errorMsg = result.error === 'max_templates_exceeded'
                ? `Maximum template limit (${result.limit}) reached. You have too many templates. Delete some to import new ones.`
                : "Failed to import templates to persistent storage";
              ws.send(JSON.stringify({ 
                type: "ERROR", 
                error: result.error || "storage_failed", 
                message: errorMsg
              }));
              break;
            }
            
            session.log.push({ ts: now, type: "TEMPLATES_IMPORTED", count: imported.length, userId: meta.clientId });
            console.log("[TEMPLATE_IMPORT]", { count: imported.length, userId: meta.clientId });
            
            ws.send(JSON.stringify({ 
              type: "TEMPLATES_IMPORTED", 
              count: imported.length,
              templates: result.templates 
            }));
          }
          break;
        
        default:
          break;
      }
    });

    ws.addEventListener("close", (event) => {
      console.log("[WS] closed", {
        code: event.code,
        reason: event.reason,
        wasClean: event.wasClean,
      });
      this.sockets.delete(ws);
      this.metadata.delete(ws);
    });

    ws.addEventListener("error", (event) => {
      console.warn("[WS] error", event?.message || String(event));
    });
  }
}
