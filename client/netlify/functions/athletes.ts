import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Handler } from '@netlify/functions';
import { ZodError } from 'zod';
import {
  permittedValuesQuerySchema,
  queryRequestSchema,
  reportRequestSchema,
} from '../../../server/src/contracts/api.js';
import type { OlympicWinnersService } from '../../../server/src/services/olympicWinnersService.js';

const functionDir = import.meta.url
  ? path.dirname(fileURLToPath(import.meta.url))
  : typeof __dirname === 'string'
    ? __dirname
    : process.cwd();

const corsHeaders = {
  'Access-Control-Allow-Methods': 'GET,HEAD,PUT,PATCH,POST,DELETE',
  'Access-Control-Allow-Origin': '*',
  Vary: 'Access-Control-Request-Headers',
  'Access-Control-Allow-Headers': 'content-type',
  'Content-Type': 'application/json',
};

/**
 * This serverless function is used by:
 * - the AdapTable docs server-side demos
 * - this client when it is published
 *
 * Queries are evaluated by the SQLite server. Expression filters arrive as
 * `gridFilterAST`. Older demos still send that tree as `queryAST`.
 */
function resolveDatasetPath() {
  const candidates = [
    process.env.OLYMPIC_SQL_PATH,
    path.resolve(functionDir, '../../../server/db/olympic_winners.sql'),
    path.resolve(process.cwd(), '../server/db/olympic_winners.sql'),
    path.resolve(process.cwd(), 'server/db/olympic_winners.sql'),
    '/var/task/server/db/olympic_winners.sql',
  ].filter((candidate): candidate is string => Boolean(candidate));

  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) {
    throw new Error(`Olympic dataset not found. Looked in: ${candidates.join(', ')}`);
  }

  return found;
}

let servicePromise: Promise<OlympicWinnersService> | undefined;

function getService() {
  if (!servicePromise) {
    servicePromise = (async () => {
      const datasetPath = resolveDatasetPath();
      process.env.OLYMPIC_SQL_PATH = datasetPath;
      const dbPath =
        process.env.SQLITE_DB_PATH ??
        (process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME
          ? '/tmp/olympic-winners.sqlite'
          : path.resolve(functionDir, '../../../server/db/olympic-winners.sqlite'));
      process.env.SQLITE_DB_PATH = dbPath;

      const { OlympicWinnersService: Service } = await import(
        '../../../server/src/services/olympicWinnersService.js'
      );
      return Service.fromDbPath(dbPath);
    })();
  }

  return servicePromise;
}

function json(statusCode: number, body: unknown) {
  return {
    statusCode,
    headers: corsHeaders,
    body: JSON.stringify(body),
  };
}

function readJsonBody(body: string | null, isBase64Encoded: boolean) {
  if (!body) {
    throw new Error('"body" is required');
  }

  const raw = isBase64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body;
  return JSON.parse(raw) as Record<string, unknown>;
}

export const handler: Handler = async (event) => {
  try {
    if (event.httpMethod === 'OPTIONS') {
      return {
        statusCode: 200,
        headers: corsHeaders,
      };
    }

    const service = await getService();
    const requestPath = event.path ?? '';

    if (event.httpMethod === 'GET' && requestPath.includes('/permitted-values')) {
      const query = permittedValuesQuerySchema.parse(event.queryStringParameters ?? {});
      return json(200, service.getPermittedValues(query.columnId));
    }

    if (event.httpMethod === 'GET') {
      const request = queryRequestSchema.parse({ startRow: 0, endRow: 50 });
      return json(200, service.getData(request).rows);
    }

    if (event.httpMethod === 'POST' && requestPath.includes('/report')) {
      const request = reportRequestSchema.parse(readJsonBody(event.body, event.isBase64Encoded));
      return json(200, service.getReportData(request));
    }

    if (event.httpMethod === 'POST') {
      const body = readJsonBody(event.body, event.isBase64Encoded);
      const request = queryRequestSchema.parse({
        ...body,
        gridFilterAST: body.gridFilterAST ?? body.queryAST,
      });
      return json(200, service.getData(request));
    }

    return json(404, { error: 'Not found' });
  } catch (error) {
    if (error instanceof ZodError) {
      return json(400, {
        error: 'Invalid request payload',
        issues: error.issues,
      });
    }

    console.log('athletes function failed', error);
    return json(400, {
      error: error instanceof Error ? error.message : 'Unexpected server error',
    });
  }
};
