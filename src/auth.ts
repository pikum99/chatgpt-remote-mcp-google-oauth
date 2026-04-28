import { OAuth2Client } from 'google-auth-library';
import type { OAuthTokenVerifier } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { InvalidTokenError, InsufficientScopeError, OAuthError } from '@modelcontextprotocol/sdk/server/auth/errors.js';

export const GOOGLE_ISSUER = 'https://accounts.google.com';

export type AuthConfig = {
  audience: string;
  requiredScopes: string[];
  allowedEmails: string[]; // 空の場合は全員許可
};

function mustGetEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export function loadAuthConfig(): AuthConfig {
  const audience = mustGetEnv('OIDC_AUDIENCE');
  // Google OAuth トークンには scope claim がないためデフォルトは空（チェックなし）
  const requiredScopes = (process.env.REQUIRED_SCOPES ?? '')
    .split(/[,\s]+/)
    .filter(Boolean);

  const allowedEmails = (process.env.ALLOWED_EMAILS ?? '')
    .split(/[,\s]+/)
    .filter(Boolean);

  return { audience, requiredScopes, allowedEmails };
}

export class GoogleTokenVerifier implements OAuthTokenVerifier {
  private readonly client = new OAuth2Client();

  constructor(private readonly config: AuthConfig) {}

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    try {
      const info = await this.client.getTokenInfo(token);

      // audience（クライアントID）の検証
      const aud = Array.isArray(info.aud) ? info.aud : [info.aud];
      if (!aud.includes(this.config.audience)) {
        throw new InvalidTokenError('Token audience mismatch');
      }

      // メールアドレスによるアクセス制御
      if (this.config.allowedEmails.length > 0) {
        if (!info.email || !this.config.allowedEmails.includes(info.email)) {
          throw new InsufficientScopeError('Email not allowed');
        }
      }

      const scopes = info.scopes ?? [];
      const expiresAt = info.expiry_date
        ? Math.floor(info.expiry_date / 1000)
        : undefined;

      return {
        token,
        clientId: this.config.audience,
        scopes,
        expiresAt,
        extra: {
          subject: info.sub,
          email: info.email,
          issuer: GOOGLE_ISSUER
        }
      };
    } catch (error) {
      // google-auth-library は無効トークン時に Error をスロー
      if (error instanceof OAuthError) throw error;
      throw new InvalidTokenError('Invalid access token');
    }
  }
}
