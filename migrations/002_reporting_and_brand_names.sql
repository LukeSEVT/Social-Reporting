-- Preserve every legacy brand and its connections. Keep the oldest spelling;
-- rename only collisions (including the reserved sample), skipping used names.
DO $$
DECLARE
  item record;
  suffix text;
  candidate text;
  n integer;
BEGIN
  FOR item IN
    SELECT * FROM (SELECT id, owner, name,
      row_number() OVER (PARTITION BY owner, lower(trim(name)) ORDER BY created_at,id) AS position
      FROM brands) b WHERE position > 1 OR lower(trim(name)) = 'forma studio'
    ORDER BY owner,id
  LOOP
    n := 2;
    LOOP
      suffix := ' (' || n || ')';
      candidate := left(trim(item.name),100-length(suffix)) || suffix;
      EXIT WHEN NOT EXISTS (SELECT 1 FROM brands WHERE owner=item.owner AND lower(trim(name))=lower(candidate));
      n := n+1;
    END LOOP;
    UPDATE brands SET name=candidate WHERE id=item.id;
  END LOOP;
END $$;
CREATE UNIQUE INDEX brands_owner_name_ci ON brands (owner, lower(trim(name)));
ALTER TABLE brands ADD CONSTRAINT brands_not_sample CHECK (lower(trim(name)) <> 'forma studio');
ALTER TABLE connections ADD COLUMN intended_end date;
