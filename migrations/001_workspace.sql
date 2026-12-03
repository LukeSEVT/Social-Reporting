CREATE TABLE brands (
  id uuid PRIMARY KEY,
  owner text NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner, id)
);

CREATE TABLE oauth_flows (
  nonce text PRIMARY KEY,
  owner text NOT NULL,
  brand_id uuid NOT NULL,
  platform text NOT NULL CHECK (platform IN ('instagram','linkedin','youtube')),
  redirect_uri text NOT NULL,
  expires_at timestamptz NOT NULL,
  -- The authorization step contains no tokens. The choice step contains
  -- only authenticated ciphertext and the accounts enumerated by the provider.
  token_box text,
  choices jsonb,
  FOREIGN KEY (owner, brand_id) REFERENCES brands(owner, id) ON DELETE CASCADE
);
CREATE INDEX oauth_flows_expiry ON oauth_flows(expires_at);

CREATE TABLE connections (
  id uuid PRIMARY KEY,
  owner text NOT NULL,
  brand_id uuid NOT NULL,
  platform text NOT NULL CHECK (platform IN ('instagram','linkedin','youtube')),
  account_id text NOT NULL,
  name text NOT NULL,
  token_box text NOT NULL,
  days jsonb NOT NULL DEFAULT '[]',
  posts jsonb NOT NULL DEFAULT '[]',
  last_sync timestamptz,
  sync_error text,
  lease_id uuid,
  lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (owner, brand_id) REFERENCES brands(owner, id) ON DELETE CASCADE,
  UNIQUE (owner, brand_id, platform, account_id)
);
