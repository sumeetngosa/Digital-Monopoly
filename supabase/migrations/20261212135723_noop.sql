-- No-op migration.
--
-- Before there is any schema to migrate, this proves the pipeline runs end to
-- end: `supabase db reset` applies it to the local stack, and `supabase db push`
-- records it in staging. It deliberately changes nothing.
--
-- `supabase migration list` shows it as applied wherever a push has run, and as
-- pending wherever one has not, which is how the Phase 0 "Done when" is checked.
-- The next migration that adds schema replaces nothing here — it is simply the
-- next file in the directory.

select 1;
