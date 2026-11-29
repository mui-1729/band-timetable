import { DurableObject } from "cloudflare:workers";

export { default } from "./worker.js";

export class TimetableRoom extends DurableObject {
  fetch() {
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(socket) {
    socket.close(1008, "Updates are sent over HTTP");
  }

  webSocketClose(socket, code) {
    if (code !== 1006 && socket.readyState !== WebSocket.CLOSED) socket.close();
  }

  publish(snapshot) {
    const message = JSON.stringify(snapshot);
    for (const socket of this.ctx.getWebSockets()) {
      if (socket.readyState !== WebSocket.OPEN) continue;
      try {
        socket.send(message);
      } catch {
        // A socket can close while a saved change is being broadcast.
      }
    }
  }
}
