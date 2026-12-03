-- Disconnecting a pre-existing account removes the local link only.
ALTER TABLE connections ADD COLUMN imported_preexisting boolean NOT NULL DEFAULT false,
  ADD CHECK (NOT imported_preexisting OR provider = 'zernio');
