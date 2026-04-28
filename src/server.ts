import 'dotenv/config';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import { GoogleTokenVerifier, loadAuthConfig, GOOGLE_ISSUER } from './auth.js';

const PORT = Number.parseInt(process.env.PORT ?? '8080', 10);

const authConfig = loadAuthConfig();
const verifier = new GoogleTokenVerifier(authConfig);

type ProtectedResourceMetadata = {
  resource: string;
  authorization_servers: string[];
  scopes_supported: string[];
};

function createServer(): McpServer {
  const server = new McpServer(
    {
      name: 'chatgpt-remote-mcp',
      version: '0.1.0'
    },
    {
      capabilities: {
        tools: {}
      }
    }
  );

  server.registerTool(
    'whoami',
    {
      title: 'Who Am I',
      description: 'Returns the authenticated caller and validated token metadata.',
      inputSchema: {
        includeScopes: z.boolean().default(true)
      }
    },
    async ({ includeScopes }, extra) => {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                ok: true,
                clientId: extra.authInfo?.clientId,
                scopes: includeScopes ? extra.authInfo?.scopes : undefined,
                subject: extra.authInfo?.extra?.subject,
                issuer: extra.authInfo?.extra?.issuer
              },
              null,
              2
            )
          }
        ]
      };
    }
  );

  server.registerTool(
    'hello',
    {
      title: 'Hello',
      description: 'Returns a hello message.',
      inputSchema: {}
    },
    async () => {
      return {
        content: [{ type: 'text', text: 'Hello from MCP!' }]
      };
    }
  );

  return server;
}

function jsonRpcError(res: Response, status: number, message: string): void {
  res.status(status).json({
    jsonrpc: '2.0',
    error: {
      code: -32000,
      message
    },
    id: null
  });
}

function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) {
    return value[0];
  }

  return value?.split(',')[0]?.trim();
}

function getOriginFromRequest(req: Request): string {
  const forwardedProto = firstHeaderValue(req.headers['x-forwarded-proto']);
  const forwardedHost = firstHeaderValue(req.headers['x-forwarded-host']);
  const protocol = forwardedProto || req.protocol;
  const host = forwardedHost || req.get('host');

  if (!host) {
    throw new Error('Unable to determine public host for request');
  }

  return `${protocol}://${host}`;
}

function getProtectedResourceMetadata(req: Request): ProtectedResourceMetadata {
  const resource = new URL('/mcp', getOriginFromRequest(req)).href;

  return {
    resource,
    authorization_servers: [GOOGLE_ISSUER],
    scopes_supported: authConfig.requiredScopes
  };
}

function writeProtectedResourceMetadata(req: Request, res: Response): void {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.status(200).json(getProtectedResourceMetadata(req));
}

const requireMcpBearerAuth: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
  const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(new URL('/mcp', getOriginFromRequest(req)));
  const middleware = requireBearerAuth({
    verifier,
    requiredScopes: authConfig.requiredScopes,
    resourceMetadataUrl
  });

  void middleware(req, res, next);
};

async function handleMcpRequest(req: Request, res: Response): Promise<void> {
  const server = createServer();
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined
  });

  res.on('close', () => {
    void transport.close();
    void server.close();
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    console.error('Error handling MCP request', error);
    if (!res.headersSent) {
      jsonRpcError(res, 500, 'Internal server error');
    }
  }
}

const app = createMcpExpressApp({ host: '0.0.0.0' });
app.use('/mcp', requireMcpBearerAuth);

app.get('/healthz', (_req: Request, res: Response) => {
  res.status(200).json({ ok: true });
});

app.get('/.well-known/oauth-protected-resource', (req: Request, res: Response) => {
  writeProtectedResourceMetadata(req, res);
});

app.options('/.well-known/oauth-protected-resource', (_req: Request, res: Response) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.status(204).end();
});

app.get('/.well-known/oauth-protected-resource/mcp', (req: Request, res: Response) => {
  writeProtectedResourceMetadata(req, res);
});

app.options('/.well-known/oauth-protected-resource/mcp', (_req: Request, res: Response) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.status(204).end();
});

app.post('/mcp', async (req: Request, res: Response) => {
  await handleMcpRequest(req, res);
});

app.get('/mcp', (_req: Request, res: Response) => {
  jsonRpcError(res, 405, 'Method not allowed');
});

app.delete('/mcp', (_req: Request, res: Response) => {
  jsonRpcError(res, 405, 'Method not allowed');
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`MCP server listening on port ${PORT}`);
});
