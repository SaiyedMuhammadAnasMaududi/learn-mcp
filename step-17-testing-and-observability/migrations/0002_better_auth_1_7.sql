-- Bring the sign-in tables up to Better Auth 1.7.29, which refuses to start without them.
-- Only adds columns and tables, so existing rows are kept.

ALTER TABLE invitation ADD COLUMN createdAt TEXT;

ALTER TABLE jwks ADD COLUMN expiresAt TEXT;
ALTER TABLE jwks ADD COLUMN alg TEXT;
ALTER TABLE jwks ADD COLUMN crv TEXT;

ALTER TABLE oauthClient ADD COLUMN clientDiscoveryId TEXT;
ALTER TABLE oauthClient ADD COLUMN subjectType TEXT;
ALTER TABLE oauthClient ADD COLUMN clientCredentialsScopes TEXT;
ALTER TABLE oauthClient ADD COLUMN backchannelLogoutUri TEXT;
ALTER TABLE oauthClient ADD COLUMN backchannelLogoutSessionRequired INTEGER;
ALTER TABLE oauthClient ADD COLUMN applicationType TEXT;
ALTER TABLE oauthClient ADD COLUMN jwks TEXT;
ALTER TABLE oauthClient ADD COLUMN jwksUri TEXT;
ALTER TABLE oauthClient ADD COLUMN requirePKCE INTEGER;
ALTER TABLE oauthClient ADD COLUMN dpopBoundAccessTokens INTEGER;

ALTER TABLE oauthRefreshToken ADD COLUMN authorizationCodeId TEXT;
ALTER TABLE oauthRefreshToken ADD COLUMN resources TEXT;
ALTER TABLE oauthRefreshToken ADD COLUMN requestedUserInfoClaims TEXT;
ALTER TABLE oauthRefreshToken ADD COLUMN rotatedAt TEXT;
ALTER TABLE oauthRefreshToken ADD COLUMN rotationReplayResponse TEXT;
ALTER TABLE oauthRefreshToken ADD COLUMN rotationReplayExpiresAt TEXT;
ALTER TABLE oauthRefreshToken ADD COLUMN authTime TEXT;
ALTER TABLE oauthRefreshToken ADD COLUMN confirmation TEXT;

ALTER TABLE oauthAccessToken ADD COLUMN authorizationCodeId TEXT;
ALTER TABLE oauthAccessToken ADD COLUMN resources TEXT;
ALTER TABLE oauthAccessToken ADD COLUMN requestedUserInfoClaims TEXT;
ALTER TABLE oauthAccessToken ADD COLUMN revoked TEXT;
ALTER TABLE oauthAccessToken ADD COLUMN confirmation TEXT;

ALTER TABLE oauthConsent ADD COLUMN resources TEXT;
ALTER TABLE oauthConsent ADD COLUMN requestedUserInfoClaims TEXT;

CREATE TABLE IF NOT EXISTS oauthResource (
  id TEXT PRIMARY KEY NOT NULL,
  identifier TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  accessTokenTtl INTEGER,
  refreshTokenTtl INTEGER,
  signingAlgorithm TEXT,
  signingKeyId TEXT,
  allowedScopes TEXT,
  customClaims TEXT,
  dpopBoundAccessTokensRequired INTEGER,
  disabled INTEGER,
  createdAt TEXT,
  updatedAt TEXT,
  policyVersion INTEGER,
  metadata TEXT
);

CREATE TABLE IF NOT EXISTS oauthClientResource (
  id TEXT PRIMARY KEY NOT NULL,
  clientId TEXT NOT NULL,
  resourceId TEXT NOT NULL,
  metadata TEXT,
  createdAt TEXT
);

CREATE TABLE IF NOT EXISTS oauthClientAssertion (
  id TEXT PRIMARY KEY NOT NULL,
  expiresAt TEXT NOT NULL
);
