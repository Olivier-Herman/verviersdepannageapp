-- Historique des recherches de fiches (Olivier 30/11/2026 : « donne-moi la liste des dernières recherches de Jona »).
-- Qui, quoi, quand : une ligne par recherche FINIE (la frappe lettre par lettre met à jour la même ligne).
create table if not exists recherches_log (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null,
  texte       text not null,
  categories  text,
  resultats   int,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists idx_recherches_log_user_date on recherches_log(user_id, updated_at desc);
create index if not exists idx_recherches_log_date on recherches_log(updated_at desc);
grant all on recherches_log to service_role;
notify pgrst, 'reload schema';
