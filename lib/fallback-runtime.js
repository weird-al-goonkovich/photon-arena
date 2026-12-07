"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { EventEmitter } = require("events");

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon"
};

// Client-side Socket.IO-compatible browser script served at /socket.io/socket.io.js
const CLIENT_IO_SCRIPT = `
(function (global) {
  "use strict";
  function createSocket() {
    const handlers = {};
    const acks = {};
    let nextAckId = 1;
    let ws = null;
    let queue = [];
    let closedByUser = false;

    const sock = {
      id: null,
      connected: false,
      on(event, fn) {
        if (!handlers[event]) handlers[event] = [];
        handlers[event].push(fn);
        return sock;
      },
      off(event, fn) {
        if (!handlers[event]) return sock;
        if (!fn) delete handlers[event];
        else handlers[event] = handlers[event].filter((h) => h !== fn);
        return sock;
      },
      emit(event, data, cb) {
        let payload = data;
        let ackFn = cb;
        if (typeof data === "function") {
          ackFn = data;
          payload = undefined;
        }
        let ackId = null;
        if (typeof ackFn === "function") {
          ackId = nextAckId++;
          acks[ackId] = ackFn;
        }
        const msg = JSON.stringify({ t: "e", e: event, d: payload, a: ackId });
        if (sock.connected && ws && ws.readyState === 1) {
          ws.send(msg);
        } else {
          queue.push(msg);
        }
        return sock;
      }
    };

    function fire(event, arg) {
      const list = handlers[event];
      if (!list) return;
      for (let i = 0; i < list.length; i++) {
        try {
          list[i](arg);
        } catch (err) {
          console.error("[SocketClient] Handler error:", err);
        }
      }
    }

    function connect() {
      const proto = location.protocol === "https:" ? "wss://" : "ws://";
      ws = new WebSocket(proto + location.host + "/socket.io/?EIO=4&transport=websocket");

      ws.onopen = function () {};

      ws.onmessage = function (ev) {
        let pkt = null;
        try {
          pkt = JSON.parse(ev.data);
        } catch (_) {
          return;
        }
        if (pkt.t === "open") {
          sock.id = pkt.sid;
          sock.connected = true;
          while (queue.length > 0 && ws.readyState === 1) {
            ws.send(queue.shift());
          }
          fire("connect");
        } else if (pkt.t === "e") {
          fire(pkt.e, pkt.d);
        } else if (pkt.t === "a" && pkt.a && acks[pkt.a]) {
          const fn = acks[pkt.a];
          delete acks[pkt.a];
          fn(pkt.d);
        }
      };

      ws.onclose = function () {
        const wasConnected = sock.connected;
        sock.connected = false;
        if (wasConnected) fire("disconnect");
        if (!closedByUser) {
          setTimeout(connect, 900);
        }
      };

      ws.onerror = function () {};
    }

    connect();
    return sock;
  }

  global.io = function () {
    return createSocket();
  };
})(window);
`;

// Minimal Express-compatible HTTP router
function createFallbackExpressApp() {
  const routes = { GET: new Map(), POST: new Map() };
  const staticDirs = [];

  function app(req, res) {
    // Enable CORS headers on every response
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const parsedUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const pathname = decodeURIComponent(parsedUrl.pathname);

    // Serve client Socket.IO shim
    if (pathname === "/socket.io/socket.io.js") {
      res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": "no-cache"
      });
      res.end(CLIENT_IO_SCRIPT);
      return;
    }

    // Add Express-compatible helper methods to res
    res.status = function (code) {
      res.statusCode = code;
      return res;
    };
    res.json = function (obj) {
      if (!res.headersSent) {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
      }
      res.end(JSON.stringify(obj));
    };
    res.sendFile = function (filePath) {
      fs.readFile(filePath, (err, data) => {
        if (err) {
          res.writeHead(404, { "Content-Type": "text/plain" });
          res.end("Not Found");
          return;
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, {
          "Content-Type": MIME_TYPES[ext] || "application/octet-stream"
        });
        res.end(data);
      });
    };

    const methodMap = routes[req.method];
    if (methodMap && methodMap.has(pathname)) {
      methodMap.get(pathname)(req, res);
      return;
    }

    // Check static directories
    for (const dir of staticDirs) {
      const relPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      const candidate = path.join(dir, relPath);
      if (candidate.startsWith(dir) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        res.sendFile(candidate);
        return;
      }
    }

    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not Found");
  }

  app.use = function (arg) {
    if (typeof arg === "string" && fs.existsSync(arg)) {
      staticDirs.push(arg);
    }
    return app;
  };
  app.get = function (routePath, handler) {
    routes.GET.set(routePath, handler);
    return app;
  };
  app.post = function (routePath, handler) {
    routes.POST.set(routePath, handler);
    return app;
  };

  return app;
}

createFallbackExpressApp.static = function (dirPath) {
  return dirPath;
};
createFallbackExpressApp.json = function () {
  return function () {};
};

// RFC 6455 Frame Encoder & Decoder + Socket.IO Server API
function encodeWsTextFrame(str) {
  const payload = Buffer.from(str, "utf8");
  const len = payload.length;
  let header = null;

  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81; // FIN + text frame
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  return Buffer.concat([header, payload]);
}

class FallbackSocket extends EventEmitter {
  constructor(serverIo, rawSocket) {
    super();
    this.io = serverIo;
    this.raw = rawSocket;
    this.id = "s_" + crypto.randomBytes(8).toString("hex");
    this.rooms = new Set([this.id]);
    this.connected = true;
    this._buffer = Buffer.alloc(0);

    rawSocket.on("data", (chunk) => this._onData(chunk));
    rawSocket.on("close", () => this._onClose());
    rawSocket.on("end", () => this._onClose());
    rawSocket.on("error", () => this._onClose());
  }

  join(roomName) {
    this.rooms.add(roomName);
    this.io._addSocketToRoom(roomName, this);
  }

  leave(roomName) {
    this.rooms.delete(roomName);
    this.io._removeSocketFromRoom(roomName, this);
  }

  _sendRawJson(obj) {
    if (!this.connected || this.raw.destroyed) return;
    try {
      this.raw.write(encodeWsTextFrame(JSON.stringify(obj)));
    } catch (_) {}
  }

  emitEvent(event, data) {
    this._sendRawJson({ t: "e", e: event, d: data });
  }

  _onData(chunk) {
    this._buffer = Buffer.concat([this._buffer, chunk]);

    while (this._buffer.length >= 2) {
      const firstByte = this._buffer[0];
      const secondByte = this._buffer[1];
      const opcode = firstByte & 0x0f;
      const isMasked = (secondByte & 0x80) !== 0;
      let payloadLen = secondByte & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this._buffer.length < 4) return;
        payloadLen = this._buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this._buffer.length < 10) return;
        payloadLen = Number(this._buffer.readBigUInt64BE(2));
        offset = 10;
      }

      const maskLen = isMasked ? 4 : 0;
      if (this._buffer.length < offset + maskLen + payloadLen) return;

      const maskKey = isMasked ? this._buffer.subarray(offset, offset + 4) : null;
      offset += maskLen;

      const dataBuf = Buffer.from(this._buffer.subarray(offset, offset + payloadLen));
      this._buffer = this._buffer.subarray(offset + payloadLen);

      if (opcode === 0x08) {
        // Close frame
        this._onClose();
        return;
      }

      if (opcode === 0x09) {
        // Ping -> Pong
        if (!this.raw.destroyed) {
          const pong = Buffer.from([0x8a, 0x00]);
          this.raw.write(pong);
        }
        continue;
      }

      if (opcode === 0x01) {
        if (isMasked && maskKey) {
          for (let i = 0; i < dataBuf.length; i++) {
            dataBuf[i] ^= maskKey[i & 3];
          }
        }
        const text = dataBuf.toString("utf8");
        this._handleJsonMessage(text);
      }
    }
  }

  _handleJsonMessage(text) {
    let pkt = null;
    try {
      pkt = JSON.parse(text);
    } catch (_) {
      return;
    }
    if (pkt && pkt.t === "e" && pkt.e) {
      const ackId = pkt.a;
      const ackCallback = ackId
        ? (resData) => {
            this._sendRawJson({ t: "a", a: ackId, d: resData });
          }
        : undefined;
      super.emit(pkt.e, pkt.d, ackCallback);
    }
  }

  _onClose() {
    if (!this.connected) return;
    this.connected = false;
    this.io._unregisterSocket(this);
    try {
      this.raw.destroy();
    } catch (_) {}
    super.emit("disconnect");
  }
}

class FallbackSocketIOServer extends EventEmitter {
  constructor(httpServer) {
    super();
    this.sockets = {
      sockets: new Map()
    };
    this.roomMap = new Map();

    httpServer.on("upgrade", (req, socket) => {
      const key = req.headers["sec-websocket-key"];
      if (!key) {
        socket.destroy();
        return;
      }
      const accept = crypto
        .createHash("sha1")
        .update(key + WS_GUID)
        .digest("base64");

      const headers = [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "\r\n"
      ];
      socket.setNoDelay(true);
      socket.write(headers.join("\r\n"));

      const clientSock = new FallbackSocket(this, socket);
      this.sockets.sockets.set(clientSock.id, clientSock);
      this._addSocketToRoom(clientSock.id, clientSock);

      clientSock._sendRawJson({ t: "open", sid: clientSock.id });
      this.emit("connection", clientSock);
    });
  }

  _addSocketToRoom(roomName, sock) {
    if (!this.roomMap.has(roomName)) {
      this.roomMap.set(roomName, new Set());
    }
    this.roomMap.get(roomName).add(sock);
  }

  _removeSocketFromRoom(roomName, sock) {
    const set = this.roomMap.get(roomName);
    if (!set) return;
    set.delete(sock);
    if (set.size === 0) {
      this.roomMap.delete(roomName);
    }
  }

  _unregisterSocket(sock) {
    this.sockets.sockets.delete(sock.id);
    for (const r of sock.rooms) {
      this._removeSocketFromRoom(r, sock);
    }
  }

  to(roomName) {
    const emitFn = (event, data) => {
      const set = this.roomMap.get(roomName);
      if (!set) return;
      const frame = encodeWsTextFrame(JSON.stringify({ t: "e", e: event, d: data }));
      for (const s of set) {
        if (s.connected && !s.raw.destroyed) {
          try {
            s.raw.write(frame);
          } catch (_) {}
        }
      }
    };
    return {
      emit: emitFn,
      volatile: {
        emit: emitFn
      }
    };
  }
}

module.exports = {
  createFallbackExpressApp,
  FallbackSocketIOServer
};
