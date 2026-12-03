-- Existing accounts continue to use their native adapter and encrypted token.
ALTER TABLE brands ADD COLUMN zernio_profile_id text UNIQUE,
  ADD UNIQUE (owner,id,zernio_profile_id);
ALTER TABLE connections
  ADD COLUMN provider text NOT NULL DEFAULT 'native',
  ADD COLUMN profile_id text,
  ALTER COLUMN token_box DROP NOT NULL,
  ADD CHECK ((provider='native' AND token_box IS NOT NULL AND profile_id IS NULL)
          OR (provider='zernio' AND token_box IS NULL AND profile_id IS NOT NULL)),
  ADD FOREIGN KEY (owner,brand_id,profile_id) REFERENCES brands(owner,id,zernio_profile_id),
  DROP CONSTRAINT connections_owner_brand_id_platform_account_id_key,
  ADD UNIQUE (owner,brand_id,platform,provider,account_id);

CREATE TABLE zernio_link_flows (
  nonce text PRIMARY KEY,
  owner text NOT NULL,
  brand_id uuid NOT NULL,
  platform text NOT NULL CHECK (platform IN ('instagram','linkedin','youtube')),
  profile_id text NOT NULL,
  previous_ids jsonb NOT NULL,
  expires_at timestamptz NOT NULL,
  UNIQUE (owner,brand_id,platform),
  FOREIGN KEY (owner,brand_id,profile_id) REFERENCES brands(owner,id,zernio_profile_id) ON DELETE CASCADE
);
CREATE INDEX zernio_link_flows_expiry ON zernio_link_flows(expires_at);
