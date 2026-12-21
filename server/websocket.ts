import { WebSocketServer, WebSocket } from "ws";
import { Server as HttpServer, IncomingMessage } from "http";
import { randomBytes } from "crypto";
import { matchService } from "./services/matchService";
import { dbMatchmakingQueue } from "./services/matchmaking/dbQueue";
import { presenceService } from "./services/presenceService";
import { streakService } from "./services/streakService";
import { friendMatchInviteService } from "./services/friends/friendMatchInviteService";
import { battleSessionService } from "./services/battles/battleSessionService";
import { log } from "./index";
import { BattleSessionStatus, MatchStatus, type MatchState, matchQuestions } from "@shared/schema";
import { getSession } from "./auth";
import { isMatchParticipantByState, isMatchParticipant } from "./services/auth/isMatchParticipant";
import { validateActiveUser } from "./services/auth/validateActiveUser";
import passport from "passport";
import * as matchEngine from "./services/matches/engine";
import { replaceMatchQuestion } from "./services/matches/replaceQuestion";
import { db } from "./db";
import { eq, and } from "drizzle-orm";
import { maskedPlayPath } from "./services/playImageToken";
import { readWarmMaskPlan } from "./masking/maskPlanStore";
import { mintMatchRevealUrl } from "./services/playImageAccess";
import { ensureHeldSets, isHeldSet } from "./config/heldSets";
import { addShutdownHook } from "./startup/shutdownHooks";
import { registerBackgroundTimer } from "./startup/backgroundWork";
import { isShuttingDown } from "./startup/shutdownState";
import {
  beginWebSocketShutdown,
  isAcceptingWebSocketUpgrades,
  isWebSocketShuttingDown,
  registerWebSocketServer,
} from "./startup/websocketShutdown";

const INVITE_EXPIRATION_INTERVAL = 10000; // 10 seconds
let inviteExpirationInterval: NodeJS.Timeout | null = null;

const DISCONNECT_GRACE_PERIOD = 60000; // 60 seconds before cancelling match on disconnect
const disconnectTimers: Map<string, NodeJS.Timeout> = new Map(); // key: matchId-userId
const AUTO_SUBMIT_TIMEOUT = 15000; // 15 seconds before auto-submitting wrong answer for disconnected player
const autoSubmitTimers: Map<string, NodeJS.Timeout> = new Map(); // key: matchId-userId

const LOBBY_DISCONNECT_GRACE_PERIOD = 30000; // 30 seconds before closing lobby on host disconnect
const lobbyDisconnectTimers: Map<string, NodeJS.Timeout> = new Map(); // key: lobbyId-userId

function startInviteExpirationJob() {
  if (inviteExpirationInterval) return;
  
  inviteExpirationInterval = registerBackgroundTimer(setInterval(async () => {
    if (isShuttingDown()) return;
    try {
      const expired = await friendMatchInviteService.expireOldInvites();
      if (expired.length > 0) {
        log(`[FriendMatchInvite] Expired ${expired.length} invite(s)`, "ws");
      }
    } catch (err) {
      console.error("[FriendMatchInvite] Expiration job error:", err);
    }
  }, INVITE_EXPIRATION_INTERVAL));
}

// Heartbeat configuration
const HEARTBEAT_INTERVAL = 30000; // 30 seconds
const HEARTBEAT_TIMEOUT = 10000; // 10 seconds to respond

interface ClientConnection {
  userId: string;
  username: string;
  lobbyId?: string;
  matchId?: string;
  collabId?: string;
  membershipSecret?: string;
  isAuthenticated?: boolean;
  inQueue?: boolean;
  lastHeartbeat?: number;
  heartbeatTimeout?: NodeJS.Timeout;
  socketId?: string;
  sessionUserId?: string;
}

interface ExtendedWebSocket extends WebSocket {
  sessionUserId?: string;
  sessionUsername?: string;
}

const clients = new Map<WebSocket, ClientConnection>();
const userSockets = new Map<string, WebSocket>(); // userId -> WebSocket for quick lookup
const lobbyConnections = new Map<string, Set<WebSocket>>();
const matchConnections = new Map<string, Set<WebSocket>>();
const collabConnections = new Map<string, Set<WebSocket>>(); // collabId -> sockets

// --- Persistent 1v1 Battle Session state ---
// Track which matches belong to which Battle Session (a higher-level grouping of
// sequential matches between the same two players). All entries are in-memory
// only because any disconnect ends the Battle by spec.
const matchToSession = new Map<string, string>(); // matchId -> sessionId
const sessionToMatches = new Map<string, Set<string>>(); // sessionId -> matchIds (for cleanup)
const battleRematchReady = new Map<string, Set<string>>(); // sessionId -> userIds who clicked Play Again
const battleRematchStarting = new Set<string>(); // sessionIds for which the next match is being started (idempotency)

function trackSessionMatch(sessionId: string, matchId: string) {
  matchToSession.set(matchId, sessionId);
  if (!sessionToMatches.has(sessionId)) {
    sessionToMatches.set(sessionId, new Set());
  }
  sessionToMatches.get(sessionId)!.add(matchId);
}

function untrackSession(sessionId: string) {
  battleRematchReady.delete(sessionId);
  battleRematchStarting.delete(sessionId);
  const matchIds = sessionToMatches.get(sessionId);
  if (matchIds) {
    for (const mid of Array.from(matchIds)) {
      matchToSession.delete(mid);
    }
  }
  sessionToMatches.delete(sessionId);
}

interface RematchVoteEntry {
  hostVote?: "accept" | "decline";
  guestVote?: "accept" | "decline";
  timeoutHandle: NodeJS.Timeout;
  lobbyId: string;
  hostUserId: string;
  guestUserId: string;
}
const rematchVotes = new Map<string, RematchVoteEntry>();

// Periodic heartbeat checker
let heartbeatChecker: NodeJS.Timeout | null = null;

function startHeartbeatChecker(wss: WebSocketServer) {
  if (heartbeatChecker) return;
  
  heartbeatChecker = setInterval(() => {
    const now = Date.now();
    wss.clients.forEach((ws) => {
      const client = clients.get(ws);
      if (client && client.lastHeartbeat) {
        const timeSinceHeartbeat = now - client.lastHeartbeat;
        if (timeSinceHeartbeat > HEARTBEAT_INTERVAL + HEARTBEAT_TIMEOUT) {
          log(`Heartbeat timeout for user ${client.userId}, closing connection`, "ws");
          ws.terminate();
        }
      }
    });
  }, HEARTBEAT_INTERVAL);
}

function parseSessionFromUpgrade(req: IncomingMessage): Promise<{ userId?: string; username?: string }> {
  return new Promise((resolve) => {
    const sessionMiddleware = getSession();
    const mockRes = { 
      on: () => {}, 
      end: () => {},
      setHeader: () => {},
      getHeader: () => undefined,
    } as any;
    
    sessionMiddleware(req as any, mockRes, () => {
      passport.initialize()(req as any, mockRes, () => {
        passport.session()(req as any, mockRes, () => {
          const user = (req as any).user;
          const session = (req as any).session;
          
          if (user?.claims?.sub) {
            resolve({ userId: user.claims.sub, username: user.claims.name || user.claims.preferred_username });
          } else if (session?.localUserId) {
            resolve({ userId: session.localUserId, username: session.localUsername });
          } else {
            resolve({});
          }
        });
      });
    });
  });
}

export function setupWebSocket(httpServer: HttpServer) {
  const wss = new WebSocketServer({ noServer: true, path: "/ws" });
  
  httpServer.on("upgrade", async (req, socket, head) => {
    if (!isAcceptingWebSocketUpgrades()) {
      socket.destroy();
      return;
    }

    if (req.url !== "/ws" && !req.url?.startsWith("/ws?")) {
      socket.destroy();
      return;
    }

    // Origin validation for WebSocket connections
    const origin = req.headers.origin;
    const allowedOrigins = process.env.ALLOWED_ORIGINS
      ? process.env.ALLOWED_ORIGINS.split(',').map(o => o.trim())
      : ['http://localhost:5000', 'http://localhost:3000'];

    if (origin && !allowedOrigins.includes(origin)) {
      log(`[WS Upgrade] Rejected connection from disallowed origin: ${origin}`, "ws");
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    try {
      const sessionData = await parseSessionFromUpgrade(req);
      
      wss.handleUpgrade(req, socket, head, (ws) => {
        const extWs = ws as ExtendedWebSocket;
        extWs.sessionUserId = sessionData.userId;
        extWs.sessionUsername = sessionData.username;
        
        if (sessionData.userId) {
          log(`[WS Upgrade] Session authenticated: userId=${sessionData.userId}, username=${sessionData.username}`, "ws");
        } else {
          log(`[WS Upgrade] No session found, will rely on message-based auth`, "ws");
        }
        
        wss.emit("connection", extWs, req);
      });
    } catch (err) {
      console.error("[WS Upgrade] Error parsing session:", err);
      socket.destroy();
    }
  });

  // Start periodic heartbeat checker
  startHeartbeatChecker(wss);
  
  // Start friend match invite expiration job
  startInviteExpirationJob();

  registerWebSocketServer(wss, () => {
    if (heartbeatChecker) {
      clearInterval(heartbeatChecker);
      heartbeatChecker = null;
    }
    if (inviteExpirationInterval) {
      clearInterval(inviteExpirationInterval);
      inviteExpirationInterval = null;
    }
  });
  addShutdownHook(() => {
    beginWebSocketShutdown();
  });

  wss.on("connection", (ws: ExtendedWebSocket) => {
    log("WebSocket client connected", "ws");

    ws.on("message", async (data) => {
      try {
        const message = JSON.parse(data.toString());
        await handleMessage(ws, message);
      } catch (error) {
        console.error("WebSocket message error:", error);
        ws.send(JSON.stringify({ type: "error", message: "Invalid message format" }));
      }
    });

    ws.on("close", async () => {
      if (isWebSocketShuttingDown()) {
        const client = clients.get(ws);
        if (client?.heartbeatTimeout) clearTimeout(client.heartbeatTimeout);
        if (client?.userId) userSockets.delete(client.userId);
        if (client?.lobbyId) lobbyConnections.get(client.lobbyId)?.delete(ws);
        if (client?.matchId) matchConnections.get(client.matchId)?.delete(ws);
        if (client?.collabId) collabConnections.get(client.collabId)?.delete(ws);
        clients.delete(ws);
        return;
      }
      const client = clients.get(ws);
      if (client) {
        // Clear heartbeat timeout
        if (client.heartbeatTimeout) {
          clearTimeout(client.heartbeatTimeout);
        }
        
        // Update presence to offline
        if (client.userId) {
          userSockets.delete(client.userId);
          presenceService.setOffline(client.userId).catch((err: unknown) => {
            console.error("Failed to update presence:", err);
          });
        }
        
        if (client.inQueue) {
          dbMatchmakingQueue.handleDisconnect(client.userId);
        }
        if (client.lobbyId) {
          await handleDisconnectFromLobby(ws, client);
        }
        // End any active Battle Session this client belonged to before processing
        // the match disconnect, so the opponent gets the battle_ended notification
        // even if the underlying match was already FINISHED (between-match state).
        const sessionId = client.matchId ? matchToSession.get(client.matchId) : undefined;
        if (sessionId) {
          await handleDisconnectFromBattle(client, sessionId);
        }
        if (client.matchId) {
          await handleDisconnectFromMatch(ws, client);
        }
        clients.delete(ws);
        log(`WebSocket client disconnected: ${client.username}`, "ws");
      }
    });

    ws.on("error", (error) => {
      console.error("WebSocket error:", error);
    });
  });

  return wss;
}

// Export for other modules to send messages to specific users
export function sendToUser(userId: string, message: any): boolean {
  const ws = userSockets.get(userId);
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
    return true;
  }
  return false;
}

// Broadcast to all sockets in a collab session
export function broadcastToCollab(collabId: string, message: any) {
  const sockets = collabConnections.get(collabId);
  if (!sockets) return;
  const payload = JSON.stringify(message);
  for (const ws of Array.from(sockets)) {
    if (ws.readyState === WebSocket.OPEN) ws.send(payload);
  }
}

// Friend match invite notifications
export function notifyFriendMatchInvite(toUserId: string, invite: {
  inviteId: string;
  fromUserId: string;
  fromUsername: string;
  bucket: string;
  expiresAt: Date;
}) {
  return sendToUser(toUserId, {
    type: "FRIEND_MATCH_INVITE",
    payload: invite,
  });
}

export function notifyFriendMatchInviteCancelled(toUserId: string, inviteId: string) {
  return sendToUser(toUserId, {
    type: "FRIEND_MATCH_INVITE_CANCELLED",
    payload: { inviteId },
  });
}

export function notifyFriendMatchInviteExpired(toUserId: string, inviteId: string) {
  return sendToUser(toUserId, {
    type: "FRIEND_MATCH_INVITE_EXPIRED",
    payload: { inviteId },
  });
}

export function notifyFriendMatchAccepted(toUserId: string, data: {
  inviteId: string;
  matchId: string;
  lobbyId: string;
  sessionId?: string;
  membershipSecret: string;
}) {
  return sendToUser(toUserId, {
    type: "FRIEND_MATCH_ACCEPTED",
    payload: data,
  });
}

async function handleMessage(ws: WebSocket, message: any) {
  const { type, payload } = message;

  const UNAUTHENTICATED_ALLOWED = new Set(["auth", "heartbeat", "join_lobby", "join_match"]);
  if (!UNAUTHENTICATED_ALLOWED.has(type) && !clients.get(ws)?.isAuthenticated) {
    ws.send(JSON.stringify({ type: "error", code: "NOT_AUTHENTICATED", message: "Authentication required" }));
    return;
  }

  switch (type) {
    case "heartbeat":
      await handleHeartbeat(ws, payload);
      break;
    case "auth":
      await handleAuth(ws, payload);
      break;
    case "join_lobby":
      await handleJoinLobbyWs(ws, payload);
      break;
    case "leave_lobby":
      await handleLeaveLobbyWs(ws, payload);
      break;
    case "start_match":
      await handleStartMatch(ws, payload);
      break;
    case "set_lobby_card_set":
      await handleSetLobbyCardSet(ws, payload);
      break;
    case "submit_answer":
      await handleSubmitAnswer(ws, payload);
      break;
    case "ready_next":
      await handleReadyNext(ws, payload);
      break;
    case "join_match":
      await handleJoinMatch(ws, payload);
      break;
    case "join_queue":
      await handleJoinQueue(ws, payload);
      break;
    case "leave_queue":
      await handleLeaveQueue(ws, payload);
      break;
    case "match_resync":
      await handleMatchResync(ws, payload);
      break;
    case "question_replace_request":
      await handleQuestionReplaceRequest(ws, payload);
      break;
    case "rematch_vote":
      await handleRematchVote(ws, payload);
      break;
    case "leave_match":
      await handleLeaveMatch(ws, payload);
      break;
    case "battle_rematch_request":
      await handleBattleRematchRequest(ws, payload);
      break;
    case "battle_leave":
      await handleBattleLeave(ws, payload);
      break;
    case "collab:join":
      handleCollabJoin(ws, payload);
      break;
    case "collab:leave":
      handleCollabLeave(ws);
      break;
    default:
      ws.send(JSON.stringify({ type: "error", message: "Unknown message type" }));
  }
}

function handleCollabJoin(ws: WebSocket, payload: { collabId: string }) {
  const { collabId } = payload;
  if (!collabId) return;
  const client = clients.get(ws);
  if (!client) return;

  // Leave previous collab room if switching
  if (client.collabId && client.collabId !== collabId) {
    const prev = collabConnections.get(client.collabId);
    if (prev) prev.delete(ws);
  }

  client.collabId = collabId;
  if (!collabConnections.has(collabId)) collabConnections.set(collabId, new Set());
  collabConnections.get(collabId)!.add(ws);

  ws.send(JSON.stringify({ type: "collab:joined", payload: { collabId } }));
}

function handleCollabLeave(ws: WebSocket) {
  const client = clients.get(ws);
  if (!client?.collabId) return;
  const sockets = collabConnections.get(client.collabId);
  if (sockets) sockets.delete(ws);
  client.collabId = undefined;
}

// Auth handler for initial connection
async function handleAuth(ws: WebSocket, payload: { userId: string; username: string }) {
  const { userId, username } = payload;
  
  if (!userId || !username) {
    ws.send(JSON.stringify({ type: "error", message: "Invalid auth payload" }));
    return;
  }
  
  // Check if user already has a connection
  const existingWs = userSockets.get(userId);
  if (existingWs && existingWs !== ws && existingWs.readyState === WebSocket.OPEN) {
    // Disconnect the old connection
    existingWs.send(JSON.stringify({ type: "disconnected", message: "Connected from another location" }));
    existingWs.close();
  }
  
  const socketId = randomBytes(8).toString('hex');
  clients.set(ws, { 
    userId, 
    username, 
    isAuthenticated: true,
    lastHeartbeat: Date.now(),
    socketId
  });
  userSockets.set(userId, ws);
  
  // Update presence in database
  await presenceService.setOnline(userId, socketId);
  
  ws.send(JSON.stringify({ 
    type: "auth_success", 
    payload: { userId, socketId }
  }));
  
  log(`User ${username} (${userId}) authenticated`, "ws");
}

// Heartbeat handler
async function handleHeartbeat(ws: WebSocket, payload: { userId: string }) {
  const client = clients.get(ws);
  
  if (!client || client.userId !== payload.userId) {
    ws.send(JSON.stringify({ type: "error", message: "Not authenticated" }));
    return;
  }
  
  client.lastHeartbeat = Date.now();
  
  presenceService.updateLastSeen(client.userId).catch((err: unknown) => {
    console.error("Failed to update presence:", err);
  });
  
  if (client.inQueue) {
    dbMatchmakingQueue.updateHeartbeat(client.userId).catch((err: unknown) => {
      console.error("Failed to update matchmaking heartbeat:", err);
    });
  }
  
  ws.send(JSON.stringify({ type: "heartbeat_ack", timestamp: Date.now() }));
}

async function handleJoinLobbyWs(ws: WebSocket, payload: { userId: string; username: string; lobbyId: string; membershipSecret: string }) {
  const { userId, username, lobbyId, membershipSecret } = payload;

  const existingClient = clients.get(ws);
  if (existingClient && existingClient.userId && existingClient.userId !== userId) {
    ws.send(JSON.stringify({ type: "error", message: "Cannot change user identity mid-session" }));
    return;
  }

  const lobby = await matchService.getLobby(lobbyId);
  if (!lobby) {
    ws.send(JSON.stringify({ type: "error", message: "Lobby not found" }));
    return;
  }

  if (!matchService.verifyMembershipSecret(lobby, userId, membershipSecret)) {
    ws.send(JSON.stringify({ type: "error", message: "Invalid membership credentials" }));
    return;
  }
  
  clients.set(ws, { userId, username, lobbyId, membershipSecret, isAuthenticated: true });
  
  if (!lobbyConnections.has(lobbyId)) {
    lobbyConnections.set(lobbyId, new Set());
  }
  lobbyConnections.get(lobbyId)?.add(ws);
  
  // Cancel any pending host disconnect grace timer on reconnect
  const hadDisconnectTimer = cancelLobbyDisconnectTimer(lobbyId, userId);
  
  // Only notify other players of host reconnection if a real disconnect happened
  if (lobby.hostId === userId && hadDisconnectTimer) {
    broadcastToLobby(lobbyId, {
      type: "host_reconnected",
      payload: { userId, username },
    });
  }
  
  const safeLobby = {
    id: lobby.id,
    joinCode: lobby.joinCode,
    hostId: lobby.hostId,
    hostUsername: lobby.hostUsername,
    guestId: lobby.guestId,
    guestUsername: lobby.guestUsername,
    status: lobby.status,
    mode: lobby.mode,
    totalQuestions: lobby.totalQuestions,
    createdAt: lobby.createdAt,
    gameSetId: lobby.gameSetId,
  };
  
  broadcastToLobby(lobbyId, {
    type: "lobby_update",
    payload: safeLobby,
  });
  
  ws.send(JSON.stringify({ type: "joined_lobby", payload: { lobbyId } }));
}

async function handleLeaveLobbyWs(ws: WebSocket, payload: { lobbyId: string; userId: string }) {
  const { lobbyId, userId } = payload;

  const authClient = clients.get(ws);
  if (!authClient || !authClient.isAuthenticated || authClient.userId !== userId) {
    ws.send(JSON.stringify({ type: "error", message: "Unauthorized" }));
    return;
  }

  const result = await matchService.leaveLobby(lobbyId, userId);
  
  const client = clients.get(ws);
  if (client) {
    client.lobbyId = undefined;
  }
  
  lobbyConnections.get(lobbyId)?.delete(ws);
  
  if (result) {
    broadcastToLobby(lobbyId, {
      type: "lobby_update",
      payload: result,
    });
  } else {
    broadcastToLobby(lobbyId, {
      type: "lobby_closed",
      payload: { lobbyId },
    });
    lobbyConnections.delete(lobbyId);
  }
}

async function handleStartMatch(ws: WebSocket, payload: { lobbyId: string; hostId: string }) {
  const { lobbyId, hostId } = payload;
  
  const client = clients.get(ws);
  if (!client || !client.isAuthenticated || client.userId !== hostId) {
    ws.send(JSON.stringify({ type: "start_match_error", message: "Unauthorized: only authenticated host can start the match" }));
    return;
  }
  
  const lobby = await matchService.getLobby(lobbyId);
  if (!lobby || lobby.hostId !== hostId) {
    ws.send(JSON.stringify({ type: "start_match_error", message: "Unauthorized: you are not the host of this lobby" }));
    return;
  }
  
  if (!client.membershipSecret || !matchService.verifyMembershipSecret(lobby, hostId, client.membershipSecret)) {
    ws.send(JSON.stringify({ type: "start_match_error", message: "Unauthorized: invalid membership secret. Please leave and recreate the lobby." }));
    return;
  }
  
  log(`[StartMatch] Starting match for lobby ${lobbyId}, host=${hostId}`, "ws");
  
  let result: { matchState: any; error?: string };
  try {
    result = await matchService.startMatch(lobbyId, hostId);
  } catch (err: any) {
    const errorMsg = err?.message === "NO_PLAYABLE_CARDS_AVAILABLE"
      ? "Not enough cards available to start a match right now. Please try again later."
      : "Something went wrong starting the match. Please try again.";
    log(`[StartMatch] Exception starting match: ${err?.message}`, "ws");
    ws.send(JSON.stringify({ type: "start_match_error", message: errorMsg }));
    return;
  }
  
  if (!result.matchState) {
    log(`[StartMatch] Failed to start match: ${result.error}`, "ws");
    ws.send(JSON.stringify({ type: "start_match_error", message: result.error || "Failed to start match" }));
    return;
  }
  
  const matchState = result.matchState;
  log(`[StartMatch] Match ${matchState.matchId} created with ${matchState.questions.length} questions`, "ws");
  
  const lobbyClients = lobbyConnections.get(lobbyId);
  const connectedPlayerCount = lobbyClients?.size || 0;
  log(`[StartMatch] Lobby has ${connectedPlayerCount} connected clients`, "ws");
  
  if (lobbyClients) {
    Array.from(lobbyClients).forEach(clientWs => {
      const clientInfo = clients.get(clientWs);
      if (clientInfo) {
        log(`[StartMatch] Moving client ${clientInfo.userId} from lobby to match`, "ws");
        clientInfo.matchId = matchState.matchId;
        clientInfo.lobbyId = undefined;
      }
      
      if (!matchConnections.has(matchState.matchId)) {
        matchConnections.set(matchState.matchId, new Set());
      }
      matchConnections.get(matchState.matchId)?.add(clientWs);
    });
    lobbyConnections.delete(lobbyId);
  }
  
  const matchClientCount = matchConnections.get(matchState.matchId)?.size || 0;
  log(`[StartMatch] Match now has ${matchClientCount} connected clients`, "ws");
  
  // Rebuild match state from DB for authoritative broadcast
  const dbMatchState = await matchEngine.buildMatchState(matchState.matchId);
  const broadcastState = dbMatchState || matchState;
  
  const seedVersion = await getSeedVersionForQuestion(broadcastState.matchId, broadcastState.currentQuestionIndex);
  const clientMatchState = sanitizeMatchStateForClient(broadcastState, seedVersion);
  
  log(`[StartMatch] Broadcasting match_started to ${matchClientCount} clients, currentQuestion exists: ${!!clientMatchState.currentQuestion}`, "ws");
  
  broadcastToMatch(broadcastState.matchId, {
    type: "match_started",
    payload: clientMatchState,
  });
}

async function handleSetLobbyCardSet(ws: WebSocket, payload: { lobbyId: string; gameSetId: string; totalQuestions?: number }) {
  const { lobbyId, gameSetId, totalQuestions } = payload;
  const client = clients.get(ws);
  if (!client || !client.isAuthenticated) {
    ws.send(JSON.stringify({ type: "set_lobby_card_set_error", message: "Unauthorized" }));
    return;
  }

  try {
    const updated = await matchService.setLobbyGameSet(lobbyId, gameSetId, client.userId, totalQuestions);
    const safeLobby = {
      id: updated.id,
      joinCode: updated.joinCode,
      hostId: updated.hostId,
      hostUsername: updated.hostUsername,
      guestId: updated.guestId,
      guestUsername: updated.guestUsername,
      status: updated.status,
      mode: updated.mode,
      totalQuestions: updated.totalQuestions,
      createdAt: updated.createdAt,
      gameSetId: updated.gameSetId,
    };
    broadcastToLobby(lobbyId, { type: "lobby_update", payload: safeLobby });
  } catch (err: any) {
    ws.send(JSON.stringify({ type: "set_lobby_card_set_error", message: err?.message || "Failed to update card set" }));
  }
}

const ANSWER_RATE_LIMIT_WINDOW = 2000; // 2 seconds
const ANSWER_RATE_LIMIT_MAX = 3; // max 3 submissions per window
const answerRateTracker: Map<string, number[]> = new Map(); // key: userId, value: timestamps

const SUSPICIOUSLY_FAST_THRESHOLD = 500; // answers under 500ms are flagged

function checkAnswerRateLimit(userId: string): boolean {
  const now = Date.now();
  const timestamps = answerRateTracker.get(userId) || [];
  const recent = timestamps.filter(t => now - t < ANSWER_RATE_LIMIT_WINDOW);
  recent.push(now);
  if (recent.length === 0) {
    answerRateTracker.delete(userId);
  } else {
    answerRateTracker.set(userId, recent);
  }
  return recent.length <= ANSWER_RATE_LIMIT_MAX;
}

// Periodic cleanup of stale rate tracker entries every 60 seconds
setInterval(() => {
  const now = Date.now();
  Array.from(answerRateTracker.entries()).forEach(([userId, timestamps]) => {
    const recent = timestamps.filter((t: number) => now - t < ANSWER_RATE_LIMIT_WINDOW);
    if (recent.length === 0) {
      answerRateTracker.delete(userId);
    } else {
      answerRateTracker.set(userId, recent);
    }
  });
}, 60000);

async function handleSubmitAnswer(ws: WebSocket, payload: { matchId: string; userId: string; questionIndex: number; selectedAnswer: string; clientMsgId?: string }) {
  const { matchId, questionIndex, selectedAnswer, clientMsgId } = payload;
  const extWs = ws as ExtendedWebSocket;
  
  const client = clients.get(ws);
  
  const serverUserId = client?.userId || extWs.sessionUserId;
  const isAuthenticated = client?.isAuthenticated || !!extWs.sessionUserId;
  
  log(`[SubmitAnswer] payload.userId=${payload.userId}, client.userId=${client?.userId}, sessionUserId=${extWs.sessionUserId}, isAuth=${isAuthenticated}, matchId=${matchId}, client.matchId=${client?.matchId}`, "ws");
  
  if (!serverUserId || !isAuthenticated) {
    log(`[SubmitAnswer] REJECTED missing_session: serverUserId=${serverUserId}, isAuthenticated=${isAuthenticated}`, "ws");
    ws.send(JSON.stringify({ 
      type: "answer_ack", 
      payload: { matchId, idx: questionIndex, clientMsgId, status: "REJECTED", reason: "missing_session" } 
    }));
    return;
  }
  
  if (client?.matchId && client.matchId !== matchId) {
    log(`[SubmitAnswer] REJECTED not_in_match: client.matchId=${client.matchId}, requested matchId=${matchId}`, "ws");
    ws.send(JSON.stringify({ 
      type: "answer_ack", 
      payload: { matchId, idx: questionIndex, clientMsgId, status: "REJECTED", reason: "not_in_match" } 
    }));
    return;
  }
  
  if (!checkAnswerRateLimit(serverUserId)) {
    log(`[SubmitAnswer] RATE_LIMITED: userId=${serverUserId}, matchId=${matchId}`, "ws");
    ws.send(JSON.stringify({ 
      type: "answer_ack", 
      payload: { matchId, idx: questionIndex, clientMsgId, status: "REJECTED", reason: "rate_limited" } 
    }));
    return;
  }
  
  const result = await matchEngine.submitAnswer(matchId, serverUserId, questionIndex, selectedAnswer, clientMsgId);
  
  // Send ACK to submitter with answer status
  ws.send(JSON.stringify({
    type: "answer_ack",
    payload: {
      matchId,
      idx: questionIndex,
      clientMsgId,
      status: result.status,
      reason: result.status === "REJECTED" ? result.reason : undefined,
      serverIndex: result.status === "REJECTED" ? result.serverIndex : undefined,
      serverStatus: result.status === "REJECTED" ? result.serverStatus : undefined,
      answeredCount: result.answerStatus?.answeredCount,
      required: result.answerStatus?.required,
    },
  }));
  
  if (result.status === "REJECTED") {
    log(`[SubmitAnswer] REJECTED: matchId=${matchId}, userId=${serverUserId}, idx=${questionIndex}, reason=${result.reason}`, "ws");
    return;
  }
  
  // Send answer result to submitter. Reveal URL is only for this player.
  const revealUrl = await mintMatchRevealUrl(matchId, serverUserId, questionIndex);
  ws.send(JSON.stringify({
    type: "answer_result",
    payload: {
      idx: questionIndex,   // BUG-04: include idx so client can deduplicate
      correct: result.correct,
      pointsEarned: result.pointsEarned,
      correctAnswer: result.correctAnswer,
      revealUrl,
    },
  }));
  
  // CRITICAL: Broadcast ANSWER_STATUS to BOTH players
  // This ensures both clients know how many answers have been submitted
  if (result.answerStatus) {
    log(`[SubmitAnswer] Broadcasting answer_status to match ${matchId}: ${result.answerStatus.answeredCount}/${result.answerStatus.required} for idx=${questionIndex}`, "ws");
    broadcastToMatch(matchId, {
      type: "answer_status",
      payload: {
        matchId,
        idx: questionIndex,
        answeredCount: result.answerStatus.answeredCount,
        required: result.answerStatus.required,
      },
    });
  }
  
  // Also broadcast participant_answered for UI updates
  const updatedState = await matchEngine.buildMatchState(matchId);
  if (updatedState) {
    broadcastToMatch(matchId, {
      type: "participant_answered",
      payload: {
        matchId,
        userId: serverUserId,
        questionIndex,
        idx: questionIndex,
        participants: updatedState.participants.map(p => ({
          userId: p.userId,
          username: p.username,
          score: p.score,
          correctAnswers: p.correctAnswers,
          hasAnsweredCurrent: p.hasAnsweredCurrent,
        })),
      },
    });
  }
  
  // Handle advance if both answered
  if (result.advance) {
    if (result.advance.finished) {
      // Match completed - compute results and broadcast
      const participants = await matchEngine.getParticipants(matchId);
      const match = await matchEngine.getMatchFromDb(matchId);
      const totalQuestions = match?.totalQuestions || 10;
      
      const matchEnd = await matchEngine.completeMatchFinish(matchId, participants, totalQuestions);
      
      if (matchEnd) {
        for (const participant of matchEnd.participants) {
          try {
            const streakResult = await streakService.processMatchCompletion(participant.userId, matchId);
            if (streakResult.success && !streakResult.alreadyClaimed && streakResult.totalAwarded) {
              log(`[Streak] User ${participant.userId} earned ${streakResult.totalAwarded} PackPTS for day ${streakResult.streakInfo?.currentDays} streak`, "ws");
            }
          } catch (streakError) {
            console.error("Failed to process streak for participant:", streakError);
          }
        }

        const enriched = await enrichMatchEndForBattle(matchId, matchEnd, true);

        log(`[SubmitAnswer] Broadcasting match_end to match ${matchId}, sessionId=${enriched.sessionId || 'none'}, battleContinues=${enriched.battleContinues}`, "ws");
        broadcastToMatch(matchId, {
          type: "match_end",
          payload: enriched,
        });

        if (enriched.sessionId && enriched.battleContinues) {
          battleRematchReady.set(enriched.sessionId, new Set());
        } else if (matchEnd.reason === "completed") {
          const allParts = await matchEngine.getParticipants(matchId);
          const hostPart = allParts.find(p => p.role === "HOST");
          const guestPart = allParts.find(p => p.role === "GUEST");
          if (hostPart && guestPart) {
            initRematchWindow(matchId, matchEnd.lobbyId, hostPart.userId, guestPart.userId);
          }
        }
      }
    } else if (result.advance.nextQuestion) {
      // Advance to next question - broadcast to BOTH players
      const advancedState = await matchEngine.buildMatchState(matchId);
      if (advancedState) {
        const newIdx = result.advance.newIndex;
        const seedVer = await getSeedVersionForQuestion(matchId, newIdx);
        const clientMatchState = sanitizeMatchStateForClient(advancedState, seedVer);
        
        log(`[SubmitAnswer] Broadcasting next_question to match ${matchId}: idx=${newIdx}`, "ws");
        broadcastToMatch(matchId, {
          type: "next_question",
          payload: {
            ...clientMatchState,
            // Include answer status for the new question (always 0/2 since it's a fresh question)
            answerStatus: {
              idx: newIdx,
              answeredCount: 0,
              required: 2,
            },
          },
        });
      }
    }
  }
}

async function handleReadyNext(ws: WebSocket, payload: { matchId: string }) {
  const { matchId } = payload;
  const extWs = ws as ExtendedWebSocket;
  const existingClient = clients.get(ws);
  
  // Get userId from existing client info or session
  const userId = existingClient?.userId || extWs.sessionUserId;
  const username = existingClient?.username || extWs.sessionUsername || "Player";
  
  log(`[ReadyNext] matchId=${matchId}, userId=${userId}, hasExistingClient=${!!existingClient}`, "ws");
  
  const matchState = await matchEngine.buildMatchState(matchId);
  
  if (!matchState) {
    ws.send(JSON.stringify({ type: "error", message: "Match not found" }));
    return;
  }
  
  // If we have a userId and they're a participant, ensure they're registered for this match
  if (userId && isMatchParticipantByState(matchState, userId)) {
    // Register this WebSocket for the match if not already registered
    if (!existingClient?.matchId || existingClient.matchId !== matchId) {
      log(`[ReadyNext] Registering user ${userId} for match ${matchId}`, "ws");
      
      clients.set(ws, { 
        ...existingClient,
        userId, 
        username, 
        matchId, 
        isAuthenticated: true,
        sessionUserId: extWs.sessionUserId
      });
      
      if (!matchConnections.has(matchId)) {
        matchConnections.set(matchId, new Set());
      }
      matchConnections.get(matchId)?.add(ws);
      
      cancelDisconnectTimer(matchId, userId);
      cancelAutoSubmit(matchId, userId);
      await matchEngine.markConnected(matchId, userId);
    }
  }
  
  const seedVersion = await getSeedVersionForQuestion(matchId, matchState.currentQuestionIndex);
  const clientMatchState = sanitizeMatchStateForClient(matchState, seedVersion);
  ws.send(JSON.stringify({
    type: "match_state",
    payload: clientMatchState,
  }));
}

async function handleMatchResync(ws: WebSocket, payload: { matchId: string }) {
  const { matchId } = payload;
  const extWs = ws as ExtendedWebSocket;
  const existingClient = clients.get(ws);
  const userId = existingClient?.userId || extWs.sessionUserId;
  const username = existingClient?.username || extWs.sessionUsername || "Player";
  
  log(`[MatchResync] Resync requested for match ${matchId}, userId=${userId}`, "ws");
  
  if (!userId) {
    ws.send(JSON.stringify({ 
      type: "error", 
      message: "Not authenticated",
    }));
    return;
  }
  
  const matchState = await matchEngine.resync(matchId, userId);
  
  if (!matchState) {
    ws.send(JSON.stringify({ 
      type: "error", 
      message: "Match not found or you are not a participant",
    }));
    return;
  }
  
  // Ensure the client is properly registered for this match
  if (!existingClient?.matchId || existingClient.matchId !== matchId) {
    log(`[MatchResync] Registering user ${userId} for match ${matchId}`, "ws");
    
    clients.set(ws, { 
      ...existingClient,
      userId, 
      username, 
      matchId, 
      isAuthenticated: true,
      sessionUserId: extWs.sessionUserId
    });
    
    if (!matchConnections.has(matchId)) {
      matchConnections.set(matchId, new Set());
    }
    matchConnections.get(matchId)?.add(ws);
    
    cancelDisconnectTimer(matchId, userId);
    cancelAutoSubmit(matchId, userId);
    await matchEngine.markConnected(matchId, userId);
  }
  
  if (matchState.status === MatchStatus.FINISHED || matchState.status === MatchStatus.CANCELLED) {
    ws.send(JSON.stringify({
      type: "match_end",
      payload: {
        matchId,
        lobbyId: matchState.lobbyId,
        reason: matchState.endReason || (matchState.status === MatchStatus.FINISHED ? "completed" : "unknown"),
        status: matchState.status,
        winner: matchState.winner,
        winnerUserId: matchState.winnerUserId,
        result: matchState.result,
        hostCorrect: matchState.hostCorrect,
        guestCorrect: matchState.guestCorrect,
        participants: matchState.participants.map(p => ({
          userId: p.userId,
          username: p.username,
          score: p.score,
          correctAnswers: p.correctAnswers,
        })),
      },
    }));
    return;
  }
  
  const seedVersion = await getSeedVersionForQuestion(matchId, matchState.currentQuestionIndex);
  const clientMatchState = sanitizeMatchStateForClient(matchState, seedVersion);
  
  // Calculate current answer count for the idx
  const answeredCount = matchState.participants.filter(p => p.hasAnsweredCurrent).length;
  const required = matchState.participants.length;
  
  ws.send(JSON.stringify({
    type: "match_state",
    payload: clientMatchState,
  }));
  
  // Also send answer status so client knows current state
  ws.send(JSON.stringify({
    type: "answer_status",
    payload: {
      matchId,
      idx: matchState.currentQuestionIndex,
      answeredCount,
      required,
    },
  }));
  
  log(`[MatchResync] Sent resync for match ${matchId}, status=${matchState.status}, questionIndex=${matchState.currentQuestionIndex}, answeredCount=${answeredCount}/${required}, seedVersion=${seedVersion}`, "ws");
}

async function handleQuestionReplaceRequest(ws: WebSocket, payload: { matchId: string; idx: number; seedVersion: number; reason?: string }) {
  const { matchId, idx, seedVersion, reason } = payload;
  const extWs = ws as ExtendedWebSocket;
  const client = clients.get(ws);
  const userId = client?.userId || extWs.sessionUserId;

  log(`[QuestionReplace] Request: matchId=${matchId}, userId=${userId}, idx=${idx}, seedVersion=${seedVersion}`, "ws");

  if (!userId) {
    ws.send(JSON.stringify({
      type: "question_replace_error",
      payload: { matchId, idx, error: "Not authenticated", errorCode: "NOT_AUTHENTICATED" },
    }));
    return;
  }

  const result = await replaceMatchQuestion(matchId, userId, idx, seedVersion, reason || "image_load_failed");

  if (!result.success) {
    log(`[QuestionReplace] Failed: ${result.errorCode} - ${result.error}`, "ws");
    ws.send(JSON.stringify({
      type: "question_replace_error",
      payload: { matchId, idx, error: result.error, errorCode: result.errorCode },
    }));

    // If stale seed version, also send current match state to resync
    if (result.errorCode === "STALE_SEED_VERSION" || result.errorCode === "STALE_INDEX") {
      const matchState = await matchEngine.buildMatchState(matchId);
      if (matchState) {
        const currentSeedVersion = await getSeedVersionForQuestion(matchId, matchState.currentQuestionIndex);
        const clientMatchState = sanitizeMatchStateForClient(matchState, currentSeedVersion);
        ws.send(JSON.stringify({
          type: "match_state",
          payload: clientMatchState,
        }));
      }
    }
    return;
  }

  log(`[QuestionReplace] Success: matchId=${matchId}, idx=${idx}, newSeedVersion=${result.newQuestion?.seedVersion}`, "ws");

  const replaced = result.newQuestion!;
  // Guessing payload only. correctAnswer, card id, number, and team stay on the server.
  broadcastToMatch(matchId, {
    type: "question_replaced",
    payload: {
      matchId,
      idx: replaced.idx,
      seedVersion: replaced.seedVersion,
      card: {
        imageUrl: maskedPlayPath({
          scope: "match",
          sessionId: matchId,
          index: replaced.idx,
          cardId: replaced.card.id,
        }),
        maskPlan: readWarmMaskPlan(replaced.card.id),
      },
      choices: replaced.choices,
      pointValue: replaced.pointValue,
    },
  });
}

async function handleJoinMatch(ws: WebSocket, payload: { matchId: string; userId: string; username: string; membershipSecret?: string }) {
  const { matchId, membershipSecret } = payload;
  const extWs = ws as ExtendedWebSocket;
  
  const sessionUserId = extWs.sessionUserId;
  const sessionUsername = extWs.sessionUsername;
  
  const userId = payload.userId || sessionUserId;
  const username = payload.username || sessionUsername || "Unknown";
  
  log(`[JoinMatch] User ${username} (${userId}) attempting to join match ${matchId}, sessionUserId=${sessionUserId}`, "ws");
  
  if (!userId) {
    log(`[JoinMatch] REJECTED: No userId available (payload or session)`, "ws");
    ws.send(JSON.stringify({ type: "error", message: "Not authenticated" }));
    return;
  }
  
  const userValidation = await validateActiveUser(userId);
  if (!userValidation.valid) {
    log(`[JoinMatch] REJECTED: User ${userId} not active - ${userValidation.reason}`, "ws");
    ws.send(JSON.stringify({ 
      type: "error", 
      code: userValidation.reason === "BANNED" ? "USER_BANNED" : "NOT_AUTHORIZED",
      message: userValidation.reason === "BANNED" 
        ? "Your account has been suspended" 
        : "Your account is not active"
    }));
    return;
  }
  
  const existingClient = clients.get(ws);
  if (existingClient && existingClient.userId && existingClient.userId !== userId) {
    ws.send(JSON.stringify({ type: "error", message: "Cannot change user identity mid-session" }));
    return;
  }
  
  const matchState = await matchEngine.buildMatchState(matchId);
  if (!matchState) {
    log(`[JoinMatch] Match ${matchId} not found in database`, "ws");
    ws.send(JSON.stringify({ type: "error", message: "Match not found or has expired" }));
    return;
  }
  
  log(`[JoinMatch] Match ${matchId} found with ${matchState.questions.length} questions, status=${matchState.status}`, "ws");
  
  const lobby = await matchService.getLobby(matchState.lobbyId);
  if (!lobby) {
    ws.send(JSON.stringify({ type: "error", message: "Lobby not found" }));
    return;
  }
  
  const hasValidSecret = membershipSecret && matchService.verifyMembershipSecret(lobby, userId, membershipSecret);
  const hasSessionAuth = sessionUserId === userId && isMatchParticipant(lobby, userId);
  
  if (!hasValidSecret && !hasSessionAuth) {
    log(`[JoinMatch] REJECTED: No valid auth - hasValidSecret=${hasValidSecret}, hasSessionAuth=${hasSessionAuth}, sessionUserId=${sessionUserId}, userId=${userId}, lobbyHostId=${lobby.hostId}, lobbyGuestId=${lobby.guestId}`, "ws");
    ws.send(JSON.stringify({ type: "error", message: "Invalid membership credentials" }));
    return;
  }
  
  if (!isMatchParticipantByState(matchState, userId)) {
    log(`[JoinMatch] REJECTED: not_participant - userId=${userId}, participants=${matchState.participants.map(p => p.userId).join(",")}`, "ws");
    ws.send(JSON.stringify({ type: "error", message: "You are not a participant in this match" }));
    return;
  }
  
  clients.set(ws, { userId, username, matchId, membershipSecret, isAuthenticated: true, sessionUserId });

  if (!matchConnections.has(matchId)) {
    matchConnections.set(matchId, new Set());
  }
  matchConnections.get(matchId)?.add(ws);

  cancelDisconnectTimer(matchId, userId);
  cancelAutoSubmit(matchId, userId);
  await matchEngine.markConnected(matchId, userId);

  // Resolve and track Battle Session for this match (if any) so the disconnect
  // handler can end the session when the player leaves the game.
  let sessionForMatch: { id: string; hostUserId: string; guestUserId: string; matchCount: number; hostWins: number; guestWins: number; ties: number } | null = null;
  try {
    const session = await battleSessionService.getActiveSessionForMatch(matchId);
    if (session) {
      sessionForMatch = {
        id: session.id,
        hostUserId: session.hostUserId,
        guestUserId: session.guestUserId,
        matchCount: session.matchCount,
        hostWins: session.hostWins,
        guestWins: session.guestWins,
        ties: session.ties,
      };
      trackSessionMatch(session.id, matchId);
    }
  } catch (err) {
    console.error(`[JoinMatch] Failed to resolve session for match ${matchId}:`, err);
  }

  const seedVersion = await getSeedVersionForQuestion(matchId, matchState.currentQuestionIndex);
  const clientMatchState = sanitizeMatchStateForClient(matchState, seedVersion);

  log(`[JoinMatch] Sending match_started to ${username}, currentQuestion exists: ${!!clientMatchState.currentQuestion}, sessionId=${sessionForMatch?.id || 'none'}`, "ws");

  const startedPayload: any = clientMatchState;
  if (sessionForMatch) {
    startedPayload.battleSession = {
      sessionId: sessionForMatch.id,
      hostUserId: sessionForMatch.hostUserId,
      guestUserId: sessionForMatch.guestUserId,
      matchCount: sessionForMatch.matchCount,
      seriesRecord: {
        hostWins: sessionForMatch.hostWins,
        guestWins: sessionForMatch.guestWins,
        ties: sessionForMatch.ties,
      },
    };
  }

  ws.send(JSON.stringify({
    type: "match_started",
    payload: startedPayload,
  }));

  log(`${username} joined match ${matchId}`, "ws");
}

async function getSeedVersionForQuestion(matchId: string, idx: number): Promise<number> {
  const question = await db
    .select({ seedVersion: matchQuestions.seedVersion })
    .from(matchQuestions)
    .where(and(
      eq(matchQuestions.matchId, matchId),
      eq(matchQuestions.idx, idx)
    ))
    .limit(1);
  
  return question.length > 0 && question[0].seedVersion ? question[0].seedVersion : 1;
}

function sanitizeMatchStateForClient(matchState: MatchState, seedVersion: number = 1): any {
  const currentQuestion = matchState.questions[matchState.currentQuestionIndex];
  const upcomingMaskedUrls = matchState.questions
    .slice(matchState.currentQuestionIndex + 1)
    .map((q, offset) => {
      const cardId = q.card?.id;
      if (!cardId) return null;
      return maskedPlayPath({
        scope: "match",
        sessionId: matchState.matchId,
        index: matchState.currentQuestionIndex + 1 + offset,
        cardId,
      });
    })
    .filter((url): url is string => typeof url === "string" && url.length > 0);
  
  return {
    matchId: matchState.matchId,
    lobbyId: matchState.lobbyId,
    status: matchState.status,
    currentQuestionIndex: matchState.currentQuestionIndex,
    totalQuestions: matchState.totalQuestions,
    gameSetId: matchState.gameSetId,
    upcomingMaskedUrls,
    currentQuestion: currentQuestion ? {
      card: {
        imageUrl: maskedPlayPath({
          scope: "match",
          sessionId: matchState.matchId,
          index: matchState.currentQuestionIndex,
          cardId: currentQuestion.card.id,
        }),
        imageRotation: currentQuestion.card.imageRotation ?? 0,
        gameSetId: currentQuestion.card.gameSetId,
        maskPlan: readWarmMaskPlan(currentQuestion.card.id),
      },
      options: currentQuestion.options,
      pointValue: currentQuestion.pointValue,
      seedVersion,
    } : null,
    participants: matchState.participants.map(p => ({
      userId: p.userId,
      username: p.username,
      score: p.score,
      correctAnswers: p.correctAnswers,
      hasAnsweredCurrent: p.hasAnsweredCurrent,
    })),
    winner: matchState.winner,
  };
}

// --- Rematch vote lifecycle ---
// Entry added: when match_end broadcasts with reason="completed" (normal finish only).
// Entry removed: on both-accept (migrates sockets to lobby), either-decline, timeout, or opponent disconnect.
// Map invariant: key is matchId; entry always has timeoutHandle, lobbyId, hostUserId, guestUserId.
// Votes are recorded per role (host/guest); a second vote by same user overwrites the first.
// Sockets remain in matchConnections until accept (migrated to lobbyConnections) or decline/timeout (deleted).
// Only normal completion initializes a window — disconnect_timeout, forfeit, no_ack do NOT.
// On socket close, handleDisconnectFromMatch checks rematchVotes before normal disconnect logic.
function initRematchWindow(matchId: string, lobbyId: string, hostUserId: string, guestUserId: string) {
  const timeoutHandle = setTimeout(() => {
    if (rematchVotes.has(matchId)) {
      broadcastToMatch(matchId, { type: "rematch_cancelled", payload: { matchId, reason: "timeout" } });
      rematchVotes.delete(matchId);
      matchConnections.delete(matchId);
    }
  }, 30000);
  rematchVotes.set(matchId, { timeoutHandle, lobbyId, hostUserId, guestUserId });
}

async function handleRematchVote(ws: WebSocket, payload: { matchId: string; vote: "accept" | "decline" }) {
  const { matchId, vote } = payload;
  const client = clients.get(ws);
  if (!client || !client.isAuthenticated) {
    ws.send(JSON.stringify({ type: "error", message: "Unauthorized" }));
    return;
  }
  const entry = rematchVotes.get(matchId);
  if (!entry) {
    ws.send(JSON.stringify({ type: "error", message: "Rematch window expired", code: "REMATCH_EXPIRED" }));
    return;
  }
  const { hostUserId, guestUserId, lobbyId } = entry;
  const isHost = client.userId === hostUserId;
  const isGuest = client.userId === guestUserId;
  if (!isHost && !isGuest) {
    ws.send(JSON.stringify({ type: "error", message: "You are not a participant in this match" }));
    return;
  }
  if (isHost) entry.hostVote = vote;
  else entry.guestVote = vote;

  broadcastToMatch(matchId, {
    type: "rematch_vote_update",
    payload: {
      matchId,
      hostVoted: entry.hostVote !== undefined,
      guestVoted: entry.guestVote !== undefined,
      hostVote: entry.hostVote,
      guestVote: entry.guestVote,
    },
  });

  if (entry.hostVote === "accept" && entry.guestVote === "accept") {
    clearTimeout(entry.timeoutHandle);
    await matchService.resetLobbyForRematch(lobbyId);
    broadcastToMatch(matchId, { type: "rematch_ready", payload: { matchId, lobbyId } });
    // Clean up match room — do NOT migrate sockets to lobby room.
    // Migrating causes the disconnect handler to call leaveLobby when the
    // client navigates away from match.tsx, which clears the guest from the lobby.
    // Instead, let each client reconnect via a fresh join_lobby from lobby.tsx.
    matchConnections.delete(matchId);
    rematchVotes.delete(matchId);
  } else if (entry.hostVote === "decline" || entry.guestVote === "decline") {
    clearTimeout(entry.timeoutHandle);
    broadcastToMatch(matchId, { type: "rematch_cancelled", payload: { matchId, reason: "declined" } });
    matchConnections.delete(matchId);
    rematchVotes.delete(matchId);
  }
}

// --- Persistent Battle Session helpers ---

async function enrichMatchEndForBattle(
  matchId: string,
  matchEnd: any,
  matchEndedNaturally: boolean
): Promise<any> {
  let sessionId = matchToSession.get(matchId);
  if (!sessionId) {
    const session = await battleSessionService.getActiveSessionForMatch(matchId);
    if (session) {
      sessionId = session.id;
      trackSessionMatch(session.id, matchId);
    }
  }
  if (!sessionId) {
    return matchEnd;
  }
  const session = await battleSessionService.getBattleSession(sessionId);
  if (!session || session.status !== BattleSessionStatus.ACTIVE) {
    return { ...matchEnd, sessionId, battleContinues: false };
  }
  if (matchEndedNaturally && matchEnd.result) {
    try {
      await battleSessionService.recordMatchResult(sessionId, matchEnd.result);
    } catch (err) {
      console.error(`[Battle] Failed to record match result for session ${sessionId}:`, err);
    }
  }
  const refreshed = await battleSessionService.getBattleSession(sessionId);
  return {
    ...matchEnd,
    sessionId,
    battleContinues: matchEndedNaturally,
    sequenceNumber: session.matchCount,
    seriesRecord: {
      hostUserId: session.hostUserId,
      guestUserId: session.guestUserId,
      hostWins: refreshed?.hostWins ?? session.hostWins,
      guestWins: refreshed?.guestWins ?? session.guestWins,
      ties: refreshed?.ties ?? session.ties,
    },
  };
}

async function endBattleAndNotify(
  sessionId: string,
  reason: string,
  endedByUserId: string | null
) {
  const before = await battleSessionService.getBattleSession(sessionId);
  if (!before || before.status !== BattleSessionStatus.ACTIVE) {
    untrackSession(sessionId);
    return;
  }
  const session = await battleSessionService.endBattleSession(sessionId, reason, endedByUserId);
  if (!session) return;
  const refreshed = await battleSessionService.getBattleSession(sessionId);
  const payload = {
    sessionId,
    reason,
    endedByUserId,
    seriesRecord: refreshed
      ? {
          hostUserId: refreshed.hostUserId,
          guestUserId: refreshed.guestUserId,
          hostWins: refreshed.hostWins,
          guestWins: refreshed.guestWins,
          ties: refreshed.ties,
        }
      : undefined,
  };
  sendToUser(session.hostUserId, { type: "battle_ended", payload });
  sendToUser(session.guestUserId, { type: "battle_ended", payload });
  untrackSession(sessionId);
}

async function handleBattleRematchRequest(ws: WebSocket, payload: { sessionId: string }) {
  const client = clients.get(ws);
  if (!client || !client.isAuthenticated || !client.userId) {
    ws.send(JSON.stringify({ type: "error", message: "Unauthorized" }));
    return;
  }
  const { sessionId } = payload;
  if (!sessionId) {
    ws.send(JSON.stringify({ type: "error", message: "Missing sessionId" }));
    return;
  }
  const session = await battleSessionService.getBattleSession(sessionId);
  if (!session) {
    ws.send(JSON.stringify({ type: "battle_ended", payload: { sessionId, reason: "NOT_FOUND" } }));
    return;
  }
  if (session.status !== BattleSessionStatus.ACTIVE) {
    sendToUser(client.userId, {
      type: "battle_ended",
      payload: { sessionId, reason: session.endReason || "ENDED", endedByUserId: session.endedByUserId || null },
    });
    return;
  }
  if (client.userId !== session.hostUserId && client.userId !== session.guestUserId) {
    ws.send(JSON.stringify({ type: "error", message: "Not a participant in this battle" }));
    return;
  }
  if (battleRematchStarting.has(sessionId)) {
    return;
  }
  let ready = battleRematchReady.get(sessionId);
  if (!ready) {
    ready = new Set();
    battleRematchReady.set(sessionId, ready);
  }
  ready.add(client.userId);
  const readyUserIds = Array.from(ready);

  sendToUser(session.hostUserId, {
    type: "battle_rematch_pending",
    payload: { sessionId, readyUserIds },
  });
  sendToUser(session.guestUserId, {
    type: "battle_rematch_pending",
    payload: { sessionId, readyUserIds },
  });

  if (ready.has(session.hostUserId) && ready.has(session.guestUserId)) {
    battleRematchStarting.add(sessionId);
    battleRematchReady.delete(sessionId);
    try {
      const result = await battleSessionService.startNextMatchInSession(sessionId);
      if ("error" in result) {
        log(`[Battle] startNextMatchInSession failed for ${sessionId}: ${result.error}`, "ws");
        await endBattleAndNotify(sessionId, "REMATCH_FAILED", null);
        return;
      }
      trackSessionMatch(sessionId, result.matchId);
      sendToUser(session.hostUserId, {
        type: "battle_next_match_started",
        payload: {
          sessionId,
          matchId: result.matchId,
          sequenceNumber: result.sequenceNumber,
          membershipSecret: result.hostSecret,
        },
      });
      sendToUser(session.guestUserId, {
        type: "battle_next_match_started",
        payload: {
          sessionId,
          matchId: result.matchId,
          sequenceNumber: result.sequenceNumber,
          membershipSecret: result.guestSecret,
        },
      });
    } finally {
      battleRematchStarting.delete(sessionId);
    }
  }
}

async function handleBattleLeave(ws: WebSocket, payload: { sessionId: string }) {
  const client = clients.get(ws);
  if (!client || !client.isAuthenticated || !client.userId) {
    ws.send(JSON.stringify({ type: "error", message: "Unauthorized" }));
    return;
  }
  const { sessionId } = payload;
  if (!sessionId) return;
  const session = await battleSessionService.getBattleSession(sessionId);
  if (!session) return;
  if (client.userId !== session.hostUserId && client.userId !== session.guestUserId) {
    return;
  }
  if (session.status !== BattleSessionStatus.ACTIVE) return;
  const reason = client.userId === session.hostUserId ? "HOST_LEFT" : "GUEST_LEFT";
  await endBattleAndNotify(sessionId, reason, client.userId);
}

async function handleDisconnectFromBattle(client: ClientConnection, sessionId: string) {
  const session = await battleSessionService.getBattleSession(sessionId);
  if (!session) return;
  if (session.status !== BattleSessionStatus.ACTIVE) {
    untrackSession(sessionId);
    return;
  }
  const reason = client.userId === session.hostUserId ? "HOST_DISCONNECTED" : "GUEST_DISCONNECTED";
  await endBattleAndNotify(sessionId, reason, client.userId);
}

async function handleLeaveMatch(ws: WebSocket, payload: { matchId: string }) {
  const { matchId } = payload;
  const client = clients.get(ws);
  if (!client) return;

  if (rematchVotes.has(matchId)) {
    const entry = rematchVotes.get(matchId)!;
    const isHost = client.userId === entry.hostUserId;
    const isGuest = client.userId === entry.guestUserId;
    if (isHost || isGuest) {
      if (isHost) entry.hostVote = "decline";
      else entry.guestVote = "decline";
      clearTimeout(entry.timeoutHandle);
      broadcastToMatch(matchId, { type: "rematch_cancelled", payload: { matchId, reason: "declined" } });
      matchConnections.delete(matchId);
      rematchVotes.delete(matchId);
    }
  } else {
    matchConnections.get(matchId)?.delete(ws);
  }
  if (client.matchId === matchId) client.matchId = undefined;
}

function broadcastToLobby(lobbyId: string, message: any) {
  const lobbyClients = lobbyConnections.get(lobbyId);
  if (!lobbyClients) return;
  
  const messageStr = JSON.stringify(message);
  Array.from(lobbyClients).forEach(client => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(messageStr);
    }
  });
}

function broadcastToMatch(matchId: string, message: any) {
  const matchClients = matchConnections.get(matchId);
  if (!matchClients) {
    log(`[BroadcastToMatch] No clients found for match ${matchId}, message type: ${message.type}`, "ws");
    return;
  }
  
  const messageStr = JSON.stringify(message);
  let sentCount = 0;
  let closedCount = 0;
  Array.from(matchClients).forEach(client => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(messageStr);
      sentCount++;
    } else {
      closedCount++;
    }
  });
  
  if (message.type === "answer_status" || message.type === "next_question") {
    log(`[BroadcastToMatch] ${message.type} to ${matchId}: sent=${sentCount}, closed=${closedCount}, total=${matchClients.size}`, "ws");
  }
}

async function handleJoinQueue(ws: WebSocket, payload: { userId: string; username: string; totalQuestions?: number; gameSetId?: string | null }) {
  const { userId, username, totalQuestions = 10, gameSetId = null } = payload;
  
  if (!userId) {
    ws.send(JSON.stringify({ type: "error", code: "NOT_AUTHENTICATED", message: "Authentication required to join queue" }));
    return;
  }
  
  const userValidation = await validateActiveUser(userId);
  if (!userValidation.valid) {
    log(`[JoinQueue] User ${userId} rejected: ${userValidation.reason}`, "ws");
    ws.send(JSON.stringify({ 
      type: "error", 
      code: userValidation.reason === "BANNED" ? "USER_BANNED" : "NOT_AUTHORIZED",
      message: userValidation.reason === "BANNED" 
        ? "Your account has been suspended" 
        : userValidation.reason === "NOT_FOUND"
        ? "User account not found"
        : "Your account is not active"
    }));
    return;
  }
  
  const existingClient = clients.get(ws);
  
  if (existingClient && existingClient.isAuthenticated && existingClient.userId !== userId) {
    ws.send(JSON.stringify({ type: "error", message: "Cannot change user identity mid-session" }));
    return;
  }
  
  const socketId = existingClient?.socketId || require('crypto').randomBytes(8).toString('hex');

  await ensureHeldSets();
  if (gameSetId && isHeldSet(gameSetId)) {
    ws.send(JSON.stringify({ type: "error", message: "Set not found" }));
    return;
  }
  
  clients.set(ws, { 
    userId, 
    username, 
    inQueue: true, 
    isAuthenticated: true,
    lastHeartbeat: Date.now(),
    socketId
  });
  userSockets.set(userId, ws);

  const result = await dbMatchmakingQueue.joinQueue(userId, username, ws, socketId, totalQuestions, gameSetId);
  
  ws.send(JSON.stringify({
    type: "queue_joined",
    payload: {
      position: result.position,
      ticketId: result.ticketId,
      queueSize: result.queueSize,
    },
  }));
  
  log(`${username} joined matchmaking queue (position: ${result.position}, ticket: ${result.ticketId.slice(0, 8)}...)`, "ws");
}

async function handleLeaveQueue(ws: WebSocket, payload: { userId: string }) {
  const { userId } = payload;
  
  const client = clients.get(ws);
  if (!client || client.userId !== userId) {
    ws.send(JSON.stringify({ type: "error", message: "Not authenticated or user mismatch" }));
    return;
  }
  
  client.inQueue = false;
  
  const socketId = client.socketId || require('crypto').randomBytes(8).toString('hex');
  await presenceService.setOnline(userId, socketId);
  
  const removed = await dbMatchmakingQueue.leaveQueue(userId);
  
  ws.send(JSON.stringify({
    type: "queue_left",
    payload: { success: removed },
  }));
  
  log(`User ${userId} left matchmaking queue`, "ws");
}

async function handleDisconnectFromLobby(ws: WebSocket, client: ClientConnection) {
  const { lobbyId, userId, username } = client;
  if (!lobbyId || !userId) return;
  
  const lobbyClients = lobbyConnections.get(lobbyId);
  lobbyClients?.delete(ws);
  
  const lobby = await matchService.getLobby(lobbyId);
  if (!lobby) return;
  
  if (lobby.hostId === userId) {
    // Host gets a grace period to reconnect instead of immediately closing
    broadcastToLobby(lobbyId, {
      type: "host_disconnected",
      payload: { userId, username, gracePeriodMs: LOBBY_DISCONNECT_GRACE_PERIOD },
    });
    log(`Host ${username} disconnected from lobby ${lobbyId}, starting ${LOBBY_DISCONNECT_GRACE_PERIOD / 1000}s grace period`, "ws");
    
    const timerKey = `${lobbyId}-${userId}`;
    if (lobbyDisconnectTimers.has(timerKey)) {
      clearTimeout(lobbyDisconnectTimers.get(timerKey)!);
    }
    
    const timer = setTimeout(async () => {
      lobbyDisconnectTimers.delete(timerKey);
      const currentLobby = await matchService.getLobby(lobbyId);
      if (!currentLobby) return;
      
      // Check if host reconnected by seeing if they have an active WS in the lobby
      const lobbyWsClients = lobbyConnections.get(lobbyId);
      let hostReconnected = false;
      if (lobbyWsClients) {
        Array.from(lobbyWsClients).some(client => {
          const info = clients.get(client);
          if (info?.userId === userId) {
            hostReconnected = true;
            return true;
          }
          return false;
        });
      }
      
      if (hostReconnected) {
        log(`[LobbyDisconnect] Host ${username} reconnected to lobby ${lobbyId}, skipping close`, "ws");
        return;
      }
      
      await matchService.leaveLobby(lobbyId, userId);
      broadcastToLobby(lobbyId, {
        type: "lobby_closed",
        payload: { reason: "Host disconnected" },
      });
      lobbyConnections.delete(lobbyId);
      log(`Host ${username} timed out from lobby ${lobbyId} after ${LOBBY_DISCONNECT_GRACE_PERIOD / 1000}s, lobby closed`, "ws");
    }, LOBBY_DISCONNECT_GRACE_PERIOD);
    
    lobbyDisconnectTimers.set(timerKey, timer);
  } else if (lobby.guestId === userId) {
    const updatedLobby = await matchService.leaveLobby(lobbyId, userId);
    if (updatedLobby) {
      broadcastToLobby(lobbyId, {
        type: "lobby_update",
        payload: updatedLobby,
      });
    }
    log(`Guest ${username} left lobby ${lobbyId}`, "ws");
  }
}

function cancelLobbyDisconnectTimer(lobbyId: string, userId: string): boolean {
  const timerKey = `${lobbyId}-${userId}`;
  const timer = lobbyDisconnectTimers.get(timerKey);
  if (timer) {
    clearTimeout(timer);
    lobbyDisconnectTimers.delete(timerKey);
    log(`[LobbyDisconnect] Cancelled grace timer for ${userId} in lobby ${lobbyId}`, "ws");
    return true;
  }
  return false;
}

async function handleDisconnectFromMatch(ws: WebSocket, client: ClientConnection) {
  const { matchId, userId, username } = client;
  if (!matchId || !userId) return;

  // If a rematch vote is open for this match, treat disconnect as decline
  const voteEntry = rematchVotes.get(matchId);
  if (voteEntry && (userId === voteEntry.hostUserId || userId === voteEntry.guestUserId)) {
    clearTimeout(voteEntry.timeoutHandle);
    broadcastToMatch(matchId, { type: "rematch_cancelled", payload: { matchId, reason: "opponent_left" } });
    matchConnections.delete(matchId);
    rematchVotes.delete(matchId);
    return;
  }

  const matchClients = matchConnections.get(matchId);
  matchClients?.delete(ws);

  await matchEngine.markDisconnected(matchId, userId);
  
  broadcastToMatch(matchId, {
    type: "participant_disconnected",
    payload: { userId, username },
  });
  log(`Player ${username} disconnected from match ${matchId}, starting ${DISCONNECT_GRACE_PERIOD / 1000}s grace period`, "ws");
  
  // Auto-submit wrong answer for disconnected player after timeout
  scheduleAutoSubmit(matchId, userId, username);
  
  const timerKey = `${matchId}-${userId}`;
  
  if (disconnectTimers.has(timerKey)) {
    clearTimeout(disconnectTimers.get(timerKey)!);
  }
  
  const timer = setTimeout(async () => {
    disconnectTimers.delete(timerKey);
    
    const match = await matchEngine.getMatchFromDb(matchId);
    if (!match) {
      log(`[DisconnectTimer] Match ${matchId} not found, skipping cancel`, "ws");
      return;
    }
    
    if (match.status !== MatchStatus.ACTIVE) {
      log(`[DisconnectTimer] Match ${matchId} is ${match.status}, not ACTIVE. Skipping cancel.`, "ws");
      return;
    }
    
    const participants = await matchEngine.getParticipants(matchId);
    const participant = participants.find(p => p.userId === userId);
    
    if (participant?.isConnected) {
      log(`[DisconnectTimer] Player ${username} reconnected to match ${matchId}, skipping cancel`, "ws");
      return;
    }
    
    const matchEnd = await matchEngine.cancelMatchForDisconnect(matchId, userId);

    if (matchEnd) {
      const enriched = await enrichMatchEndForBattle(matchId, matchEnd, false);
      broadcastToMatch(matchId, {
        type: "match_end",
        payload: enriched,
      });
      matchConnections.delete(matchId);
      if (enriched.sessionId) {
        await endBattleAndNotify(enriched.sessionId, "PLAYER_DISCONNECTED", userId);
      }
      log(`Player ${username} timed out from match ${matchId} after ${DISCONNECT_GRACE_PERIOD / 1000}s, match cancelled`, "ws");
    }
  }, DISCONNECT_GRACE_PERIOD);
  
  disconnectTimers.set(timerKey, timer);
}

function cancelDisconnectTimer(matchId: string, userId: string) {
  const timerKey = `${matchId}-${userId}`;
  const timer = disconnectTimers.get(timerKey);
  if (timer) {
    clearTimeout(timer);
    disconnectTimers.delete(timerKey);
    log(`[DisconnectTimer] Cancelled grace timer for ${userId} in match ${matchId}`, "ws");
  }
}

async function scheduleAutoSubmit(matchId: string, userId: string, username: string) {
  const timerKey = `${matchId}-${userId}`;
  
  if (autoSubmitTimers.has(timerKey)) {
    clearTimeout(autoSubmitTimers.get(timerKey)!);
  }
  
  const matchState = await matchEngine.buildMatchState(matchId);
  if (!matchState || matchState.status !== MatchStatus.ACTIVE) return;
  
  const participant = matchState.participants.find(p => p.userId === userId);
  if (!participant || participant.hasAnsweredCurrent) return;
  
  const currentIdx = matchState.currentQuestionIndex;
  log(`[AutoSubmit] Scheduling auto-submit for ${username} in match ${matchId} at idx=${currentIdx} in ${AUTO_SUBMIT_TIMEOUT / 1000}s`, "ws");
  
  const timer = setTimeout(async () => {
    autoSubmitTimers.delete(timerKey);
    
    try {
      const currentState = await matchEngine.buildMatchState(matchId);
      if (!currentState || currentState.status !== MatchStatus.ACTIVE) {
        log(`[AutoSubmit] Match ${matchId} no longer active, skipping auto-submit`, "ws");
        return;
      }
      
      if (currentState.currentQuestionIndex !== currentIdx) {
        log(`[AutoSubmit] Match ${matchId} already advanced past idx=${currentIdx}, skipping`, "ws");
        return;
      }
      
      const p = currentState.participants.find(p => p.userId === userId);
      if (p?.hasAnsweredCurrent) {
        log(`[AutoSubmit] Player ${username} already answered idx=${currentIdx}, skipping`, "ws");
        return;
      }
      
      // Check if player reconnected
      const participants = await matchEngine.getParticipants(matchId);
      const dbParticipant = participants.find(pp => pp.userId === userId);
      if (dbParticipant?.isConnected) {
        log(`[AutoSubmit] Player ${username} reconnected to match ${matchId}, skipping auto-submit`, "ws");
        return;
      }
      
      log(`[AutoSubmit] Auto-submitting wrong answer for ${username} in match ${matchId} at idx=${currentIdx}`, "ws");
      
      const result = await matchEngine.submitAnswer(matchId, userId, currentIdx, "__auto_timeout__", `auto_submit_${matchId}_${currentIdx}`);
      
      if (result.status === "REJECTED") {
        log(`[AutoSubmit] Auto-submit rejected for ${username}: ${result.reason}`, "ws");
        return;
      }
      
      // Broadcast answer status
      if (result.answerStatus) {
        broadcastToMatch(matchId, {
          type: "answer_status",
          payload: {
            matchId,
            idx: currentIdx,
            answeredCount: result.answerStatus.answeredCount,
            required: result.answerStatus.required,
          },
        });
      }
      
      // Broadcast participant_answered
      const updatedState = await matchEngine.buildMatchState(matchId);
      if (updatedState) {
        broadcastToMatch(matchId, {
          type: "participant_answered",
          payload: {
            matchId,
            userId,
            questionIndex: currentIdx,
            idx: currentIdx,
            autoSubmitted: true,
            participants: updatedState.participants.map(p => ({
              userId: p.userId,
              username: p.username,
              score: p.score,
              correctAnswers: p.correctAnswers,
              hasAnsweredCurrent: p.hasAnsweredCurrent,
            })),
          },
        });
      }
      
      // Handle advance if both answered
      if (result.advance) {
        if (result.advance.finished) {
          const allParticipants = await matchEngine.getParticipants(matchId);
          const match = await matchEngine.getMatchFromDb(matchId);
          const totalQuestions = match?.totalQuestions || 10;
          
          const matchEnd = await matchEngine.completeMatchFinish(matchId, allParticipants, totalQuestions);
          
          if (matchEnd) {
            for (const mp of matchEnd.participants) {
              try {
                await streakService.processMatchCompletion(mp.userId, matchId);
              } catch (e) {
                console.error("Failed to process streak:", e);
              }
            }
            const enriched = await enrichMatchEndForBattle(matchId, matchEnd, true);
            broadcastToMatch(matchId, { type: "match_end", payload: enriched });
            if (enriched.sessionId && enriched.battleContinues) {
              battleRematchReady.set(enriched.sessionId, new Set());
            } else if (matchEnd.reason === "completed") {
              const hostPart = allParticipants.find(p => p.role === "HOST");
              const guestPart = allParticipants.find(p => p.role === "GUEST");
              if (hostPart && guestPart) {
                initRematchWindow(matchId, matchEnd.lobbyId, hostPart.userId, guestPart.userId);
              }
            }
          }
        } else if (result.advance.nextQuestion) {
          const advancedState = await matchEngine.buildMatchState(matchId);
          if (advancedState) {
            const newIdx = result.advance.newIndex;
            const seedVer = await getSeedVersionForQuestion(matchId, newIdx);
            const clientMatchState = sanitizeMatchStateForClient(advancedState, seedVer);
            
            broadcastToMatch(matchId, {
              type: "next_question",
              payload: {
                ...clientMatchState,
                answerStatus: { idx: newIdx, answeredCount: 0, required: 2 },
              },
            });
            
            // Schedule another auto-submit for the next question if still disconnected
            scheduleAutoSubmit(matchId, userId, username);
          }
        }
      }
    } catch (error) {
      console.error(`[AutoSubmit] Error auto-submitting for ${username} in match ${matchId}:`, error);
    }
  }, AUTO_SUBMIT_TIMEOUT);
  
  autoSubmitTimers.set(timerKey, timer);
}

function cancelAutoSubmit(matchId: string, userId: string) {
  const timerKey = `${matchId}-${userId}`;
  const timer = autoSubmitTimers.get(timerKey);
  if (timer) {
    clearTimeout(timer);
    autoSubmitTimers.delete(timerKey);
    log(`[AutoSubmit] Cancelled auto-submit timer for ${userId} in match ${matchId}`, "ws");
  }
}
