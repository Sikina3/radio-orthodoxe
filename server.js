const { createServer } = require("http");
const { parse } = require("url");
const next = require("next");
const { Server } = require("socket.io");

const dev = process.env.NODE_ENV !== "production";
const app = next({ dev, webpack: true, turbopack: false });
const handle = app.getRequestHandler();

app.prepare().then(() => {
  const server = createServer((req, res) => {
    const parsedUrl = parse(req.url, true);
    handle(req, res, parsedUrl);
  });

  const io = new Server(server, {
    cors: {
      origin: "*",
    },
  });

  let isLive = false;
  let connectedUsers = 0;
  let adminSocketId = null;
  let currentShowTitle = "RTO";
  let schedule = [
    { time: "08:00", title: "Matines & Prières du Matin", host: "Père Seraphim" },
  ];

  // --- Prise de Parole ---
  let pendingRequests = []; // [{ socketId, name }]
  let activeSpeaker = null; // { socketId, name }

  io.on("connection", (socket) => {
    connectedUsers++;
    console.log("Client connected:", socket.id, "Total:", connectedUsers);

    // Envoyer toutes les infos initiales
    io.emit("user-count", connectedUsers);
    socket.emit("live-status", isLive);
    socket.emit("current-show", currentShowTitle);
    socket.emit("update-schedule", schedule);

    // Notifier l'orateur actif à tout nouveau connecté (pour le player)
    if (activeSpeaker) {
      socket.emit("speaker-on-air", { name: activeSpeaker.name, socketId: activeSpeaker.socketId });
    }

    // ---- Diffusion Admin ----
    socket.on("audio-data", (data) => {
      // A late packet must not restart a stopped broadcast or mix two studios.
      if (!isLive || socket.id !== adminSocketId) return;
      relayAudio("audio-stream", data);
    });

    const relayAudio = (event, data) => {
      if (!Buffer.isBuffer(data) || !data.length || data.length > 32768 || data.length % 2) return;
      for (const recipient of io.sockets.sockets.values()) {
        if (recipient.id === socket.id) continue;
        // Preserve normal/polling delivery, cap a slow client's audio backlog.
        if (recipient.conn.writeBuffer.length < 48) recipient.emit(event, data);
      }
    };

    socket.on("start-stream", (title, acknowledge) => {
      if (isLive && adminSocketId !== socket.id) {
        if (typeof acknowledge === "function") acknowledge({ ok: false, error: "Un autre studio diffuse déjà." });
        return;
      }
      isLive = true;
      adminSocketId = socket.id;
      currentShowTitle = typeof title === "string" && title.trim() ? title.slice(0, 200) : "RTO";
      io.emit("live-status", true);
      io.emit("current-show", currentShowTitle);
      // Envoyer les demandes en attente à l'admin qui vient de se connecter
      socket.emit("pending-requests-update", pendingRequests);
      if (activeSpeaker) {
        socket.emit("speaker-on-air", { name: activeSpeaker.name, socketId: activeSpeaker.socketId });
      }
      if (typeof acknowledge === "function") acknowledge({ ok: true });
    });

    socket.on("stop-stream", () => {
      if (socket.id !== adminSocketId) return;
      isLive = false;
      adminSocketId = null;
      currentShowTitle = "RTO";
      io.emit("live-status", false);
      io.emit("current-show", currentShowTitle);
      // Terminer la session de l'orateur actif si présent
      if (activeSpeaker) {
        io.to(activeSpeaker.socketId).emit("speak-session-ended");
        activeSpeaker = null;
        io.emit("speaker-off-air");
      }
      // Vider les demandes en attente
      pendingRequests = [];
    });

    socket.on("update-schedule", (newSchedule) => {
      schedule = newSchedule;
      io.emit("update-schedule", schedule);
    });

    socket.on("send-chat-message", (msg) => {
      socket.broadcast.emit("chat-message", msg);
    });

    // ---- Prise de Parole — Côté Auditeur ----

    socket.on("request-to-speak", ({ name }) => {
      if (!isLive) return; // Pas de direct

      // Ne pas autoriser si quelqu'un parle déjà
      if (activeSpeaker) {
        socket.emit("speak-request-status", "busy");
        return;
      }
      // Éviter les doublons
      if (pendingRequests.find((r) => r.socketId === socket.id)) {
        socket.emit("speak-request-status", "pending");
        return;
      }

      const request = { socketId: socket.id, name };
      pendingRequests.push(request);
      socket.emit("speak-request-status", "pending");

      // Notifier l'admin
      if (adminSocketId) {
        io.to(adminSocketId).emit("pending-requests-update", pendingRequests);
      }
      console.log(`[Parole] Demande de ${name} (${socket.id})`);
    });

    socket.on("cancel-speak-request", () => {
      pendingRequests = pendingRequests.filter((r) => r.socketId !== socket.id);
      if (adminSocketId) {
        io.to(adminSocketId).emit("pending-requests-update", pendingRequests);
      }
    });

    // ---- Prise de Parole — Côté Admin ----

    socket.on("accept-speak-request", ({ socketId }) => {
      const request = pendingRequests.find((r) => r.socketId === socketId);
      if (!request) return;

      pendingRequests = pendingRequests.filter((r) => r.socketId !== socketId);
      activeSpeaker = request;

      io.to(socketId).emit("speak-request-accepted");
      io.emit("speaker-on-air", { name: request.name, socketId });

      if (adminSocketId) {
        io.to(adminSocketId).emit("pending-requests-update", pendingRequests);
      }
      console.log(`[Parole] ${request.name} accepté en antenne`);
    });

    socket.on("reject-speak-request", ({ socketId }) => {
      const request = pendingRequests.find((r) => r.socketId === socketId);
      pendingRequests = pendingRequests.filter((r) => r.socketId !== socketId);
      io.to(socketId).emit("speak-request-rejected");
      if (adminSocketId) {
        io.to(adminSocketId).emit("pending-requests-update", pendingRequests);
      }
      if (request) console.log(`[Parole] ${request.name} refusé`);
    });

    socket.on("end-speak-session", () => {
      if (activeSpeaker) {
        console.log(`[Parole] Session terminée par l'admin pour ${activeSpeaker.name}`);
        io.to(activeSpeaker.socketId).emit("speak-session-ended");
        activeSpeaker = null;
        io.emit("speaker-off-air");
      }
    });

    // Auditeur raccroche lui-même
    socket.on("listener-hang-up", () => {
      if (activeSpeaker && activeSpeaker.socketId === socket.id) {
        const name = activeSpeaker.name;
        activeSpeaker = null;
        io.emit("speaker-off-air");
        console.log(`[Parole] ${name} a raccroché`);
      }
    });

    // Audio de l'auditeur en parole → diffusé à TOUS (admin inclus, sauf l'émetteur)
    socket.on("listener-audio", (data) => {
      if (isLive && activeSpeaker && socket.id === activeSpeaker.socketId) {
        relayAudio("listener-audio-stream", data);
      }
    });

    socket.on("disconnect", () => {
      connectedUsers--;
      io.emit("user-count", connectedUsers);

      if (socket.id === adminSocketId) {
        isLive = false;
        adminSocketId = null;
        currentShowTitle = "RTO";
        io.emit("live-status", false);
        io.emit("current-show", currentShowTitle);
        // Terminer la session orateur
        if (activeSpeaker) {
          io.to(activeSpeaker.socketId).emit("speak-session-ended");
          activeSpeaker = null;
          io.emit("speaker-off-air");
        }
        pendingRequests = [];
      }

      // Orateur actif se déconnecte
      if (activeSpeaker && socket.id === activeSpeaker.socketId) {
        console.log(`[Parole] Orateur ${activeSpeaker.name} déconnecté`);
        activeSpeaker = null;
        io.emit("speaker-off-air");
      }

      // Supprimer des demandes en attente
      const wasPending = pendingRequests.some((r) => r.socketId === socket.id);
      pendingRequests = pendingRequests.filter((r) => r.socketId !== socket.id);
      if (wasPending && adminSocketId) {
        io.to(adminSocketId).emit("pending-requests-update", pendingRequests);
      }
    });
  });

  const PORT = process.env.PORT || 3000;
  server.listen(PORT, (err) => {
    if (err) throw err;
    console.log(`> Ready on http://localhost:${PORT}`);
  });
});
