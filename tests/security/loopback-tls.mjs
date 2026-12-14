import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request as upstreamRequest } from 'node:http';
import { createServer, request as tlsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Only the HTTPS-configured production header test uses this. TLS is
// terminated locally, like a proxy; the certificate is trusted by this client
// alone. Neither this wrapper nor the mock app redirects to external services.
export async function loopbackTlsRequest(app, path, headers) {
  const upstream = new URL(app.appOrigin);
  assert.equal(upstream.href, 'http://localhost:3039/');
  assert.ok(path.startsWith('/') && new URL(path, upstream).origin === upstream.origin);

  const temp = mkdtempSync(join(tmpdir(), 'readline-test-tls-'));
  let proxy;
  try {
    const keyFile = join(temp, 'test.key');
    const certFile = join(temp, 'test.crt');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-keyout', keyFile, '-out', certFile],
    { stdio: 'ignore' });
    const cert = readFileSync(certFile);
    proxy = createServer({ key: readFileSync(keyFile), cert }, (incoming, outgoing) => {
      if (incoming.method !== 'GET' || incoming.url !== path) {
        outgoing.writeHead(400).end();
        return;
      }
      const forwarded = upstreamRequest({ host: '127.0.0.1', port: Number(upstream.port), path,
        headers: { cookie: incoming.headers.cookie ?? '', host: upstream.host, 'x-forwarded-proto': 'https' },
        timeout: 6000 }, (response) => {
        outgoing.writeHead(response.statusCode, response.headers);
        response.pipe(outgoing);
      });
      forwarded.on('timeout', () => forwarded.destroy());
      forwarded.on('error', () => outgoing.destroy());
      forwarded.end();
    });
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    return await new Promise((resolve, reject) => {
      const client = tlsRequest({ host: '127.0.0.1', servername: 'localhost', port: proxy.address().port,
        ca: cert, path, headers, agent: false, timeout: 8000 }, (response) => {
        if (!response.socket.authorized) {
          response.resume();
          return reject(new Error('Expected a verified local TLS connection.'));
        }
        const body = [];
        response.on('error', reject);
        response.on('data', (chunk) => body.push(chunk));
        response.on('end', () => {
          const headers = new Headers();
          for (let i = 0; i < response.rawHeaders.length; i += 2) {
            headers.append(response.rawHeaders[i], response.rawHeaders[i + 1]);
          }
          resolve(new Response(Buffer.concat(body), { status: response.statusCode, headers }));
        });
      });
      client.on('timeout', () => client.destroy(new Error('Local TLS request timed out.')));
      client.on('error', reject);
      client.end();
    });
  } finally {
    if (proxy?.listening) {
      proxy.closeAllConnections();
      await new Promise((resolve) => proxy.close(resolve));
    }
    rmSync(temp, { recursive: true, force: true });
  }
}
