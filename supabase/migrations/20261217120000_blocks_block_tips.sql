-- Per-block tips ("phone in another room") shown when the block starts.
alter table blocks_block add column tips jsonb not null default '[]'::jsonb;
