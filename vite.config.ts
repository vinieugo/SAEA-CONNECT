import type { IncomingMessage, ServerResponse } from 'node:http';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { defineConfig, type Connect, type Plugin } from 'vite';

interface SseClient {
  clientId: string;
  res: ServerResponse;
}

const VALID_LAN_ID_RE = /^[a-zA-Z0-9_-]{1,96}$/;
const MAX_LAN_ROOMS = 50;
const MAX_CLIENTS_PER_ROOM = 30;

function isSameLanOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (!origin || !host) {
    return true;
  }
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function lanSignalingPlugin(): Plugin {
  const rooms = new Map<string, Set<SseClient>>();

  const attachLanMiddleware = (middlewares: Connect.Server) => {
    middlewares.use('/__saea_lan_signal', (req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? '/', 'http://localhost');

      if (!isSameLanOrigin(req)) {
        res.statusCode = 403;
        res.end();
        return;
      }

      if (req.method === 'GET') {
        if (url.searchParams.get('probe') === '1') {
          res.writeHead(204, {
            'X-SAEA-LAN-Signal': '1',
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'no-store',
          });
          res.end();
          return;
        }

        const room = url.searchParams.get('room')?.trim() || 'portal-principal';
        const clientId = url.searchParams.get('clientId')?.trim() || '';
        if (!VALID_LAN_ID_RE.test(room) || !VALID_LAN_ID_RE.test(clientId)) {
          res.statusCode = 400;
          res.end();
          return;
        }

        let roomClients = rooms.get(room);
        if (!roomClients) {
          if (rooms.size >= MAX_LAN_ROOMS) {
            res.statusCode = 503;
            res.end();
            return;
          }
          roomClients = new Set<SseClient>();
          rooms.set(room, roomClients);
        }
        if (roomClients.size >= MAX_CLIENTS_PER_ROOM) {
          res.statusCode = 429;
          res.end();
          return;
        }

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'X-Content-Type-Options': 'nosniff',
          Connection: 'keep-alive',
          'X-SAEA-LAN-Signal': '1',
        });
        res.write(': connected\n\n');

        const entry: SseClient = { clientId, res };
        roomClients.add(entry);

        const pingTimer = setInterval(() => {
          if (!res.writableEnded) {
            res.write(': ping\n\n');
          }
        }, 20_000);

        req.on('close', () => {
          clearInterval(pingTimer);
          roomClients?.delete(entry);
          if (roomClients && roomClients.size === 0) {
            rooms.delete(room);
          }
        });
        return;
      }

      if (req.method === 'POST') {
        const contentType = req.headers['content-type'] ?? '';
        if (!contentType.toLowerCase().includes('application/json')) {
          res.statusCode = 415;
          res.end();
          return;
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;
        let aborted = false;

        req.on('data', (chunk: Buffer) => {
          if (aborted) {
            return;
          }
          totalBytes += chunk.length;
          if (totalBytes > 65_536) {
            aborted = true;
            res.statusCode = 413;
            res.end();
            return;
          }
          chunks.push(chunk);
        });

        req.on('end', () => {
          if (aborted) {
            return;
          }
          try {
            const raw = Buffer.concat(chunks).toString('utf8');
            const parsed = JSON.parse(raw) as {
              room?: unknown;
              fromId?: unknown;
              payload?: unknown;
            };
            if (
              typeof parsed.room !== 'string' ||
              !VALID_LAN_ID_RE.test(parsed.room.trim()) ||
              typeof parsed.fromId !== 'string' ||
              !VALID_LAN_ID_RE.test(parsed.fromId.trim()) ||
              !parsed.payload ||
              typeof parsed.payload !== 'object'
            ) {
              res.statusCode = 400;
              res.end();
              return;
            }

            const targets = rooms.get(parsed.room.trim());
            if (targets && targets.size > 0) {
              const serialized = `data: ${JSON.stringify(parsed.payload)}\n\n`;
              for (const client of targets) {
                if (client.clientId !== parsed.fromId && !client.res.writableEnded) {
                  client.res.write(serialized);
                }
              }
            }

            res.statusCode = 204;
            res.end();
          } catch {
            res.statusCode = 400;
            res.end();
          }
        });
        return;
      }

      res.statusCode = 405;
      res.end();
    });
  };

  return {
    name: 'saea-lan-signaling',
    configureServer(server) {
      attachLanMiddleware(server.middlewares);
    },
    configurePreviewServer(server) {
      attachLanMiddleware(server.middlewares);
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [
    lanSignalingPlugin(),
    ...(mode === 'https' ? [basicSsl()] : []),
  ],
  build: {
    outDir: 'dist',
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          livekit: ['livekit-client'],
        },
      },
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: false,
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
  },
}));
