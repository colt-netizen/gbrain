/**
 * OAuth 2.1 with Dynamic Client Registration for ChatGPT MCP
 *
 * ChatGPT requires OAuth 2.1 (not bearer tokens).
 * This module implements the OAuth flow for Supabase Edge Function.
 *
 * Endpoints:
 *   POST   /oauth/authorize      — Authorization endpoint (302 redirect)
 *   POST   /oauth/token          — Token endpoint (access token + refresh)
 *   POST   /oauth/register       — Dynamic Client Registration
 *   GET    /oauth/userinfo       — Protected resource
 */

import { Hono } from 'hono';
import { crypto } from '@std/crypto';
import { encodeBase64 } from '@std/encoding';

interface OAuthClient {
  client_id: string;
  client_secret: string;
  redirect_uris: string[];
  client_name: string;
  response_types: string[];
  grant_types: string[];
}

interface OAuthToken {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token?: string;
  scope: string;
}

/**
 * Generate random client_id and client_secret
 */
function generateClientCredentials(): { client_id: string; client_secret: string } {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const clientId = encodeBase64(bytes).slice(0, 24);
  const clientSecret = encodeBase64(crypto.getRandomValues(new Uint8Array(32)));
  return { client_id: clientId, client_secret: clientSecret };
}

/**
 * Generate authorization code
 */
function generateAuthCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return encodeBase64(bytes);
}

/**
 * Generate access token (JWT-like, could use real JWT)
 */
function generateAccessToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return encodeBase64(bytes);
}

/**
 * OAuth 2.1 Router for Supabase Edge Function
 */
export function createOAuthRouter(sql: any) {
  const app = new Hono();

  /**
   * Dynamic Client Registration endpoint
   * POST /oauth/register
   * Allows ChatGPT to dynamically register as a client
   */
  app.post('/oauth/register', async (c) => {
    try {
      const body = await c.req.json();
      const { client_name, redirect_uris, response_types, grant_types } = body;

      if (!client_name || !redirect_uris || redirect_uris.length === 0) {
        return c.json(
          {
            error: 'invalid_request',
            error_description: 'client_name and redirect_uris required',
          },
          400
        );
      }

      const { client_id, client_secret } = generateClientCredentials();

      // Store client in database
      await sql`
        INSERT INTO oauth_clients (client_id, client_secret, client_name, redirect_uris, response_types, grant_types)
        VALUES (${client_id}, ${client_secret}, ${client_name}, ${JSON.stringify(redirect_uris)}, ${JSON.stringify(response_types || ['code'])}, ${JSON.stringify(grant_types || ['authorization_code', 'refresh_token'])})
      `;

      return c.json({
        client_id,
        client_secret,
        client_name,
        redirect_uris,
        response_types: response_types || ['code'],
        grant_types: grant_types || ['authorization_code', 'refresh_token'],
        client_id_issued_at: Math.floor(Date.now() / 1000),
      });
    } catch (err) {
      return c.json(
        {
          error: 'server_error',
          error_description: (err as Error).message,
        },
        500
      );
    }
  });

  /**
   * Authorization endpoint
   * GET /oauth/authorize?client_id=...&redirect_uri=...&response_type=code&scope=...&state=...
   */
  app.get('/oauth/authorize', async (c) => {
    const clientId = c.req.query('client_id');
    const redirectUri = c.req.query('redirect_uri');
    const responseType = c.req.query('response_type');
    const scope = c.req.query('scope') || 'read write';
    const state = c.req.query('state');

    if (!clientId || !redirectUri || responseType !== 'code') {
      return c.text('Invalid OAuth parameters', 400);
    }

    // Verify client exists
    const client = await sql`SELECT * FROM oauth_clients WHERE client_id = ${clientId}`;
    if (!client || client.length === 0) {
      return c.text('Unknown client', 401);
    }

    // In production, show user consent screen
    // For MVP: auto-approve (ChatGPT is trusted)

    const code = generateAuthCode();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 min

    // Store auth code
    await sql`
      INSERT INTO oauth_codes (code, client_id, redirect_uri, scope, expires_at)
      VALUES (${code}, ${clientId}, ${redirectUri}, ${scope}, ${expiresAt})
    `;

    // Redirect with code
    const redirectUrl = new URL(redirectUri);
    redirectUrl.searchParams.set('code', code);
    if (state) redirectUrl.searchParams.set('state', state);

    return c.redirect(redirectUrl.toString(), 302);
  });

  /**
   * Token endpoint
   * POST /oauth/token
   * grant_type=authorization_code: exchange code for token
   * grant_type=refresh_token: refresh an expired token
   */
  app.post('/oauth/token', async (c) => {
    const contentType = c.req.header('content-type');
    const body = contentType?.includes('application/x-www-form-urlencoded')
      ? Object.fromEntries(await c.req.formData())
      : await c.req.json();

    const { grant_type, code, client_id, client_secret, redirect_uri, refresh_token } = body;

    // Verify client credentials
    const client = await sql`SELECT * FROM oauth_clients WHERE client_id = ${client_id}`;
    if (!client || client.length === 0 || client[0].client_secret !== client_secret) {
      return c.json(
        {
          error: 'invalid_client',
          error_description: 'Client authentication failed',
        },
        401
      );
    }

    if (grant_type === 'authorization_code') {
      // Exchange code for token
      const authCode = await sql`
        SELECT * FROM oauth_codes
        WHERE code = ${code} AND client_id = ${client_id} AND expires_at > NOW()
      `;

      if (!authCode || authCode.length === 0) {
        return c.json(
          {
            error: 'invalid_grant',
            error_description: 'Authorization code invalid or expired',
          },
          400
        );
      }

      if (authCode[0].redirect_uri !== redirect_uri) {
        return c.json(
          {
            error: 'invalid_grant',
            error_description: 'Redirect URI mismatch',
          },
          400
        );
      }

      const accessToken = generateAccessToken();
      const refreshTokenValue = generateAuthCode();
      const expiresIn = 3600; // 1 hour

      // Store token
      await sql`
        INSERT INTO oauth_tokens (client_id, access_token, refresh_token, scope, expires_at)
        VALUES (${client_id}, ${accessToken}, ${refreshTokenValue}, ${authCode[0].scope}, ${new Date(Date.now() + expiresIn * 1000)})
      `;

      // Invalidate auth code
      await sql`DELETE FROM oauth_codes WHERE code = ${code}`;

      return c.json({
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: expiresIn,
        refresh_token: refreshTokenValue,
        scope: authCode[0].scope,
      });
    }

    if (grant_type === 'refresh_token') {
      // Refresh token flow
      const tokenRow = await sql`
        SELECT * FROM oauth_tokens
        WHERE refresh_token = ${refresh_token} AND client_id = ${client_id}
      `;

      if (!tokenRow || tokenRow.length === 0) {
        return c.json(
          {
            error: 'invalid_grant',
            error_description: 'Refresh token invalid',
          },
          400
        );
      }

      const newAccessToken = generateAccessToken();
      const expiresIn = 3600;

      // Update token
      await sql`
        UPDATE oauth_tokens
        SET access_token = ${newAccessToken}, expires_at = ${new Date(Date.now() + expiresIn * 1000)}
        WHERE refresh_token = ${refresh_token}
      `;

      return c.json({
        access_token: newAccessToken,
        token_type: 'Bearer',
        expires_in: expiresIn,
        scope: tokenRow[0].scope,
      });
    }

    return c.json(
      {
        error: 'unsupported_grant_type',
        error_description: `Grant type ${grant_type} not supported`,
      },
      400
    );
  });

  return app;
}
