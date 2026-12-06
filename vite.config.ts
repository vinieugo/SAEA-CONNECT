import type { IncomingMessage, ServerResponse } from 'node:http';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { defineConfig, type Connect, type Plugin } from 'vite';

interface SseClient {
  clientId: string;
  res: ServerResponse;
}

function lanSignalingPlugin(): Plugin {
  const rooms = new Map<string, Set<SseClient>>();

  const attachLanMiddleware = (middlewares: Connect.Server) => {
    middlewares.use('/__saea_lan_signal', (req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? '/', 'http://localhost');

      if (req.method === 'GET') {
        if (url.searchParams.get('probe') === '1') {
          res.writeHead(204, {
            'X-SAEA-LAN-Signal': '1',
            'Cache-Control': 'no-store',
          });
          res.end();
          return;
        }

        const room = url.searchParams.get('room')?.trim() || 'portal-principal';
        const clientId = url.searchParams.get('clientId')?.trim() || '';

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-SAEA-LAN-Signal': '1',
        });
        res.write(': connected\n\n');

        let roomClients = rooms.get(room);
        if (!roomClients) {
          roomClients = new Set<SseClient>();
          rooms.set(room, roomClients);
        }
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
              !parsed.room.trim() ||
              typeof parsed.fromId !== 'string' ||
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
