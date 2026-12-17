-- fixture: happy path ordinal 0001
create table if not exists fixture_happy_0001 (
  id uuid primary key default gen_random_uuid()
);
