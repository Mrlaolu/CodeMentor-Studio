import { mkdirSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { learningAckHeader, learningRecordId, learningUploadPath, validLearningBatch } from '../shared/learning-upload';
import { exportTraining } from './learning-export';

const maxBytes = 64 * 1024;

function json(response: ServerResponse, status: number, body: object) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

async function receive(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxBytes) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size).toString('utf8');
}

export function createLearningServer(file: string) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS learning_records (
      operator_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      record_id TEXT NOT NULL,
      captured_at TEXT NOT NULL,
      received_at TEXT NOT NULL,
      payload TEXT NOT NULL,
      PRIMARY KEY (operator_id, kind, record_id)
    ) STRICT;`);
  const insert = db.prepare(`INSERT INTO learning_records VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (operator_id, kind, record_id) DO NOTHING`);
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 8_000, connectionsCheckingInterval: 5_000 }, (request, response) => {
    void handle(request, response).catch(() => {
      if (!response.headersSent) json(response, 503, { error: 'Temporarily unavailable' });
      else response.destroy();
    });
  });
  server.maxConnections = 128;
  server.on('close', () => db.close());
  return server;

  async function handle(request: IncomingMessage, response: ServerResponse) {
    if (request.method === 'GET' && request.url === '/healthz') return json(response, 200, { service: 'codementor-learning', version: 1 });
    if (request.method !== 'POST' || request.url !== learningUploadPath) return json(response, 404, { error: 'Not found' });
    if (request.headers.origin || request.headers['content-type']?.split(';', 1)[0].trim() !== 'application/json') {
      request.resume();
      return json(response, 415, { error: 'Expected JSON from the desktop client' });
    }
    if (Number(request.headers['content-length']) > maxBytes) {
      request.resume();
      return json(response, 413, { error: 'Batch too large' });
    }
    const body = await receive(request);
    if (body === undefined) {
      request.resume();
      return json(response, 413, { error: 'Batch too large' });
    }
    let value: unknown;
    try { value = JSON.parse(body); }
    catch { return json(response, 400, { error: 'Invalid JSON' }); }
    if (!validLearningBatch(value)) {
      return json(response, 400, { error: 'Invalid learning records' });
    }
    const receivedAt = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const { operatorId, capturedAt, record } of value.records) {
        insert.run(operatorId, record.kind, learningRecordId(record), capturedAt, receivedAt, JSON.stringify(record));
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    response.writeHead(204, { [learningAckHeader]: '1', 'Cache-Control': 'no-store' });
    response.end();
  }
}

if (require.main === module) {
  const file = path.resolve(process.env.CODEMENTOR_LEARNING_DB ?? 'learning-data.sqlite');
  if (process.argv.length > 2) {
    if (process.argv.length !== 4 || process.argv[2] !== '--export' || !process.argv[3].trim()) {
      throw new Error('Usage: node learning.js [--export <new-directory>]');
    }
    const count = exportTraining(file, process.argv[3]);
    console.log('Exported %d learners with paired samples.', count);
  } else {
    const port = Number(process.env.CODEMENTOR_LEARNING_PORT ?? 8321);
    mkdirSync(path.dirname(file), { recursive: true });
    const server = createLearningServer(file);
    server.listen(port, '127.0.0.1', () => console.log(`CodeMentor learning service on 127.0.0.1:${port}`));
  }
}
